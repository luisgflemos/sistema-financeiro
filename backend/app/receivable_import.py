"""Importação auditada da carteira, sem movimentos bancários artificiais."""

import hashlib
import json
from collections import defaultdict
from decimal import Decimal
from uuid import UUID, uuid4

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import text

from app.catalog import lock_organization
from app.collection_diary import append_follow_up
from app.planning import audit
from app.receivable_parser import digest, document, normalized, parse_receivables
from app.statements import actor

router = APIRouter(
    prefix="/organizations/{organization_id}/receivable-import", tags=["Lançamentos"]
)
SOURCE = "Conta Azul"


class Upload(BaseModel):
    model_config = ConfigDict(extra="forbid")
    file_name: str = Field(min_length=1, max_length=250)
    content: str = Field(max_length=28 * 1024 * 1024)
    category_id: UUID
    subcategory_id: UUID
    cost_center_id: UUID
    party_mapping: dict[str, UUID] = Field(default_factory=dict, max_length=1000)
    token: str | None = Field(default=None, max_length=64)


def totals(rows):
    groups = {}
    for row in rows:
        group = groups.setdefault(
            row["status"],
            {
                "count": 0,
                **dict.fromkeys(("original", "received", "outstanding", "loss"), Decimal(0)),
            },
        )
        group["count"] += 1
        for key in ("original", "received", "outstanding", "loss"):
            group[key] += row[key]
    return [
        {
            "status": status,
            **{k: f"{v:.2f}" if isinstance(v, Decimal) else v for k, v in values.items()},
        }
        for status, values in groups.items()
    ]


def prepare(connection, org, payload):
    try:
        raw, rows = parse_receivables(payload.content)
    except ValueError as error:
        raise HTTPException(422, str(error)) from error
    params = {
        "org": org,
        "category": payload.category_id,
        "sub": payload.subcategory_id,
        "center": payload.cost_center_id,
    }
    dimensions = (
        connection.execute(
            text("""SELECT c.name AS category,s.name AS subcategory,cc.name AS center
        FROM categories c JOIN subcategories s ON s.category_id=c.id
        JOIN cost_centers cc ON cc.organization_id=c.organization_id
        WHERE c.organization_id=:org AND c.id=:category AND s.id=:sub AND cc.id=:center
        AND c.active AND s.active AND cc.active AND c.kind='REVENUE'"""),
            params,
        )
        .mappings()
        .one_or_none()
    )
    if not dimensions:
        raise HTTPException(
            422,
            "Selecione classificação de receita, subclassificação e centro de custos ativos desta organização.",
        )
    people = [
        dict(r)
        for r in connection.execute(
            text(
                "SELECT id,display_name,tax_id,active,type FROM parties WHERE organization_id=:org"
            ),
            {"org": org},
        ).mappings()
    ]
    by_id = {str(p["id"]): p for p in people}
    by_document, by_name = defaultdict(list), defaultdict(list)
    for person in people:
        if person["tax_id"]:
            by_document[document(person["tax_id"])].append(person)
        by_name[normalized(person["display_name"])].append(person)
    imported = {
        r["source_key"]: dict(r)
        for r in connection.execute(
            text(
                "SELECT * FROM receivable_import_rows WHERE organization_id=:org AND source=:source"
            ),
            {"org": org, "source": SOURCE},
        ).mappings()
    }
    existing = defaultdict(list)
    for entry in connection.execute(
        text("""SELECT e.id,e.party_id,e.description,e.due_on,e.expected_amount FROM planned_entries e
        WHERE e.organization_id=:org AND e.deleted_at IS NULL AND e.direction='CREDIT'
        AND NOT EXISTS(SELECT 1 FROM receivable_import_rows h WHERE h.entry_id=e.id)"""),
        {"org": org},
    ).mappings():
        existing[
            (
                str(entry["party_id"]),
                entry["due_on"],
                entry["expected_amount"],
                normalized(entry["description"]),
            )
        ].append(str(entry["id"]))
    errors, new, repeated = 0, 0, 0
    for row in rows:
        row["error"], row["action"], row["party_id"], row["party_name"] = "", "new", None, ""
        override = payload.party_mapping.get(row["document"] or normalized(row["name"]))
        candidates = (
            [by_id[str(override)]]
            if override and str(override) in by_id
            else by_document.get(row["document"], []) or by_name.get(normalized(row["name"]), [])
        )
        if (
            len(candidates) == 1
            and candidates[0]["active"]
            and candidates[0]["type"] in ("CUSTOMER", "BOTH")
        ):
            row["party_id"], row["party_name"] = (
                str(candidates[0]["id"]),
                candidates[0]["display_name"],
            )
        else:
            row["error"] = (
                "Cliente não encontrado, inativo ou ambíguo. Selecione o cadastro correto."
            )
        previous = imported.get(row["key"])
        if previous:
            if previous["source_hash"] != row["source_hash"]:
                row["error"] = (
                    "Título já importado com dados diferentes. Revise antes de atualizar a carteira."
                )
            elif str(previous["snapshot_json"].get("party_id")) != row["party_id"] or any(
                str(previous["snapshot_json"].get(k)) != str(getattr(payload, k))
                for k in ("category_id", "subcategory_id", "cost_center_id")
            ):
                row["error"] = "Título já importado com outro vínculo ou classificação."
            else:
                row["action"] = "existing"
        elif (
            row["party_id"],
            row["due_on"],
            row["original"],
            normalized(row["description"]),
        ) in existing:
            row["error"] = (
                "Há título igual já cadastrado no Finare. Confira a duplicidade antes de importar."
            )
        if row["error"]:
            row["action"] = "error"
            errors += 1
        elif row["action"] == "existing":
            repeated += 1
        else:
            new += 1
    identity = {
        k: str(getattr(payload, k)) for k in ("category_id", "subcategory_id", "cost_center_id")
    }
    payload_hash = digest(
        [
            hashlib.sha256(raw).hexdigest(),
            identity,
            sorted((k, str(v)) for k, v in payload.party_mapping.items()),
        ]
    )
    token = digest(
        [payload_hash, [(r["key"], r["party_id"], r["action"], r["error"]) for r in rows]]
    )
    return {
        "rows": rows,
        "new": new,
        "existing": repeated,
        "errors": errors,
        "ready": errors == 0,
        "token": token,
        "payload_hash": payload_hash,
        "file_hash": hashlib.sha256(raw).hexdigest(),
        "totals": totals(rows),
        "dimensions": dict(dimensions),
    }


