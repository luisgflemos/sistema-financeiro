"""Planejamento, recorrência e baixas rastreáveis por movimentos do extrato."""

import calendar
import hashlib
import json
import unicodedata
from datetime import date, datetime, timedelta
from decimal import Decimal
from typing import Literal
from uuid import UUID
from zoneinfo import ZoneInfo

from fastapi import APIRouter, HTTPException, Query, Request
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import text

from app.catalog import lock_organization
from app.filter_selection import choices, ids
from app.statements import actor
from app.transactions import (
    Identification,
    save_identification,
    transaction,
    validate_identification,
)

router = APIRouter(prefix="/organizations/{organization_id}/planned-entries", tags=["Lançamentos"])

SUMMARY = """
    SELECT e.*, d.expected_on AS revised_on, COALESCE(d.follow_up_count,0) AS follow_up_count,
        COALESCE(d.expected_on,e.due_on) AS expected_on, COALESCE(s.paid, 0)+COALESCE(h.received_amount,0) AS paid, (COALESCE(s.finished, false) OR COALESCE(h.finished,false)) AS finished,
        COALESCE(s.discount, 0)+COALESCE(h.applied_discount,0) AS discount, COALESCE(s.surcharge, 0)+COALESCE(h.applied_surcharge,0) AS surcharge,
        h.source AS import_source,h.source_status AS import_status,h.received_on AS imported_received_on,h.snapshot_json AS import_snapshot,
        (h.entry_id IS NULL AND e.loss_amount=0 AND NOT EXISTS(SELECT 1 FROM entry_settlements h WHERE h.entry_id=e.id)) AS can_delete,
        p.display_name AS party_name, a.label AS account_label,
        c.name AS category_name, sub.name AS subcategory_name, cc.name AS cost_center_name, cg.name AS cost_center_group_name,
        CASE WHEN e.cost_center_id IS NOT NULL THEN cc.cost_center_group_id ELSE e.cost_center_group_id END AS effective_group_id
    FROM planned_entries e
    LEFT JOIN receivable_import_rows h ON h.entry_id=e.id
    LEFT JOIN LATERAL (
        SELECT sum(l.amount) AS paid, bool_or(l.finish) AS finished,
            sum(l.discount) AS discount, sum(l.surcharge) AS surcharge
        FROM entry_settlements l WHERE l.entry_id=e.id
        AND NOT EXISTS(SELECT 1 FROM settlement_reversals r WHERE r.settlement_id=l.id)
    ) s ON true
    LEFT JOIN LATERAL (
        SELECT expected_on, count(*) OVER() AS follow_up_count FROM cash_entry_dates
        WHERE organization_id=e.organization_id AND entry_id=e.id
        ORDER BY created_at DESC,id DESC LIMIT 1
    ) d ON true
    LEFT JOIN parties p ON p.id=e.party_id
    LEFT JOIN bank_accounts a ON a.id=e.account_id
    JOIN categories c ON c.id=e.category_id
    JOIN subcategories sub ON sub.id=e.subcategory_id
    LEFT JOIN cost_centers cc ON cc.id=e.cost_center_id
    LEFT JOIN cost_center_groups cg ON cg.id=(CASE WHEN e.cost_center_id IS NOT NULL THEN cc.cost_center_group_id ELSE e.cost_center_group_id END)
"""
ACTIVE_LINK = """
    SELECT l.* FROM entry_settlements l JOIN planned_entries e ON e.id=l.entry_id
    WHERE l.transaction_id=:tx AND e.organization_id=:org
    AND NOT EXISTS(SELECT 1 FROM settlement_reversals r WHERE r.settlement_id=l.id)
"""


class EntryFields(BaseModel):
    model_config = ConfigDict(extra="forbid")
    description: str = Field(min_length=1, max_length=300)
    due_on: date
    direction: Literal["CREDIT", "DEBIT"]
    expected_amount: Decimal = Field(gt=0, max_digits=18, decimal_places=2)
    estimated_value: bool = False
    account_id: UUID | None = None
    category_id: UUID
    subcategory_id: UUID
    cost_center_id: UUID | None = None
    cost_center_group_id: UUID | None = None
    party_id: UUID | None = None
    notes: str | None = Field(default=None, max_length=4000)


class NewEntry(EntryFields):
    request_key: UUID
    frequency: Literal["ONCE", "WEEKLY", "MONTHLY", "YEARLY"] = "ONCE"
    occurrences: int = Field(default=1, ge=1, le=120)


class EditEntry(EntryFields):
    expected_version: int = Field(ge=1)
    scope: Literal["current", "following"] = "current"
    expected_revision: str | None = Field(default=None, min_length=64, max_length=64)


class Version(BaseModel):
    model_config = ConfigDict(extra="forbid")
    expected_version: int = Field(ge=1)


class LossRequest(Version):
    reason: str = Field(min_length=3, max_length=2000)
    scope: Literal["current", "following"] = "current"
    expected_revision: str | None = Field(default=None, min_length=64, max_length=64)


def loss_selection(connection, org, identifier, payload):
    old = entry(connection, org, identifier)
    if old["version"] != payload.expected_version:
        raise HTTPException(409, "O título mudou. Atualize antes de declarar a perda.")
    if old["direction"] != "CREDIT" or old["state"] not in ("open", "partial"):
        raise HTTPException(422, "A perda exige um título a receber com saldo em aberto.")
    if len(payload.reason.strip()) < 3:
        raise HTTPException(422, "Informe a justificativa da perda.")
    rows = (
        [old]
        if payload.scope == "current"
        else [
            present(row)
            for row in connection.execute(
                text(
                    SUMMARY
                    + """ WHERE e.organization_id=:org AND e.series_id=:series
                AND e.occurrence>=:occurrence AND e.deleted_at IS NULL ORDER BY e.occurrence,e.id"""
                ),
                {"org": org, "series": old["series_id"], "occurrence": old["occurrence"]},
            ).mappings()
        ]
    )
    eligible = [
        r
        for r in rows
        if r["direction"] == "CREDIT"
        and r["state"] in ("open", "partial")
        and Decimal(r["outstanding"]) > 0
    ]
    revision = hashlib.sha256(
        json.dumps(
            {
                "request": payload.model_dump(mode="json", exclude={"expected_revision"}),
                "rows": [[str(r["id"]), r["version"], r["state"], r["outstanding"]] for r in rows],
            },
            sort_keys=True,
        ).encode()
    ).hexdigest()
    return eligible, len(rows) - len(eligible), revision


