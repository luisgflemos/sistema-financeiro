"""One bank fact, multiple managerial allocations and optional title settlements."""

import hashlib
import json
from decimal import Decimal
from uuid import UUID

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import text

from app.catalog import lock_organization
from app.planning import ACTIVE_LINK, audit, entry
from app.statements import actor
from app.transactions import (
    Identification,
    save_identification,
    transaction,
    validate_identification,
)

router = APIRouter(prefix="/organizations/{organization_id}/transactions", tags=["Distribuições"])
ZERO = Decimal("0.00")


class Allocation(BaseModel):
    model_config = ConfigDict(extra="forbid")
    entry_id: UUID | None = None
    expected_entry_version: int | None = Field(default=None, ge=1)
    party_id: UUID | None = None
    category_id: UUID
    subcategory_id: UUID
    cost_center_id: UUID
    amount: Decimal = Field(gt=0, max_digits=18, decimal_places=2)
    discount: Decimal = Field(default=ZERO, ge=0, max_digits=18, decimal_places=2)
    surcharge: Decimal = Field(default=ZERO, ge=0, max_digits=18, decimal_places=2)
    finish: bool = False


class Distribution(BaseModel):
    model_config = ConfigDict(extra="forbid")
    request_key: UUID
    expected_transaction_version: int = Field(ge=0)
    notes: str | None = Field(default=None, max_length=4000)
    rows: list[Allocation] = Field(min_length=1, max_length=200)
    confirm_adjustments: bool = False


def current_distribution(connection, org, tx):
    return (
        connection.execute(
            text("""
        SELECT d.* FROM receipt_distributions d
        JOIN transaction_identifications i ON i.id=d.identification_id
        WHERE d.organization_id=:org AND d.transaction_id=:tx
        AND i.version=(SELECT max(v.version) FROM transaction_identifications v WHERE v.transaction_id=:tx)
    """),
            {"org": org, "tx": tx},
        )
        .mappings()
        .one_or_none()
    )


def validate(connection, org, record, payload):
    if (record.get("version") or 0) != payload.expected_transaction_version:
        raise HTTPException(409, "O movimento mudou. Atualize antes de distribuir.")
    if connection.execute(text(ACTIVE_LINK), {"org": org, "tx": record["id"]}).first():
        raise HTTPException(409, "Desvincule as baixas existentes antes de redistribuir.")
    if sum((r.amount for r in payload.rows), ZERO) != record["amount"]:
        raise HTTPException(
            422, "A soma dos valores recebidos deve fechar exatamente com o extrato."
        )
    reviewed = []
    for row in payload.rows:
        identification = Identification(
            **row.model_dump(
                include={"party_id", "category_id", "subcategory_id", "cost_center_id"}
            )
        )
        validate_identification(connection, org, identification, direction=record["direction"])
        if row.discount and row.surcharge:
            raise HTTPException(422, "Use desconto ou acréscimo em cada parcela.")
        principal = row.amount + row.discount - row.surcharge
        if principal <= 0:
            raise HTTPException(422, "O valor principal da parcela deve ser positivo.")
        title = None
        if row.entry_id:
            title = entry(connection, org, row.entry_id)
            if title["version"] != row.expected_entry_version or title["state"] not in (
                "open",
                "partial",
            ):
                raise HTTPException(409, "Um título mudou ou já foi baixado. Atualize a seleção.")
            if title.get("effective_group_id") and not connection.scalar(
                text(
                    "SELECT 1 FROM cost_centers WHERE id=:id AND organization_id=:org AND cost_center_group_id=:group"
                ),
                {"id": row.cost_center_id, "org": org, "group": title["effective_group_id"]},
            ):
                raise HTTPException(422, "Selecione um Centro de Custos do agrupamento do título.")
            if title["direction"] != record["direction"] or title["currency"] != record["currency"]:
                raise HTTPException(422, "Escolha títulos com a mesma direção e moeda do extrato.")
        elif row.finish or row.expected_entry_version is not None:
            raise HTTPException(422, "A opção de quitação exige um título vinculado.")
        reviewed.append(
            {
                "title": title,
                "principal": principal,
                "remaining": max(ZERO, Decimal(title["outstanding"]) - principal)
                if title
                else ZERO,
            }
        )
    for identifier in {r.entry_id for r in payload.rows if r.entry_id}:
        indices = [i for i, r in enumerate(payload.rows) if r.entry_id == identifier]
        balance = Decimal(reviewed[indices[0]]["title"]["outstanding"])
        principal = sum((reviewed[i]["principal"] for i in indices), ZERO)
        if principal > balance or (
            any(payload.rows[i].finish or payload.rows[i].discount for i in indices)
            and principal != balance
        ):
            raise HTTPException(
                422,
                "Para quitar, ajuste desconto ou acréscimo ao saldo do título; ou mantenha a diferença em aberto.",
            )
        for i in indices:
            reviewed[i]["remaining"] = balance - principal
    return reviewed