@router.post("/preview")
def preview(organization_id: UUID, payload: Upload, request: Request):
    with request.app.state.database.begin() as connection:
        lock_organization(connection, organization_id)
        result = prepare(connection, organization_id, payload)
        result["rows"] = [
            {
                k: f"{v:.2f}" if isinstance(v, Decimal) else v
                for k, v in row.items()
                if k not in ("snapshot", "source_hash", "key", "discount", "surcharge")
            }
            for row in result["rows"]
        ]
        return result


@router.post("/commit")
def commit(organization_id: UUID, payload: Upload, request: Request):
    with request.app.state.database.begin() as connection:
        lock_organization(connection, organization_id)
        result = prepare(connection, organization_id, payload)
        prior = (
            connection.execute(
                text(
                    "SELECT id,summary_json FROM receivable_import_batches WHERE organization_id=:org AND source=:source AND payload_hash=:hash"
                ),
                {"org": organization_id, "source": SOURCE, "hash": result["payload_hash"]},
            )
            .mappings()
            .one_or_none()
        )
        if prior:
            return {
                "batch_id": prior["id"],
                "created": 0,
                "repeated": True,
                **prior["summary_json"],
            }
        if not result["ready"] or not payload.token or payload.token != result["token"]:
            raise HTTPException(
                409,
                "Confira novamente a prévia e resolva os registros indicados antes de importar.",
            )
        rows = [r for r in result["rows"] if r["action"] == "new"]
        batch = uuid4()
        operator = actor(connection)
        summary = {k: result[k] for k in ("new", "existing", "totals", "dimensions")}
        connection.execute(
            text("""INSERT INTO receivable_import_batches(id,organization_id,source,file_name,file_hash,payload_hash,actor_id,summary_json)
            VALUES(:id,:org,:source,:file,:file_hash,:hash,:actor,CAST(:summary AS jsonb))"""),
            {
                "id": batch,
                "org": organization_id,
                "source": SOURCE,
                "file": payload.file_name,
                "file_hash": result["file_hash"],
                "hash": result["payload_hash"],
                "actor": operator,
                "summary": json.dumps(summary),
            },
        )
        series_values, entry_values, history_values = [], [], []
        for row in rows:
            entry_id, series = uuid4(), uuid4()
            series_values.append(
                {
                    "id": series,
                    "org": organization_id,
                    "key": uuid4(),
                    "hash": row["source_hash"],
                    "actor": operator,
                }
            )
            notes = (
                f"Conta Azul · Referência: {row['reference']} · Situação na origem: {row['status']}"
            )
            if row["snapshot"]["Observações"]:
                notes += "\n" + str(row["snapshot"]["Observações"])
            entry_values.append(
                {
                    "id": entry_id,
                    "org": organization_id,
                    "series": series,
                    "description": row["description"],
                    "due": row["due_on"],
                    "amount": row["original"],
                    "category": payload.category_id,
                    "sub": payload.subcategory_id,
                    "center": payload.cost_center_id,
                    "party": row["party_id"],
                    "notes": notes,
                    "loss": row["loss"],
                    "reason": "Perdido/Desconsiderado na carteira importada do Conta Azul"
                    if row["loss"]
                    else None,
                }
            )
            snapshot = {
                "source": row["snapshot"],
                "party_id": row["party_id"],
                **{
                    k: str(getattr(payload, k))
                    for k in ("category_id", "subcategory_id", "cost_center_id")
                },
            }
            history_values.append(
                {
                    "id": entry_id,
                    "batch": batch,
                    "org": organization_id,
                    "source": SOURCE,
                    "key": row["key"],
                    "hash": row["source_hash"],
                    "row": row["row"],
                    "status": row["status"],
                    "original": row["original"],
                    "received": row["received"],
                    "outstanding": row["outstanding"],
                    "discount": row["discount"],
                    "surcharge": row["surcharge"],
                    "finished": row["status"] == "Quitado",
                    "competence": row["competence_on"],
                    "received_on": row["received_on"],
                    "snapshot": json.dumps(snapshot, default=str),
                }
            )
            row["entry_id"] = entry_id
        if rows:
            connection.execute(
                text(
                    "INSERT INTO planned_series(id,organization_id,request_key,payload_hash,actor_id) VALUES(:id,:org,:key,:hash,:actor)"
                ),
                series_values,
            )
            connection.execute(
                text("""INSERT INTO planned_entries(id,organization_id,series_id,occurrence,occurrences,frequency,description,due_on,direction,expected_amount,category_id,subcategory_id,cost_center_id,party_id,notes,loss_amount,loss_reason,loss_on)
                VALUES(:id,:org,:series,1,1,'ONCE',:description,:due,'CREDIT',:amount,:category,:sub,:center,:party,:notes,:loss,:reason,CASE WHEN :loss>0 THEN clock_timestamp() ELSE NULL END)"""),
                entry_values,
            )
            connection.execute(
                text("""INSERT INTO receivable_import_rows(entry_id,batch_id,organization_id,source,source_key,source_hash,source_row,source_status,original_amount,received_amount,outstanding_amount,applied_discount,applied_surcharge,finished,competence_on,received_on,snapshot_json)
                VALUES(:id,:batch,:org,:source,:key,:hash,:row,:status,:original,:received,:outstanding,:discount,:surcharge,:finished,:competence,:received_on,CAST(:snapshot AS jsonb))"""),
                history_values,
            )
            for row in rows:
                if row["outstanding"] and row["expected_on"] != row["due_on"]:
                    append_follow_up(
                        connection,
                        organization_id,
                        row["entry_id"],
                        row["expected_on"],
                        "Data prevista importada do Conta Azul",
                        uuid4(),
                        row["source_hash"],
                        source="CASH_FLOW",
                    )
        audit(
            connection,
            organization_id,
            "receivable_import_batches",
            batch,
            "import_receivables",
            new=summary,
        )
        return {"batch_id": batch, "created": len(rows), "repeated": False, **summary}