@router.post("/{entry_id}/loss-preview")
def loss_preview(organization_id: UUID, entry_id: UUID, payload: LossRequest, request: Request):
    with request.app.state.database.begin() as connection:
        lock_organization(connection, organization_id)
        rows, skipped, revision = loss_selection(connection, organization_id, entry_id, payload)
        return {
            "count": len(rows),
            "skipped": skipped,
            "revision": revision,
            "amount": f"{sum((Decimal(r['outstanding']) for r in rows), Decimal(0)):.2f}",
            "first_due_on": rows[0]["due_on"],
            "last_due_on": rows[-1]["due_on"],
        }


@router.post("/{entry_id}/loss")
def declare_loss(organization_id: UUID, entry_id: UUID, payload: LossRequest, request: Request):
    with request.app.state.database.begin() as connection:
        lock_organization(connection, organization_id)
        rows, skipped, revision = loss_selection(connection, organization_id, entry_id, payload)
        if not payload.expected_revision or payload.expected_revision != revision:
            raise HTTPException(409, "Confira ou atualize a prévia antes de confirmar a perda.")
        for row in rows:
            connection.execute(
                text("""UPDATE planned_entries SET loss_amount=:amount,
                loss_reason=:reason,loss_on=clock_timestamp(),version=version+1 WHERE id=:id"""),
                {
                    "id": row["id"],
                    "amount": Decimal(row["outstanding"]),
                    "reason": payload.reason.strip(),
                },
            )
            audit(
                connection,
                organization_id,
                "planned_entries",
                row["id"],
                "declare_loss",
                row,
                {
                    "amount": row["outstanding"],
                    "reason": payload.reason.strip(),
                    "scope": payload.scope,
                },
            )
        return {"count": len(rows), "skipped": skipped}


@router.post("/{entry_id}/reopen-loss")
def reopen_loss(organization_id: UUID, entry_id: UUID, payload: LossRequest, request: Request):
    with request.app.state.database.begin() as connection:
        lock_organization(connection, organization_id)
        old = entry(connection, organization_id, entry_id)
        if old["version"] != payload.expected_version:
            raise HTTPException(409, "O título mudou. Atualize antes de reabrir.")
        if old["state"] != "loss" or payload.scope != "current" or len(payload.reason.strip()) < 3:
            raise HTTPException(
                422, "Selecione um título com perda e justifique a reabertura individual."
            )
        connection.execute(
            text("""UPDATE planned_entries SET loss_amount=0,loss_reason=NULL,
            loss_on=NULL,version=version+1 WHERE id=:id"""),
            {"id": entry_id},
        )
        audit(
            connection,
            organization_id,
            "planned_entries",
            entry_id,
            "reopen_loss",
            old,
            {"reason": payload.reason.strip()},
        )
        return entry(connection, organization_id, entry_id)


class Exclusion(Version):
    scope: Literal["current", "following"] = "current"
    expected_revision: str = Field(min_length=64, max_length=64)


class Settlement(BaseModel):
    model_config = ConfigDict(extra="forbid")
    transaction_id: UUID
    expected_transaction_version: int = Field(default=0, ge=0)
    expected_entry_version: int = Field(ge=1)
    finish: bool = False
    confirm_difference: bool = False
    notes: str | None = Field(default=None, max_length=4000)
    difference_treatment: Literal["KEEP_OPEN", "DISCOUNT", "SURCHARGE"] | None = None
    category_id: UUID | None = None
    subcategory_id: UUID | None = None
    cost_center_id: UUID | None = None
    party_id: UUID | None = None


def audit(connection, org, entity, identifier, action, old=None, new=None):
    connection.execute(
        text("""INSERT INTO audit_events(organization_id,actor_id,entity_type,entity_id,action,old_json,new_json)
        VALUES(:org,:actor,:entity,:id,:action,CAST(:old AS jsonb),CAST(:new AS jsonb))"""),
        {
            "org": org,
            "actor": actor(connection),
            "entity": entity,
            "id": identifier,
            "action": action,
            "old": json.dumps(old, default=str) if old is not None else None,
            "new": json.dumps(new, default=str) if new is not None else None,
        },
    )


def present(row):
    result = dict(row)
    expected, paid = row["expected_amount"], row["paid"]
    principal = paid + row["discount"] - row["surcharge"]
    loss = Decimal(row.get("loss_amount", 0))
    result["loss_amount"] = f"{loss:.2f}"
    closed = row["cancelled"] or row["finished"] or principal >= expected or loss > 0
    result["state"] = (
        "loss"
        if loss > 0
        else "cancelled"
        if row["cancelled"]
        else "realized"
        if closed
        else "partial"
        if paid
        else "open"
    )
    result["situation"] = (
        "loss"
        if loss > 0
        else "cancelled"
        if row["cancelled"]
        else "paid"
        if closed
        else "overdue"
        if row["due_on"] < datetime.now(ZoneInfo("America/Sao_Paulo")).date()
        else "upcoming"
    )
    result["outstanding"] = f"{Decimal(0) if closed else max(Decimal(0), expected - principal):.2f}"
    result["difference"] = (
        f"{paid - expected:.2f}" if closed and not row["cancelled"] and not loss else "0.00"
    )
    for key in ("paid", "expected_amount", "discount", "surcharge"):
        result[key] = f"{result[key]:.2f}"
    return result