@router.post("/{transaction_id}/distribution/preview")
def preview(organization_id: UUID, transaction_id: UUID, payload: Distribution, request: Request):
    with request.app.state.database.begin() as connection:
        lock_organization(connection, organization_id)
        record = transaction(connection, organization_id, transaction_id)
        reviewed = validate(connection, organization_id, record, payload)
        return {
            "received": f"{record['amount']:.2f}",
            "rows": [
                {"principal": f"{r['principal']:.2f}", "remaining": f"{r['remaining']:.2f}"}
                for r in reviewed
            ],
            "adjustments": any(r.discount or r.surcharge for r in payload.rows),
        }


@router.post("/{transaction_id}/distribution")
def save(organization_id: UUID, transaction_id: UUID, payload: Distribution, request: Request):
    digest = hashlib.sha256(payload.model_dump_json().encode()).hexdigest()
    with request.app.state.database.begin() as connection:
        lock_organization(connection, organization_id)
        record = transaction(connection, organization_id, transaction_id)
        prior = (
            connection.execute(
                text(
                    "SELECT * FROM receipt_distributions WHERE organization_id=:org AND request_key=:key"
                ),
                {"org": organization_id, "key": payload.request_key},
            )
            .mappings()
            .one_or_none()
        )
        if prior:
            if prior["transaction_id"] != transaction_id or prior["payload_hash"] != digest:
                raise HTTPException(409, "Esta confirmação já foi usada com outros dados.")
            active = current_distribution(connection, organization_id, transaction_id)
            if not active or active["id"] != prior["id"]:
                raise HTTPException(409, "Esta distribuição foi substituída. Atualize a tela.")
            reversed_links = connection.scalar(
                text(
                    "SELECT 1 FROM entry_settlements l JOIN settlement_reversals r ON r.settlement_id=l.id WHERE l.transaction_id=:tx AND l.payload_hash=:hash LIMIT 1"
                ),
                {"tx": transaction_id, "hash": digest},
            )
            if reversed_links:
                raise HTTPException(
                    409, "As baixas desta distribuição foram desfeitas. Atualize a tela."
                )
            return {"saved": True, "repeated": True}
        reviewed = validate(connection, organization_id, record, payload)
        if any(r.discount or r.surcharge for r in payload.rows) and not payload.confirm_adjustments:
            raise HTTPException(
                422, "Confirme os descontos e acréscimos comerciais antes de concluir."
            )
        first = payload.rows[0]
        # The parent identifies the bank fact; reporting always reads its allocation rows.
        save_identification(
            connection,
            organization_id,
            record,
            Identification(
                **first.model_dump(
                    include={"party_id", "category_id", "subcategory_id", "cost_center_id"}
                ),
                notes=payload.notes,
                expected_version=payload.expected_transaction_version,
            ),
            apply_allocation=False,
        )
        identification_id = connection.scalar(
            text(
                "SELECT id FROM transaction_identifications WHERE transaction_id=:tx ORDER BY version DESC LIMIT 1"
            ),
            {"tx": transaction_id},
        )
        group = connection.scalar(
            text("""INSERT INTO receipt_distributions(organization_id,transaction_id,identification_id,request_key,payload_hash,actor_id)
            VALUES(:org,:tx,:ident,:key,:hash,:actor) RETURNING id"""),
            {
                "org": organization_id,
                "tx": transaction_id,
                "ident": identification_id,
                "key": payload.request_key,
                "hash": digest,
                "actor": actor(connection),
            },
        )
        for position, (row, review) in enumerate(zip(payload.rows, reviewed, strict=True), 1):
            values = row.model_dump()
            review_json = json.dumps(
                {
                    "allocation": values,
                    "original_title": review["title"],
                    "principal": review["principal"],
                    "remaining": review["remaining"],
                },
                default=str,
            )
            allocation = connection.scalar(
                text("""INSERT INTO receipt_allocations(distribution_id,position,entry_id,party_id,category_id,subcategory_id,cost_center_id,amount,discount,surcharge,finish,review_json)
                VALUES(:group,:position,:entry_id,:party_id,:category_id,:subcategory_id,:cost_center_id,:amount,:discount,:surcharge,:finish,CAST(:review AS jsonb)) RETURNING id"""),
                {**values, "group": group, "position": position, "review": review_json},
            )
            if row.entry_id:
                connection.execute(
                    text("""INSERT INTO entry_settlements(entry_id,transaction_id,amount,finish,actor_id,discount,surcharge,review_json,payload_hash,allocation_id)
                    VALUES(:entry_id,:tx,:amount,:closed,:actor,:discount,:surcharge,CAST(:review AS jsonb),:hash,:allocation)"""),
                    {
                        **values,
                        "tx": transaction_id,
                        "closed": review["remaining"] == 0,
                        "actor": actor(connection),
                        "review": review_json,
                        "hash": digest,
                        "allocation": allocation,
                    },
                )
                connection.execute(
                    text("UPDATE planned_entries SET version=version+1 WHERE id=:id"),
                    {"id": row.entry_id},
                )
        audit(
            connection,
            organization_id,
            "receipt_distributions",
            group,
            "distribute",
            new=payload.model_dump(mode="json"),
        )
        from app.allocation_rules import apply_for_transaction

        pending = apply_for_transaction(connection, organization_id, transaction_id)
        return {
            "allocation_pending": pending,
            "saved": True,
            "version": payload.expected_transaction_version + 1,
            "count": len(payload.rows),
        }


