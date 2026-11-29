"""Explicit selection and atomic due-date changes, preserving settlements."""

import hashlib
import json
from datetime import date
from decimal import Decimal
from uuid import UUID

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import text

from app.catalog import lock_organization
from app.planning import SUMMARY, audit, present
from app.statements import actor

router = APIRouter(
    prefix="/organizations/{organization_id}/planned-entry-dates", tags=["Lançamentos"]
)


class Selected(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: UUID
    version: int = Field(ge=1)


class Preview(BaseModel):
    model_config = ConfigDict(extra="forbid")
    rows: list[Selected] = Field(min_length=1, max_length=100000)
    due_on: date


class Confirm(Preview):
    request_key: UUID
    revision: str = Field(min_length=64, max_length=64)


def selection(connection, org, payload):
    expected = {r.id: r.version for r in payload.rows}
    if len(expected) != len(payload.rows):
        raise HTTPException(422, "Selecione cada lançamento uma única vez.")
    rows = [
        present(r)
        for r in connection.execute(
            text(
                SUMMARY
                + " WHERE e.organization_id=:org AND e.deleted_at IS NULL AND e.id=ANY(CAST(:ids AS uuid[])) ORDER BY e.id"
            ),
            {"org": org, "ids": list(expected)},
        ).mappings()
    ]
    if len(rows) != len(expected) or any(r["version"] != expected[r["id"]] for r in rows):
        raise HTTPException(409, "A seleção mudou. Atualize e selecione os lançamentos novamente.")
    dates = {
        r["entry_id"]: dict(r)
        for r in connection.execute(
            text(
                "SELECT DISTINCT ON(entry_id) id,entry_id,expected_on FROM cash_entry_dates WHERE organization_id=:org AND entry_id=ANY(CAST(:ids AS uuid[])) ORDER BY entry_id,created_at DESC,id DESC"
            ),
            {"org": org, "ids": list(expected)},
        ).mappings()
    }
    revision = hashlib.sha256(
        json.dumps(
            {
                "day": payload.due_on,
                "rows": rows,
                "cash_dates": sorted(dates.values(), key=lambda r: str(r["entry_id"])),
            },
            sort_keys=True,
            default=str,
        ).encode()
    ).hexdigest()
    editable = [r for r in rows if r["state"] in ("open", "partial")]
    return rows, editable, dates, revision


@router.post("/preview")
def preview(organization_id: UUID, payload: Preview, request: Request):
    with request.app.state.database.begin() as connection:
        lock_organization(connection, organization_id)
        rows, editable, _, revision = selection(connection, organization_id, payload)
        return {
            "count": len(rows),
            "editable": len(editable),
            "unchanged": len(rows) - len(editable),
            "revision": revision,
            "due_on": payload.due_on,
            "outstanding": f"{sum((Decimal(r['outstanding']) * (-1 if r['direction'] == 'DEBIT' else 1) for r in editable), Decimal(0)):.2f}",
            "first_due_on": min((r["due_on"] for r in editable), default=None),
            "last_due_on": max((r["due_on"] for r in editable), default=None),
        }


@router.post("")
def confirm(organization_id: UUID, payload: Confirm, request: Request):
    digest = hashlib.sha256(payload.model_dump_json().encode()).hexdigest()
    with request.app.state.database.begin() as connection:
        lock_organization(connection, organization_id)
        prior = connection.scalar(
            text(
                "SELECT new_json FROM audit_events WHERE organization_id=:org AND entity_id=:key AND action='bulk_due_date'"
            ),
            {"org": organization_id, "key": payload.request_key},
        )
        if prior:
            if prior["payload_hash"] != digest:
                raise HTTPException(409, "Esta confirmação já foi utilizada com outros dados.")
            return {"updated": prior["updated"], "repeated": True}
        rows, editable, dates, revision = selection(connection, organization_id, payload)
        if revision != payload.revision:
            raise HTTPException(409, "Os saldos ou as datas mudaram. Confira a seleção novamente.")
        if not editable:
            raise HTTPException(422, "Selecione lançamentos com saldo em aberto.")
        for row in editable:
            connection.execute(
                text("UPDATE planned_entries SET due_on=:day,version=version+1 WHERE id=:id"),
                {"id": row["id"], "day": payload.due_on},
            )
            # An existing cash schedule must not silently override the new date.
            if row["id"] in dates:
                connection.execute(
                    text(
                        "INSERT INTO cash_entry_dates(organization_id,entry_id,expected_on,reason,request_key,payload_hash,actor_id) VALUES(:org,:entry,:day,'Vencimento alterado em lote pelo operador',:key,:hash,:actor)"
                    ),
                    {
                        "org": organization_id,
                        "entry": row["id"],
                        "day": payload.due_on,
                        "key": payload.request_key,
                        "hash": digest,
                        "actor": actor(connection),
                    },
                )
            audit(
                connection,
                organization_id,
                "planned_entries",
                row["id"],
                "reschedule_due_date",
                old={"due_on": row["due_on"], "version": row["version"]},
                new={
                    "due_on": payload.due_on,
                    "version": row["version"] + 1,
                    "batch": payload.request_key,
                },
            )
        audit(
            connection,
            organization_id,
            "planned_entry_dates",
            payload.request_key,
            "bulk_due_date",
            new={
                "updated": len(editable),
                "unchanged": len(rows) - len(editable),
                "payload_hash": digest,
                "due_on": payload.due_on,
                "ids": [r["id"] for r in editable],
            },
        )
        return {"updated": len(editable), "repeated": False}