def entry(connection, org, identifier):
    row = (
        connection.execute(
            text(SUMMARY + " WHERE e.id=:id AND e.organization_id=:org AND e.deleted_at IS NULL"),
            {"id": identifier, "org": org},
        )
        .mappings()
        .one_or_none()
    )
    if row is None:
        raise HTTPException(404, "Lançamento não encontrado.")
    return present(row)


def validate_fields(connection, org, payload):
    if not payload.description.strip():
        raise HTTPException(422, "Informe a descrição do lançamento.")
    validate_identification(
        connection,
        org,
        Identification(
            **{
                key: getattr(payload, key)
                for key in (
                    "category_id",
                    "subcategory_id",
                    "cost_center_id",
                    "party_id",
                )
            }
        ),
        require_complete=False,
        direction=payload.direction,
    )
    if payload.cost_center_group_id:
        group = (
            connection.execute(
                text(
                    "SELECT id,active FROM cost_center_groups WHERE id=:id AND organization_id=:org"
                ),
                {"id": payload.cost_center_group_id, "org": org},
            )
            .mappings()
            .first()
        )
        if not group or not group["active"]:
            raise HTTPException(422, "Selecione um agrupamento ativo desta organização.")
        if payload.cost_center_id and not connection.scalar(
            text(
                "SELECT 1 FROM cost_centers WHERE id=:id AND organization_id=:org AND cost_center_group_id=:group"
            ),
            {"id": payload.cost_center_id, "org": org, "group": payload.cost_center_group_id},
        ):
            raise HTTPException(
                422, "O Centro de Custos deve pertencer ao agrupamento selecionado."
            )
    if payload.account_id and not connection.scalar(
        text(
            "SELECT 1 FROM bank_accounts WHERE id=:id AND organization_id=:org AND active AND currency='BRL'"
        ),
        {"id": payload.account_id, "org": org},
    ):
        raise HTTPException(422, "Selecione uma conta ativa em BRL desta organização.")


def occurrence_date(first, frequency, index):
    if frequency == "WEEKLY":
        return first + timedelta(weeks=index)
    months = index if frequency == "MONTHLY" else index * 12 if frequency == "YEARLY" else 0
    year, month0 = divmod(first.year * 12 + first.month - 1 + months, 12)
    return date(year, month0 + 1, min(first.day, calendar.monthrange(year, month0 + 1)[1]))


@router.post("", status_code=201)
def create(organization_id: UUID, payload: NewEntry, request: Request):
    with request.app.state.database.begin() as connection:
        return create_entries(connection, organization_id, payload)


def create_entries(connection, organization_id, payload):
    if payload.frequency == "ONCE" and payload.occurrences != 1:
        raise HTTPException(422, "Lançamento único deve ter uma ocorrência.")
    try:
        dates = [
            occurrence_date(payload.due_on, payload.frequency, i)
            for i in range(payload.occurrences)
        ]
    except (ValueError, OverflowError) as error:
        raise HTTPException(422, "O período da recorrência é inválido.") from error
    digest = hashlib.sha256(
        payload.model_dump_json(
            exclude={"estimated_value"} if not payload.estimated_value else set()
        ).encode()
    ).hexdigest()
    lock_organization(connection, organization_id)
    prior = (
        connection.execute(
            text(
                "SELECT id,payload_hash FROM planned_series WHERE organization_id=:org AND request_key=:key"
            ),
            {"org": organization_id, "key": payload.request_key},
        )
        .mappings()
        .one_or_none()
    )
    if prior:
        if prior["payload_hash"] != digest:
            raise HTTPException(409, "Esta solicitação já foi usada com outros dados.")
        return {"created": payload.occurrences, "repeated": True}
    validate_fields(connection, organization_id, payload)
    series = connection.scalar(
        text(
            "INSERT INTO planned_series(organization_id,request_key,payload_hash,actor_id) VALUES(:org,:key,:hash,:actor) RETURNING id"
        ),
        {
            "org": organization_id,
            "key": payload.request_key,
            "hash": digest,
            "actor": actor(connection),
        },
    )
    values = payload.model_dump(exclude={"request_key"})
    if payload.cost_center_id:
        values["cost_center_group_id"] = None
    for index, due in enumerate(dates):
        connection.execute(
            text("""INSERT INTO planned_entries(organization_id,series_id,occurrence,occurrences,frequency,description,due_on,direction,expected_amount,account_id,category_id,subcategory_id,cost_center_id,party_id,notes,estimated_value,cost_center_group_id)
            VALUES(:org,:series,:occurrence,:occurrences,:frequency,:description,:due_on,:direction,:expected_amount,:account_id,:category_id,:subcategory_id,:cost_center_id,:party_id,:notes,:estimated_value,:cost_center_group_id)"""),
            {
                **values,
                "description": payload.description.strip(),
                "org": organization_id,
                "series": series,
                "occurrence": index + 1,
                "due_on": due,
            },
        )
    audit(
        connection,
        organization_id,
        "planned_series",
        series,
        "create",
        new=payload.model_dump(),
    )
    return {"created": len(dates), "repeated": False}