@router.get("/{transaction_id}/distribution")
def details(organization_id: UUID, transaction_id: UUID, request: Request):
    with request.app.state.database.connect() as connection:
        record = transaction(connection, organization_id, transaction_id)
        group = current_distribution(connection, organization_id, transaction_id)
        if not group:
            return None
        rows = (
            connection.execute(
                text("""SELECT r.*,p.display_name AS party_name,c.name AS category_name,s.name AS subcategory_name,cc.name AS cost_center_name,e.description AS entry_description,
            EXISTS(SELECT 1 FROM entry_settlements l WHERE l.allocation_id=r.id AND NOT EXISTS(SELECT 1 FROM settlement_reversals v WHERE v.settlement_id=l.id)) AS linked
            FROM receipt_allocations r LEFT JOIN parties p ON p.id=r.party_id
            JOIN categories c ON c.id=r.category_id JOIN subcategories s ON s.id=r.subcategory_id JOIN cost_centers cc ON cc.id=r.cost_center_id
            LEFT JOIN planned_entries e ON e.id=r.entry_id WHERE r.distribution_id=:id ORDER BY r.position"""),
                {"id": group["id"]},
            )
            .mappings()
            .all()
        )
        return {
            "id": group["id"],
            "version": record["version"],
            "rows": [
                {**dict(r), **{k: f"{r[k]:.2f}" for k in ("amount", "discount", "surcharge")}}
                for r in rows
            ],
        }
