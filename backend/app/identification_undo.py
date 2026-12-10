"""Desfaz somente confirmações do operador que continuam sendo a versão vigente."""

import json
from uuid import UUID

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import text

from app.catalog import lock_organization
from app.statements import actor

router = APIRouter(
    prefix="/organizations/{organization_id}/identification-undos", tags=["Transações"]
)


class Selection(BaseModel):
    model_config = ConfigDict(extra="forbid")
    ids: list[UUID] = Field(min_length=1, max_length=10)
    request_key: UUID


def recent(connection, org, user):
    return [
        dict(r)
        for r in connection.execute(
            text("""
        SELECT i.id,i.transaction_id,i.version,i.created_at,t.posted_on,t.raw_description,
            t.direction,t.amount,a.label AS account_label,c.name AS category_name,
            sc.name AS subcategory_name,cc.name AS cost_center_name,
            CASE WHEN x.transaction_id IS NOT NULL THEN 'O movimento foi excluído.'
                WHEN i.version<>(SELECT max(v.version) FROM transaction_identifications v WHERE v.transaction_id=t.id)
                    THEN 'Este movimento foi alterado depois desta classificação.'
                WHEN EXISTS(SELECT 1 FROM entry_settlements s WHERE s.transaction_id=t.id)
                    THEN 'Existe histórico de baixa vinculada. Revise a baixa antes de corrigir.'
                WHEN EXISTS(SELECT 1 FROM receipt_distributions d WHERE d.transaction_id=t.id)
                    THEN 'Existe distribuição de recebimento. Revise a distribuição antes de corrigir.'
                ELSE NULL END AS blocked_reason
        FROM transaction_identifications i
        JOIN bank_transactions t ON t.id=i.transaction_id
        JOIN bank_accounts a ON a.id=t.account_id AND a.organization_id=i.organization_id
        LEFT JOIN transaction_exclusions x ON x.transaction_id=t.id
        LEFT JOIN categories c ON c.id=i.category_id
        LEFT JOIN subcategories sc ON sc.id=i.subcategory_id
        LEFT JOIN cost_centers cc ON cc.id=i.cost_center_id
        WHERE i.organization_id=:org AND i.actor_id=:actor AND i.method IN ('OPERATOR','AI_CONFIRMED')
        ORDER BY i.created_at DESC,i.version DESC,i.id DESC LIMIT 10
    """),
            {"org": org, "actor": user},
        ).mappings()
    ]


@router.get("")
def list_recent(organization_id: UUID, request: Request):
    with request.app.state.database.begin() as connection:
        return {
            "rows": [
                {**r, "amount": f"{r['amount']:.2f}"}
                for r in recent(connection, organization_id, actor(connection))
            ]
        }


@router.post("")
def undo(organization_id: UUID, payload: Selection, request: Request):
    identifiers = sorted(set(payload.ids))
    if len(identifiers) != len(payload.ids):
        raise HTTPException(422, "Selecione cada classificação uma única vez.")
    with request.app.state.database.begin() as connection:
        lock_organization(connection, organization_id)
        user = actor(connection)
        previous = connection.scalar(
            text(
                "SELECT new_json FROM audit_events WHERE organization_id=:org AND actor_id=:actor AND entity_id=:key AND action='undo_classifications'"
            ),
            {"org": organization_id, "actor": user, "key": payload.request_key},
        )
        selection = [str(i) for i in identifiers]
        if previous:
            if previous["ids"] != selection:
                raise HTTPException(409, "Esta confirmação já foi utilizada para outra seleção.")
            return {"undone": len(selection), "repeated": True}
        rows = {r["id"]: r for r in recent(connection, organization_id, user)}
        if any(i not in rows for i in identifiers):
            raise HTTPException(
                409, "A lista de confirmações mudou. Atualize e selecione novamente."
            )
        chosen = [rows[i] for i in identifiers]
        if any(r["blocked_reason"] for r in chosen):
            raise HTTPException(
                409,
                "A seleção contém alterações posteriores ou vínculos. Nenhuma classificação foi desfeita. Atualize a lista para ver o motivo.",
            )
        for row in chosen:
            new_id = connection.scalar(
                text("""INSERT INTO transaction_identifications(
                transaction_id,organization_id,version,movement_kind,method,actor_id)
                VALUES(:tx,:org,:version,'NORMAL','UNDONE',:actor) RETURNING id"""),
                {
                    "tx": row["transaction_id"],
                    "org": organization_id,
                    "version": row["version"] + 1,
                    "actor": user,
                },
            )
            connection.execute(
                text("""INSERT INTO audit_events(organization_id,actor_id,entity_type,entity_id,action,old_json,new_json)
                VALUES(:org,:actor,'transaction_identifications',:id,'undo_identification',CAST(:old AS jsonb),CAST(:new AS jsonb))"""),
                {
                    "org": organization_id,
                    "actor": user,
                    "id": new_id,
                    "old": json.dumps(
                        {
                            "identification_id": str(row["id"]),
                            "transaction_id": str(row["transaction_id"]),
                            "version": row["version"],
                        }
                    ),
                    "new": json.dumps(
                        {
                            "method": "UNDONE",
                            "version": row["version"] + 1,
                            "request_key": str(payload.request_key),
                        }
                    ),
                },
            )
        connection.execute(
            text("""INSERT INTO audit_events(organization_id,actor_id,entity_type,entity_id,action,new_json)
            VALUES(:org,:actor,'transaction_identifications',:key,'undo_classifications',CAST(:data AS jsonb))"""),
            {
                "org": organization_id,
                "actor": user,
                "key": payload.request_key,
                "data": json.dumps({"ids": selection}),
            },
        )
        return {"undone": len(chosen), "repeated": False}