def planning_overview(rows):
    today = datetime.now(ZoneInfo("America/Sao_Paulo")).date()
    groups = {
        name: {"count": 0, "receivable": Decimal(0), "payable": Decimal(0)}
        for name in ("overdue", "due_today", "upcoming", "realized", "total")
    }
    for row in rows:
        if row["state"] == "cancelled":
            continue
        side = "receivable" if row["direction"] == "CREDIT" else "payable"
        groups["total"][side] += Decimal(row["paid"]) + Decimal(row["outstanding"])
        groups["total"]["count"] += 1
        if Decimal(row["paid"]) > 0:
            groups["realized"][side] += Decimal(row["paid"])
            groups["realized"]["count"] += 1
        if Decimal(row["outstanding"]) > 0:
            key = (
                "overdue"
                if row["due_on"] < today
                else "due_today"
                if row["due_on"] == today
                else "upcoming"
            )
            groups[key][side] += Decimal(row["outstanding"])
            groups[key]["count"] += 1
    return {
        name: {
            "count": value["count"],
            "receivable": f"{value['receivable']:.2f}",
            "payable": f"{value['payable']:.2f}",
            "net": f"{value['receivable'] - value['payable']:.2f}",
        }
        for name, value in groups.items()
    }


@router.get("")
def listing(
    organization_id: UUID,
    request: Request,
    entry_id: UUID | None = None,
    state: str = "all",
    direction: Literal["CREDIT", "DEBIT"] | None = None,
    estimated_value: bool | None = None,
    query: str = Query(default="", max_length=200),
    import_source: Literal["Conta Azul", "Sem Conta Azul"] | None = None,
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=100, ge=1, le=500),
    sort_by: Literal[
        "due_on", "revised_on", "description", "expected_amount", "paid", "outstanding", "state"
    ] = "due_on",
    sort_order: Literal["asc", "desc"] = "asc",
    selection_only: bool = False,
    start: date | None = None,
    end: date | None = None,
    date_basis: Literal["due_on", "expected_on"] = "due_on",
    account_id: str | None = None,
    category_id: str | None = None,
    subcategory_id: str | None = None,
    cost_center_id: str | None = None,
    cost_center_group_id: str | None = None,
    party_id: str | None = None,
):
    with request.app.state.database.connect() as connection:
        if not connection.scalar(
            text("SELECT 1 FROM organizations WHERE id=:org"), {"org": organization_id}
        ):
            raise HTTPException(404, "Organização não encontrada.")
        if start and end and start > end:
            raise HTTPException(422, "A data inicial deve vir antes da data final.")
        selected = {
            key: ids(value)
            for key, value in (
                ("account", account_id),
                ("category", category_id),
                ("sub", subcategory_id),
                ("center", cost_center_id),
                ("center_group", cost_center_group_id),
                ("party", party_id),
            )
        }
        for key, table in (
            ("account", "bank_accounts"),
            ("category", "categories"),
            ("center", "cost_centers"),
            ("center_group", "cost_center_groups"),
            ("party", "parties"),
        ):
            if selected[key] and connection.scalar(
                text(
                    f"SELECT count(*) FROM {table} WHERE id=ANY(CAST(:ids AS uuid[])) AND organization_id=:org"
                ),
                {"ids": selected[key], "org": organization_id},
            ) != len(selected[key]):
                raise HTTPException(422, "Selecione filtros desta organização.")
        if selected["sub"] and connection.scalar(
            text(
                "SELECT count(*) FROM subcategories s JOIN categories c ON c.id=s.category_id "
                "WHERE s.id=ANY(CAST(:ids AS uuid[])) AND c.organization_id=:org "
                "AND (CAST(:categories AS uuid[]) IS NULL OR c.id=ANY(CAST(:categories AS uuid[])))"
            ),
            {"ids": selected["sub"], "categories": selected["category"], "org": organization_id},
        ) != len(selected["sub"]):
            raise HTTPException(
                422, "A subclassificação deve pertencer à classificação e à organização."
            )
        params = {"org": organization_id, "direction": direction}
        sql = (
            SUMMARY
            + " WHERE e.organization_id=:org AND e.deleted_at IS NULL AND (CAST(:direction AS text) IS NULL OR e.direction=:direction)"
        )
        if entry_id:
            sql += " AND e.id=:entry_id"
            params["entry_id"] = entry_id
        if import_source == "Sem Conta Azul":
            sql += " AND h.entry_id IS NULL"
        elif import_source:
            sql += " AND h.source=:import_source"
            params["import_source"] = import_source
        date_column = "e.due_on" if date_basis == "due_on" else "COALESCE(d.expected_on,e.due_on)"
        if estimated_value is not None:
            sql += " AND e.estimated_value=:estimated"
            params["estimated"] = estimated_value
        for value, clause, key in (
            (start, date_column + ">=:start", "start"),
            (end, date_column + "<=:end", "end"),
            (selected["account"], "e.account_id=ANY(CAST(:account AS uuid[]))", "account"),
            (selected["category"], "e.category_id=ANY(CAST(:category AS uuid[]))", "category"),
            (selected["sub"], "e.subcategory_id=ANY(CAST(:sub AS uuid[]))", "sub"),
            (selected["center"], "e.cost_center_id=ANY(CAST(:center AS uuid[]))", "center"),
            (selected["party"], "e.party_id=ANY(CAST(:party AS uuid[]))", "party"),
            (
                selected["center_group"],
                "(CASE WHEN e.cost_center_id IS NOT NULL THEN cc.cost_center_group_id ELSE e.cost_center_group_id END)=ANY(CAST(:center_group AS uuid[]))",
                "center_group",
            ),
        ):
            if value is not None:
                sql += " AND " + clause
                params[key] = value
        words = "".join(
            c for c in unicodedata.normalize("NFD", query.lower()) if not unicodedata.combining(c)
        ).split()
        for i, word in enumerate(words):
            sql += f" AND translate(lower(concat_ws(' ',e.description,e.notes,h.source,p.display_name,c.name,cc.name)),'áàâãäéèêëíìîïóòôõöúùûüç','aaaaaeeeeiiiiooooouuuuc') LIKE :word{i}"
            params[f"word{i}"] = "%" + word + "%"
        rows = [
            present(row)
            for row in connection.execute(text(sql + " ORDER BY e.due_on,e.id"), params).mappings()
        ]
        overview = planning_overview(rows)
        today = datetime.now(ZoneInfo("America/Sao_Paulo")).date()
        states = choices(
            state,
            {
                "all",
                "active",
                "operational",
                "open",
                "partial",
                "realized",
                "cancelled",
                "upcoming",
                "overdue",
                "paid",
                "due_today",
                "with_payments",
                "loss",
            },
        )

        def state_matches(row, selected_state):
            if selected_state == "all":
                return True
            if selected_state == "active":
                return row["state"] != "cancelled"
            if selected_state == "operational":
                return row["state"] not in ("cancelled", "loss")
            if selected_state == "open":
                return row["state"] in ("open", "partial")
            if selected_state == "due_today":
                return row["state"] in ("open", "partial") and row["due_on"] == today
            if selected_state == "with_payments":
                return row["state"] != "cancelled" and Decimal(row["paid"]) > 0
            if selected_state == "upcoming":
                return row["state"] in ("open", "partial") and row["due_on"] > today
            if selected_state in ("overdue", "paid"):
                return row["situation"] == selected_state
            return row["state"] == selected_state

        rows = [row for row in rows if any(state_matches(row, item) for item in states)]
        situation_labels = {
            "upcoming": "A vencer",
            "overdue": "Vencido",
            "paid": "Baixado",
            "cancelled": "Cancelado",
            "loss": "Perda",
        }

        def order_value(row):
            if sort_by in {"expected_amount", "paid", "outstanding"}:
                return Decimal(row[sort_by])
            value = situation_labels[row["situation"]] if sort_by == "state" else row[sort_by]
            return "".join(
                c
                for c in unicodedata.normalize("NFD", str(value).casefold())
                if not unicodedata.combining(c)
            )

        rows.sort(key=order_value, reverse=sort_order == "desc")
        totals = {
            "expected_net": f"{sum((Decimal(row['expected_amount']) * (-1 if row['direction'] == 'DEBIT' else 1) for row in rows), Decimal(0)):.2f}",
            "paid_net": f"{sum((Decimal(row['paid']) * (-1 if row['direction'] == 'DEBIT' else 1) for row in rows), Decimal(0)):.2f}",
            "expected": f"{sum((Decimal(row['expected_amount']) for row in rows), Decimal(0)):.2f}",
            "paid": f"{sum((Decimal(row['paid']) for row in rows), Decimal(0)):.2f}",
            "receivable": f"{sum((Decimal(row['outstanding']) for row in rows if row['direction'] == 'CREDIT'), Decimal(0)):.2f}",
            "payable": f"{sum((Decimal(row['outstanding']) for row in rows if row['direction'] == 'DEBIT'), Decimal(0)):.2f}",
        }
        if selection_only:
            return {
                "rows": [
                    {
                        key: row[key]
                        for key in (
                            "id",
                            "version",
                            "direction",
                            "expected_amount",
                            "paid",
                            "outstanding",
                            "state",
                        )
                    }
                    for row in rows
                ],
                "total": len(rows),
            }
        start = (page - 1) * page_size
        return {
            "rows": rows[start : start + page_size],
            "total": len(rows),
            "totals": totals,
            "overview": overview,
        }


