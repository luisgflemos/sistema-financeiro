"""Append-only financial follow-ups; the latest record supplies the revised date."""

import hashlib
from datetime import date
from uuid import UUID

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import text

from app.catalog import lock_organization
from app.planning import audit, entry
from app.statements import actor

router = APIRouter(prefix="/organizations/{organization_id}/planned-entries", tags=["Lançamentos"])


class FollowUp(BaseModel):
    model_config = ConfigDict(extra="forbid")
    expected_on: date
    summary: str = Field(min_length=3, max_length=4000)
    expected_version: int = Field(ge=1)
    request_key: UUID


def append_follow_up(connection, org, identifier, day, summary, key, digest, source="MANUAL"):
    title = "Contato de Cobrança" if source == "MANUAL" else "Revisão de Fluxo de Caixa"
    record = connection.scalar(
        text("""INSERT INTO cash_entry_dates
            (organization_id,entry_id,expected_on,reason,request_key,payload_hash,actor_id,title,source)
            VALUES(:org,:entry,:day,:summary,:key,:hash,:actor,:title,:source) RETURNING id"""),
        {
            "org": org,
            "entry": identifier,
            "day": day,
            "summary": summary,
            "key": key,
            "hash": digest,
            "actor": actor(connection),
            "title": title,
            "source": source,
        },
    )
    connection.execute(
        text("UPDATE planned_entries SET version=version+1 WHERE id=:id AND organization_id=:org"),
        {"id": identifier, "org": org},
    )
    audit(
        connection,
        org,
        "cash_entry_dates",
        record,
        "follow_up",
        new={
            "entry_id": identifier,
            "expected_on": day,
            "summary": summary,
            "title": title,
            "source": source,
        },
    )
    return record


@router.get("/{entry_id}/collection-diary")
def diary(organization_id: UUID, entry_id: UUID, request: Request):
    with request.app.state.database.connect() as connection:
        record = entry(connection, organization_id, entry_id)
        rows = (
            connection.execute(
                text("""
            SELECT d.id,d.expected_on,d.reason AS summary,d.title,d.source,d.created_at,
                u.display_name AS operator_name
            FROM cash_entry_dates d JOIN users u ON u.id=d.actor_id
            WHERE d.organization_id=:org AND d.entry_id=:id
            ORDER BY d.created_at DESC,d.id DESC
        """),
                {"org": organization_id, "id": entry_id},
            )
            .mappings()
            .all()
        )
        return {"entry": record, "rows": [dict(r) for r in rows]}


@router.post("/{entry_id}/collection-diary", status_code=201)
def add(organization_id: UUID, entry_id: UUID, payload: FollowUp, request: Request):
    if len(payload.summary.strip()) < 3:
        raise HTTPException(422, "Informe o resumo da conversa.")
    digest = hashlib.sha256(payload.model_dump_json().encode()).hexdigest()
    with request.app.state.database.begin() as connection:
        lock_organization(connection, organization_id)
        record = entry(connection, organization_id, entry_id)
        prior = (
            connection.execute(
                text("""SELECT entry_id,payload_hash FROM cash_entry_dates
            WHERE organization_id=:org AND request_key=:key"""),
                {"org": organization_id, "key": payload.request_key},
            )
            .mappings()
            .all()
        )
        if prior:
            if (
                len(prior) != 1
                or prior[0]["entry_id"] != entry_id
                or prior[0]["payload_hash"] != digest
            ):
                raise HTTPException(409, "Esta confirmação já foi utilizada com outros dados.")
            return {"entry": record, "repeated": True}
        if record["version"] != payload.expected_version:
            raise HTTPException(
                409, "O título mudou. Reabra o diário antes de registrar o contato."
            )
        if record["state"] not in ("open", "partial"):
            raise HTTPException(
                409, "Títulos baixados ou cancelados permitem somente consultar o diário."
            )
        append_follow_up(
            connection,
            organization_id,
            entry_id,
            payload.expected_on,
            payload.summary.strip(),
            payload.request_key,
            digest,
        )
        return {"entry": entry(connection, organization_id, entry_id), "repeated": False}