@router.get("/reconciliation")
def reconciliation(organization_id: UUID, request: Request):
    """Independent source totals alongside current title balances; never bank ledger totals."""
    from app.planning import SUMMARY, planning_overview, present

    with request.app.state.database.connect() as connection:
        source = [
            dict(r)
            for r in connection.execute(
                text(
                    "SELECT * FROM receivable_import_rows WHERE organization_id=:org AND source=:source"
                ),
                {"org": organization_id, "source": SOURCE},
            ).mappings()
        ]
        current = [
            present(r)
            for r in connection.execute(
                text(
                    SUMMARY
                    + " WHERE e.organization_id=:org AND h.source=:source AND e.deleted_at IS NULL"
                ),
                {"org": organization_id, "source": SOURCE},
            ).mappings()
        ]
        imported = totals(
            [
                {
                    "status": r["source_status"],
                    "original": r["original_amount"],
                    "received": r["received_amount"],
                    "outstanding": r["outstanding_amount"],
                    "loss": max(
                        Decimal(0),
                        r["original_amount"]
                        - r["received_amount"]
                        - r["applied_discount"]
                        + r["applied_surcharge"],
                    )
                    if r["source_status"] == "Perdido/Desconsiderado"
                    else Decimal(0),
                }
                for r in source
            ]
        )
        return {
            "source": SOURCE,
            "open_overview": planning_overview(current),
            "count": len(source),
            "totals": imported,
            "current_count": len(current),
            "current_total": f"{sum((Decimal(r['paid']) + Decimal(r['outstanding']) for r in current), Decimal(0)):.2f}",
            "current_received": f"{sum((Decimal(r['paid']) for r in current), Decimal(0)):.2f}",
            "current_outstanding": f"{sum((Decimal(r['outstanding']) for r in current), Decimal(0)):.2f}",
            "current_loss": f"{sum((Decimal(r['loss_amount']) for r in current), Decimal(0)):.2f}",
        }