def edit_block_reason(row, changes):
    if row["state"] not in ("open", "partial"):
        return "A seleção contém títulos encerrados, cancelados ou marcados como perda. Nenhum foi alterado."
    if row["state"] == "partial":
        if changes.get("direction", row["direction"]) != row["direction"]:
            return "A natureza não pode mudar após baixa parcial. As baixas registradas são preservadas."
        principal = Decimal(row["paid"]) + Decimal(row["discount"]) - Decimal(row["surcharge"])
        if Decimal(changes.get("expected_amount", row["expected_amount"])) < principal:
            return "O valor do título não pode ser menor que o principal já liquidado."
    return None


def edit_selection(connection, organization_id, entry_id, payload):
    old = entry(connection, organization_id, entry_id)
    if old["version"] != payload.expected_version:
        raise HTTPException(409, "O lançamento mudou. Atualize antes de salvar.")
    if old["state"] not in ("open", "partial"):
        raise HTTPException(
            409, "Somente títulos em aberto ou com baixa parcial podem ser editados."
        )
    if payload.due_on != old["due_on"]:
        raise HTTPException(
            422, "Vencimento Original é imutável. Use o Diário de Cobrança para revisar a data."
        )
    validate_fields(connection, organization_id, payload)
    fields = payload.model_dump(
        exclude={"due_on", "expected_version", "scope", "expected_revision"}
    )
    if payload.cost_center_id:
        fields["cost_center_group_id"] = None
    changes = {
        key: value
        for key, value in fields.items()
        if value != (Decimal(old[key]) if key == "expected_amount" else old[key])
    }
    rows = (
        [old]
        if payload.scope == "current"
        else [
            present(row)
            for row in connection.execute(
                text(
                    SUMMARY
                    + """ WHERE e.organization_id=:org AND e.series_id=:series
                 AND e.occurrence>=:occurrence AND e.deleted_at IS NULL AND NOT e.cancelled
                 ORDER BY e.occurrence,e.id"""
                ),
                {
                    "org": organization_id,
                    "series": old["series_id"],
                    "occurrence": old["occurrence"],
                },
            ).mappings()
        ]
    )
    revision = hashlib.sha256(
        json.dumps(
            {
                "request": payload.model_dump(mode="json", exclude={"expected_revision"}),
                "rows": [[str(row["id"]), row["version"], row["state"]] for row in rows],
            },
            sort_keys=True,
        ).encode()
    ).hexdigest()
    return rows, changes, revision


@router.post("/{entry_id}/edit-preview")
def edit_preview(organization_id: UUID, entry_id: UUID, payload: EditEntry, request: Request):
    with request.app.state.database.begin() as connection:
        lock_organization(connection, organization_id)
        rows, changes, revision = edit_selection(connection, organization_id, entry_id, payload)
        return {
            "count": len(rows),
            "blocked": sum(bool(edit_block_reason(row, changes)) for row in rows),
            "revision": revision,
            "changed_fields": list(changes),
            "first_due_on": rows[0]["due_on"],
            "last_due_on": rows[-1]["due_on"],
        }


@router.put("/{entry_id}")
def edit(organization_id: UUID, entry_id: UUID, payload: EditEntry, request: Request):
    with request.app.state.database.begin() as connection:
        lock_organization(connection, organization_id)
        rows, changes, revision = edit_selection(connection, organization_id, entry_id, payload)
        if payload.scope == "following" and not payload.expected_revision:
            raise HTTPException(
                422, "Confira a prévia antes de alterar esta e as próximas ocorrências."
            )
        if payload.expected_revision and payload.expected_revision != revision:
            raise HTTPException(409, "A recorrência mudou. Atualize a prévia antes de salvar.")
        for row in rows:
            reason = edit_block_reason(row, changes)
            if reason:
                raise HTTPException(409, reason)
        for row in rows:
            validate_fields(
                connection,
                organization_id,
                EntryFields.model_validate(
                    {key: changes.get(key, row[key]) for key in EntryFields.model_fields}
                ),
            )
        for row in rows if changes else []:
            connection.execute(
                text(
                    "UPDATE planned_entries SET "
                    + ",".join(key + "=:" + key for key in changes)
                    + ",version=version+1 WHERE id=:id"
                ),
                {**changes, "id": row["id"]},
            )
            audit(
                connection,
                organization_id,
                "planned_entries",
                row["id"],
                "edit",
                row,
                {"changes": changes, "scope": payload.scope, "source_entry_id": entry_id},
            )
        return {
            **entry(connection, organization_id, entry_id),
            "updated": len(rows) if changes else 0,
        }


@router.post("/{entry_id}/cancel")
def cancel(organization_id: UUID, entry_id: UUID, payload: Version, request: Request):
    with request.app.state.database.begin() as connection:
        lock_organization(connection, organization_id)
        old = entry(connection, organization_id, entry_id)
        if old["version"] != payload.expected_version:
            raise HTTPException(409, "O lançamento mudou. Atualize antes de cancelar.")
        if old["state"] not in ("open", "partial"):
            raise HTTPException(409, "Este lançamento não possui saldo em aberto.")
        connection.execute(
            text("UPDATE planned_entries SET cancelled=true,version=version+1 WHERE id=:id"),
            {"id": entry_id},
        )
        audit(connection, organization_id, "planned_entries", entry_id, "cancel", old)
        return entry(connection, organization_id, entry_id)


def exclusion_selection(connection, org, old, scope):
    condition = (
        "e.id=:id" if scope == "current" else "e.series_id=:series AND e.occurrence>=:occurrence"
    )
    rows = [
        present(row)
        for row in connection.execute(
            text(
                SUMMARY
                + " WHERE e.organization_id=:org AND e.deleted_at IS NULL AND "
                + condition
                + " ORDER BY e.occurrence"
            ),
            {
                "org": org,
                "id": old["id"],
                "series": old["series_id"],
                "occurrence": old["occurrence"],
            },
        ).mappings()
    ]
    # Revisão otimista de toda a seleção: não excluir parcelas alteradas após a prévia.
    revision = hashlib.sha256(
        json.dumps([[str(row["id"]), row["version"], row["can_delete"]] for row in rows]).encode()
    ).hexdigest()
    return rows, revision


@router.get("/{entry_id}/exclusion-preview")
def exclusion_preview(
    organization_id: UUID,
    entry_id: UUID,
    request: Request,
    scope: Literal["current", "following"] = "current",
):
    with request.app.state.database.begin() as connection:
        lock_organization(connection, organization_id)
        old = entry(connection, organization_id, entry_id)
        rows, revision = exclusion_selection(connection, organization_id, old, scope)
        return {
            "count": len(rows),
            "blocked": sum(not row["can_delete"] for row in rows),
            "revision": revision,
            "version": old["version"],
            "description": old["description"],
            "total_expected": f"{sum((Decimal(row['expected_amount']) for row in rows), Decimal(0)):.2f}",
            "first_due_on": rows[0]["due_on"],
            "last_due_on": rows[-1]["due_on"],
        }


@router.post("/{entry_id}/exclude")
def exclude(organization_id: UUID, entry_id: UUID, payload: Exclusion, request: Request):
    with request.app.state.database.begin() as connection:
        lock_organization(connection, organization_id)
        old = entry(connection, organization_id, entry_id)
        rows, revision = exclusion_selection(connection, organization_id, old, payload.scope)
        if old["version"] != payload.expected_version or revision != payload.expected_revision:
            raise HTTPException(409, "A seleção mudou. Atualize a prévia antes de excluir.")
        if any(not row["can_delete"] for row in rows):
            raise HTTPException(
                409,
                "A seleção possui histórico de baixas e não pode ser excluída. Nenhum lançamento foi excluído.",
            )
        for row in rows:
            connection.execute(
                text("UPDATE planned_entries SET deleted_at=now(),version=version+1 WHERE id=:id"),
                {"id": row["id"]},
            )
            audit(
                connection,
                organization_id,
                "planned_entries",
                row["id"],
                "exclude",
                row,
                {"scope": payload.scope, "source_entry_id": str(entry_id)},
            )
        return {"excluded": len(rows)}


@router.get("/links/{transaction_id}")
def link_info(organization_id: UUID, transaction_id: UUID, request: Request):
    with request.app.state.database.connect() as connection:
        transaction(connection, organization_id, transaction_id)
        link = (
            connection.execute(text(ACTIVE_LINK), {"tx": transaction_id, "org": organization_id})
            .mappings()
            .first()
        )
        return (
            {
                "link_id": link["id"],
                "entry": entry(connection, organization_id, link["entry_id"]),
            }
            if link
            else None
        )


@router.get("/suggestions/{transaction_id}")
def suggestions(
    organization_id: UUID,
    transaction_id: UUID,
    request: Request,
    party_id: UUID | None = None,
    derive_party: bool = True,
):
    """Cliente explícito + saldo/vencimento; nunca vincula automaticamente."""
    with request.app.state.database.connect() as connection:
        record = transaction(connection, organization_id, transaction_id)
        party = party_id or (record.get("party_id") if derive_party else None)
        if not party and derive_party:
            suggestion = connection.scalar(
                text("""SELECT payload FROM transaction_suggestions
                    WHERE transaction_id=:tx AND organization_id=:org
                    ORDER BY created_at DESC LIMIT 1"""),
                {"tx": transaction_id, "org": organization_id},
            )
            party = suggestion.get("party_id") if suggestion else None
        if not party:
            return {
                "rows": [],
                "reason": "Identifique o cliente para sugerir seus títulos.",
            }
        rows = [
            present(row)
            for row in connection.execute(
                text(
                    SUMMARY
                    + """ WHERE e.organization_id=:org AND e.party_id=:party
                    AND e.direction=:direction AND e.currency=:currency
                    AND e.deleted_at IS NULL AND NOT e.cancelled
                    AND (e.account_id IS NULL OR e.account_id=:account)"""
                ),
                {
                    "org": organization_id,
                    "party": party,
                    "direction": record["direction"],
                    "currency": record["currency"],
                    "account": record["account_id"],
                },
            ).mappings()
        ]
        rows = [r for r in rows if r["state"] in ("open", "partial")]
        exact = sum(Decimal(r["outstanding"]) == record["amount"] for r in rows)
        for row in rows:
            matches = Decimal(row["outstanding"]) == record["amount"]
            row["confidence"] = "HIGH" if matches and exact == 1 else "MEDIUM"
            row["reason"] = (
                "Mesmo cliente e saldo igual ao valor do extrato. Confira o vencimento."
                if matches
                else "Mesmo cliente, com diferença de valor. Revise a baixa e o saldo."
            )
        rows.sort(
            key=lambda r: (
                Decimal(r["outstanding"]) != record["amount"],
                abs((r["due_on"] - record["posted_on"]).days),
                r["due_on"],
                str(r["id"]),
            )
        )
        return {"rows": rows, "reason": "Sugestões aguardam confirmação do operador."}


@router.get("/{entry_id}/settlements")
def settlements(organization_id: UUID, entry_id: UUID, request: Request):
    with request.app.state.database.connect() as connection:
        title = entry(connection, organization_id, entry_id)
        rows = connection.execute(
            text("""SELECT l.id,l.transaction_id,l.amount,l.finish,l.created_at,
            l.discount,l.surcharge,l.review_json,
            (SELECT count(*) FROM entry_settlements sibling WHERE sibling.transaction_id=l.transaction_id AND NOT EXISTS(SELECT 1 FROM settlement_reversals rev WHERE rev.settlement_id=sibling.id)) AS active_links,
            t.posted_on,t.raw_description,a.label AS account_label,
            EXISTS(SELECT 1 FROM settlement_reversals r WHERE r.settlement_id=l.id) AS reversed
            FROM entry_settlements l JOIN bank_transactions t ON t.id=l.transaction_id
            JOIN bank_accounts a ON a.id=t.account_id WHERE l.entry_id=:id ORDER BY l.created_at DESC"""),
            {"id": entry_id},
        ).mappings()
        result = [
            {
                **dict(row),
                **{key: f"{row[key]:.2f}" for key in ("amount", "discount", "surcharge")},
            }
            for row in rows
        ]
        if title.get("import_source") and title.get("imported_received_on"):
            imported = (
                connection.execute(
                    text("SELECT * FROM receivable_import_rows WHERE entry_id=:id"),
                    {"id": entry_id},
                )
                .mappings()
                .one()
            )
            if imported["received_amount"] > 0:
                result.append(
                    {
                        "id": "import-" + str(entry_id),
                        "transaction_id": None,
                        "amount": f"{imported['received_amount']:.2f}",
                        "posted_on": imported["received_on"],
                        "raw_description": "Recebimento histórico informado pelo Conta Azul. Não representa uma nova movimentação financeira.",
                        "reversed": False,
                        "active_links": 0,
                        "account_label": "Histórico importado · Conta Azul",
                        "discount": f"{imported['applied_discount']:.2f}",
                        "surcharge": f"{imported['applied_surcharge']:.2f}",
                        "historical": True,
                    }
                )
        return result


@router.post("/{entry_id}/settle")
def settle(organization_id: UUID, entry_id: UUID, payload: Settlement, request: Request):
    with request.app.state.database.begin() as connection:
        lock_organization(connection, organization_id)
        record = transaction(connection, organization_id, payload.transaction_id)
        old = entry(connection, organization_id, entry_id)
        from app.receipt_distribution import current_distribution

        if current_distribution(connection, organization_id, payload.transaction_id):
            raise HTTPException(409, "Este movimento possui distribuição. Revise suas parcelas.")
        prior = (
            connection.execute(
                text(ACTIVE_LINK),
                {"org": organization_id, "tx": payload.transaction_id},
            )
            .mappings()
            .one_or_none()
        )
        digest = hashlib.sha256(payload.model_dump_json().encode()).hexdigest()
        if prior:
            if prior["entry_id"] == entry_id:
                if prior["payload_hash"] and prior["payload_hash"] != digest:
                    raise HTTPException(
                        409, "A baixa já foi gravada com outros dados. Atualize a tela."
                    )
                return {"linked": True, "repeated": True}
            raise HTTPException(409, "Este movimento já está vinculado a outro lançamento.")
        if (
            old["version"] != payload.expected_entry_version
            or (record.get("version") or 0) != payload.expected_transaction_version
        ):
            raise HTTPException(409, "Os dados mudaram. Atualize antes de vincular.")
        if old["state"] not in ("open", "partial"):
            raise HTTPException(409, "Selecione um lançamento em aberto.")
        if old["direction"] != record["direction"] or old["currency"] != record["currency"]:
            raise HTTPException(
                422,
                "A direção e a moeda do movimento devem corresponder ao lançamento.",
            )
        if old["account_id"] and old["account_id"] != record["account_id"]:
            raise HTTPException(
                422,
                "O lançamento está previsto para outra conta bancária. Revise antes de vincular.",
            )
        remaining = Decimal(old["outstanding"])
        received = record["amount"]
        treatment = payload.difference_treatment
        if treatment is None:
            treatment = (
                "SURCHARGE"
                if received > remaining
                else "DISCOUNT"
                if payload.finish
                else "KEEP_OPEN"
            )
        if treatment == "DISCOUNT" and received >= remaining:
            raise HTTPException(422, "Desconto exige valor recebido menor que o saldo em aberto.")
        if treatment == "SURCHARGE" and received <= remaining:
            raise HTTPException(422, "Acréscimo exige valor recebido maior que o saldo em aberto.")
        if received > remaining and treatment != "SURCHARGE":
            raise HTTPException(422, "Confirme o acréscimo comercial para quitar com valor maior.")
        discount = remaining - received if treatment == "DISCOUNT" else Decimal(0)
        surcharge = received - remaining if treatment == "SURCHARGE" else Decimal(0)
        if (discount or surcharge) and not payload.confirm_difference:
            raise HTTPException(422, "Confirme a diferença de valor antes de concluir a baixa.")
        fields = {
            key: getattr(payload, key) if key in payload.model_fields_set else old[key]
            for key in ("party_id", "category_id", "subcategory_id", "cost_center_id")
        }
        if not fields["cost_center_id"]:
            raise HTTPException(
                422,
                "Informe o centro de custos da baixa. O título original será preservado.",
            )
        if old.get("effective_group_id") and not connection.scalar(
            text(
                "SELECT 1 FROM cost_centers WHERE id=:id AND organization_id=:org AND cost_center_group_id=:group"
            ),
            {
                "id": fields["cost_center_id"],
                "org": organization_id,
                "group": old["effective_group_id"],
            },
        ):
            raise HTTPException(422, "Selecione um Centro de Custos do agrupamento do título.")
        identification = Identification(
            **fields,
            notes=payload.notes,
            customer_group_id=record.get("customer_group_id") if not fields["party_id"] else None,
            expected_version=payload.expected_transaction_version,
        )
        identification_result = save_identification(
            connection, organization_id, record, identification
        )
        review = {
            "identification": identification.model_dump(mode="json"),
            "original_title": {
                key: old[key] for key in (*fields.keys(), "expected_amount", "due_on")
            },
            "outstanding_before": str(remaining),
            "treatment": treatment,
            "discount": str(discount),
            "surcharge": str(surcharge),
        }
        identifier = connection.scalar(
            text(
                """INSERT INTO entry_settlements(entry_id,transaction_id,amount,finish,actor_id,
                    discount,surcharge,review_json,payload_hash)
                    VALUES(:entry,:tx,:amount,:finish,:actor,:discount,:surcharge,CAST(:review AS jsonb),:hash) RETURNING id"""
            ),
            {
                "entry": entry_id,
                "tx": payload.transaction_id,
                "amount": record["amount"],
                "finish": treatment != "KEEP_OPEN",
                "discount": discount,
                "surcharge": surcharge,
                "review": json.dumps(review, default=str),
                "hash": digest,
                "actor": actor(connection),
            },
        )
        connection.execute(
            text("UPDATE planned_entries SET version=version+1 WHERE id=:id"),
            {"id": entry_id},
        )
        audit(
            connection,
            organization_id,
            "entry_settlements",
            identifier,
            "settle",
            new={
                "entry_id": entry_id,
                "transaction_id": payload.transaction_id,
                "amount": record["amount"],
                "review": review,
            },
        )
        return {
            "linked": True,
            "entry": entry(connection, organization_id, entry_id),
            "allocation_pending": identification_result.get("allocation_pending", []),
        }


@router.post("/links/{transaction_id}/reverse")
def reverse(organization_id: UUID, transaction_id: UUID, request: Request):
    with request.app.state.database.begin() as connection:
        lock_organization(connection, organization_id)
        transaction(connection, organization_id, transaction_id)
        links = (
            connection.execute(text(ACTIVE_LINK), {"org": organization_id, "tx": transaction_id})
            .mappings()
            .all()
        )
        if not links:
            raise HTTPException(404, "Vínculo ativo não encontrado.")
        if any(
            entry(connection, organization_id, link["entry_id"])["state"] == "loss"
            for link in links
        ):
            raise HTTPException(
                409, "Reabra o título marcado como Perda antes de desfazer a baixa."
            )
        for link in links:
            identifier = connection.scalar(
                text(
                    "INSERT INTO settlement_reversals(settlement_id,actor_id) VALUES(:link,:actor) RETURNING id"
                ),
                {"link": link["id"], "actor": actor(connection)},
            )
            connection.execute(
                text("UPDATE planned_entries SET version=version+1 WHERE id=:id"),
                {"id": link["entry_id"]},
            )
            audit(
                connection,
                organization_id,
                "settlement_reversals",
                identifier,
                "reverse",
                new={"settlement_id": link["id"], "entry_id": link["entry_id"]},
            )
        return {"reversed": True, "count": len(links)}
