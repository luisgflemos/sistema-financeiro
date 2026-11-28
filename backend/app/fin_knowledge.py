"""Memória declarativa, validada e auditada; produz somente sugestões."""

import calendar
import hashlib
import json
import unicodedata
from datetime import date, timedelta
from decimal import Decimal
from typing import Literal
from uuid import UUID, uuid5

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field, model_validator
from sqlalchemy import text

from app.catalog import lock_organization
from app.planning import audit
from app.statements import actor
from app.transactions import IDENT_FIELDS, Identification, validate_identification

router = APIRouter(prefix="/organizations/{organization_id}/assistant/knowledge", tags=["Fin"])


class Criteria(BaseModel):
    model_config = ConfigDict(extra="forbid")
    direction: Literal["CREDIT", "DEBIT"]
    account_id: UUID | None = None
    category_id: UUID | None = None
    subcategory_id: UUID | None = None
    party_id: UUID | None = None
    excluded_party_ids: list[UUID] = Field(default_factory=list, max_length=20)
    description_any: list[str] = Field(default_factory=list, max_length=20)
    description_none: list[str] = Field(default_factory=list, max_length=20)
    amount_exact: Decimal | None = Field(default=None, gt=0, max_digits=18, decimal_places=2)
    amount_min: Decimal | None = Field(default=None, ge=0, max_digits=18, decimal_places=2)
    amount_max: Decimal | None = Field(default=None, gt=0, max_digits=18, decimal_places=2)
    integer_only: bool = False
    amount_endings: list[int] = Field(default_factory=list, max_length=10)
    day: int | None = Field(default=None, ge=1, le=31)
    day_tolerance: int = Field(default=0, ge=0, le=7)
    shift_weekends: bool = False

    @model_validator(mode="after")
    def coherent(self):
        if (
            self.amount_min is not None
            and self.amount_max is not None
            and self.amount_min > self.amount_max
        ):
            raise ValueError("O valor mínimo não pode superar o máximo.")
        if any(v < 0 or v > 9 for v in self.amount_endings):
            raise ValueError("Terminações devem ser dígitos de 0 a 9.")
        if any(not v.strip() or len(v) > 150 for v in self.description_any + self.description_none):
            raise ValueError("Informe termos de descrição com até 150 caracteres.")
        if (self.shift_weekends or self.day_tolerance) and self.day is None:
            raise ValueError("Informe o dia de referência.")
        return self


class Teaching(BaseModel):
    model_config = ConfigDict(extra="forbid")
    title: str = Field(min_length=3, max_length=160)
    explanation: str = Field(min_length=5, max_length=2000)
    kind: Literal["RULE", "PATTERN"] = "PATTERN"
    criteria: Criteria
    suggestion: Identification
    replaces_id: UUID | None = None
    expected_version: int | None = Field(default=None, ge=1)

    @model_validator(mode="after")
    def safe_suggestion(self):
        if (
            self.suggestion.movement_kind != "NORMAL"
            or self.suggestion.notes
            or self.suggestion.expected_version
            or self.suggestion.suggestion_id
        ):
            raise ValueError(
                "Ensinamentos sugerem vínculos de receitas/despesas normais, sem alterar o extrato."
            )
        if not any(getattr(self.suggestion, f) for f in (*IDENT_FIELDS[:4], "customer_group_id")):
            raise ValueError("Informe ao menos um vínculo para sugerir.")
        if bool(self.replaces_id) != bool(self.expected_version):
            raise ValueError("A revisão precisa informar o ensinamento e sua versão.")
        return self


class Teachings(BaseModel):
    model_config = ConfigDict(extra="forbid")
    teachings: list[Teaching] = Field(min_length=1, max_length=10)

    @model_validator(mode="after")
    def unique_revisions(self):
        replaced = [t.replaces_id for t in self.teachings if t.replaces_id]
        if len(replaced) != len(set(replaced)):
            raise ValueError("Revise cada ensinamento uma única vez por proposta.")
        titles = [normalized(t.title.strip()) for t in self.teachings]
        if len(titles) != len(set(titles)):
            raise ValueError("Dê um título diferente para cada ensinamento.")
        return self


class SaveTeaching(Teachings):
    model_config = ConfigDict(extra="forbid")
    request_key: UUID
    expected_revision: str = Field(min_length=64, max_length=64)


class StateChange(BaseModel):
    model_config = ConfigDict(extra="forbid")
    enabled: bool
    expected_version: int = Field(ge=1)


def normalized(value):
    return "".join(
        c for c in unicodedata.normalize("NFD", str(value or "")) if not unicodedata.combining(c)
    ).casefold()


def load_knowledge(connection, org, active_only=True):
    return [
        dict(r)
        for r in connection.execute(
            text(
                "SELECT id,payload,enabled,version,created_at,updated_at FROM fin_knowledge WHERE organization_id=:org"
                + (" AND enabled" if active_only else "")
                + " ORDER BY created_at,id"
            ),
            {"org": org},
        ).mappings()
    ]


def revision(rules):
    return hashlib.sha256(
        json.dumps(
            [(str(r["id"]), r["version"], r["enabled"]) for r in rules], sort_keys=True
        ).encode()
    ).hexdigest()


def validate_teaching(connection, org, teaching, check_revision=True):
    if not teaching.title.strip() or not teaching.explanation.strip():
        raise HTTPException(422, "Informe o título e a explicação do ensinamento.")
    validate_identification(
        connection,
        org,
        teaching.suggestion,
        require_complete=False,
        direction=teaching.criteria.direction,
    )
    criteria = teaching.criteria
    for value, table in (
        (criteria.category_id, "categories"),
        (criteria.party_id, "parties"),
        (criteria.account_id, "bank_accounts"),
    ):
        if value and not connection.scalar(
            text(f"SELECT 1 FROM {table} WHERE id=:id AND organization_id=:org AND active"),
            {"id": value, "org": org},
        ):
            raise HTTPException(422, "Use somente cadastros ativos desta organização.")
    if criteria.subcategory_id:
        sub = connection.execute(
            text(
                "SELECT s.category_id FROM subcategories s JOIN categories c ON c.id=s.category_id WHERE s.id=:id AND c.organization_id=:org AND s.active AND c.active"
            ),
            {"id": criteria.subcategory_id, "org": org},
        ).scalar()
        if not sub or (criteria.category_id and sub != criteria.category_id):
            raise HTTPException(422, "Confira a classificação e subclassificação do critério.")
    for party in criteria.excluded_party_ids:
        if not connection.scalar(
            text("SELECT 1 FROM parties WHERE id=:id AND organization_id=:org"),
            {"id": party, "org": org},
        ):
            raise HTTPException(422, "A exclusão de pagador deve usar cadastro desta organização.")
    if check_revision and teaching.replaces_id:
        old = connection.execute(
            text("SELECT version FROM fin_knowledge WHERE id=:id AND organization_id=:org"),
            {"id": teaching.replaces_id, "org": org},
        ).scalar()
        if old != teaching.expected_version:
            raise HTTPException(409, "O ensinamento mudou. Reabra a revisão.")
    if check_revision and any(
        normalized(r["payload"]["title"]) == normalized(teaching.title)
        and str(r["id"]) != str(teaching.replaces_id or "")
        for r in load_knowledge(connection, org)
    ):
        raise HTTPException(
            409,
            "Já existe um ensinamento ativo com este título. Solicite uma revisão dele ou use outro título.",
        )


def matches(criteria, row, candidate):
    if (
        row["direction"] != criteria.direction
        or candidate.get("movement_kind", "NORMAL") != "NORMAL"
    ):
        return False
    for field in ("account_id", "category_id", "subcategory_id", "party_id"):
        expected = getattr(criteria, field)
        actual = row.get(field) if field == "account_id" else candidate.get(field)
        if expected and str(expected) != str(actual or ""):
            return False
    description = normalized(row.get("raw_description"))
    if str(candidate.get("party_id") or "") in {str(p) for p in criteria.excluded_party_ids}:
        return False
    if criteria.description_any and not any(
        normalized(v) in description for v in criteria.description_any
    ):
        return False
    if any(normalized(v) in description for v in criteria.description_none):
        return False
    amount = Decimal(str(row["amount"])).copy_abs()
    if criteria.integer_only and amount != amount.to_integral_value():
        return False
    if criteria.amount_endings and int(amount) % 10 not in criteria.amount_endings:
        return False
    if criteria.amount_exact is not None and amount != criteria.amount_exact:
        return False
    if criteria.amount_min is not None and amount < criteria.amount_min:
        return False
    if criteria.amount_max is not None and amount > criteria.amount_max:
        return False
    if criteria.day:
        posted = (
            row["posted_on"]
            if isinstance(row["posted_on"], date)
            else date.fromisoformat(str(row["posted_on"]))
        )
        targets = []
        for offset in (-1, 0, 1):
            year, month0 = divmod(posted.year * 12 + posted.month - 1 + offset, 12)
            reference = date(
                year, month0 + 1, min(criteria.day, calendar.monthrange(year, month0 + 1)[1])
            )
            targets.append(reference)
            if criteria.shift_weekends and reference.weekday() >= 5:
                targets.extend(
                    [
                        reference - timedelta(days=reference.weekday() - 4),
                        reference + timedelta(days=7 - reference.weekday()),
                    ]
                )
        if not any(abs((posted - target).days) <= criteria.day_tolerance for target in targets):
            return False
    return True


def apply_knowledge(rules, row, candidate):
    result = dict(candidate)
    choices = {}
    for saved in rules:
        teaching = Teaching.model_validate(saved["payload"])
        if not saved["enabled"] or not matches(teaching.criteria, row, candidate):
            continue
        for field in (*IDENT_FIELDS[:4], "customer_group_id"):
            value = getattr(teaching.suggestion, field)
            if value:
                choices.setdefault(field, []).append(
                    (2 if teaching.kind == "RULE" else 1, str(value), teaching, str(saved["id"]))
                )
    sources, confidence, conflicts = [], {}, []
    for field, options in choices.items():
        rank = max(v[0] for v in options)
        winners = [v for v in options if v[0] == rank]
        values = {v[1] for v in winners}
        if len(values) > 1:
            result[field] = None
            confidence[field] = "LOW"
            conflicts.append(field)
        else:
            result[field] = next(iter(values))
            positive_criteria = all(
                bool(
                    v[2].criteria.description_any
                    or v[2].criteria.amount_endings
                    or v[2].criteria.amount_exact is not None
                    or v[2].criteria.amount_min is not None
                    or v[2].criteria.amount_max is not None
                    or v[2].criteria.party_id
                    or v[2].criteria.account_id
                )
                for v in winners
            )
            confidence[field] = (
                "HIGH"
                if rank == 2
                and positive_criteria
                and all(
                    not v[2].criteria.day_tolerance and not v[2].criteria.shift_weekends
                    for v in winners
                )
                else "MEDIUM"
            )
        sources.extend({"id": v[3], "title": v[2].title, "kind": v[2].kind} for v in winners)
    if (
        "category_id" in choices
        and str(candidate.get("category_id") or "") != str(result.get("category_id") or "")
        and "subcategory_id" not in choices
    ):
        result["subcategory_id"] = None
    if choices and not result.get("category_id"):
        result["subcategory_id"] = None
    if choices and result.get("party_id"):
        result["customer_group_id"] = None
    if sources:
        sources = list({s["id"]: s for s in sources}.values())
        reason = "Ensinamento do operador: " + "; ".join(s["title"] for s in sources) + ". "
        if conflicts:
            reason += "Há ensinamentos conflitantes: os campos em conflito ficaram sem sugestão. "
        if any(v == "MEDIUM" for v in confidence.values()):
            reason += "Padrão contextual; revisar em amarelo. "
        result["knowledge_sources"] = sources
        result["knowledge_confidence"] = confidence
        result["knowledge_reason"] = reason
    return result


@router.get("")
def listing(organization_id: UUID, request: Request):
    from app.fin_actions import action_catalogs, readable_teaching

    with request.app.state.database.connect() as connection:
        lock_organization(connection, organization_id)
        catalogs = action_catalogs(connection, organization_id)
        return {
            "rows": [
                {**r, "summary": readable_teaching(Teaching.model_validate(r["payload"]), catalogs)}
                for r in load_knowledge(connection, organization_id, False)
            ]
        }


@router.post("/preview")
def preview(organization_id: UUID, payload: Teachings, request: Request):
    from app.fin_actions import action_catalogs, readable_teaching

    with request.app.state.database.connect() as connection:
        lock_organization(connection, organization_id)
        for teaching in payload.teachings:
            validate_teaching(connection, organization_id, teaching)
        rules = load_knowledge(connection, organization_id, False)
        catalogs = action_catalogs(connection, organization_id)
        return {
            "teachings": [v.model_dump(mode="json") for v in payload.teachings],
            "summaries": [readable_teaching(v, catalogs) for v in payload.teachings],
            "expected_revision": revision(rules),
            "note": "Este ensinamento afeta somente sugestões futuras ou reavaliadas. Nenhum movimento será confirmado ou alterado.",
        }


@router.post("/confirm")
def confirm(organization_id: UUID, payload: SaveTeaching, request: Request):
    digest = hashlib.sha256(
        json.dumps([v.model_dump(mode="json") for v in payload.teachings], sort_keys=True).encode()
    ).hexdigest()
    with request.app.state.database.begin() as connection:
        lock_organization(connection, organization_id)
        prior = (
            connection.execute(
                text(
                    "SELECT id,payload_hash FROM fin_knowledge WHERE organization_id=:org AND request_key=:key"
                ),
                {"org": organization_id, "key": payload.request_key},
            )
            .mappings()
            .first()
        )
        if prior:
            if prior["payload_hash"] != digest:
                raise HTTPException(409, "Esta solicitação já foi utilizada com outro ensinamento.")
            return {"id": prior["id"], "repeated": True}
        for teaching in payload.teachings:
            validate_teaching(connection, organization_id, teaching)
        if (
            revision(load_knowledge(connection, organization_id, False))
            != payload.expected_revision
        ):
            raise HTTPException(
                409, "Os ensinamentos mudaram. Confira novamente antes de confirmar."
            )
        ids = []
        for index, teaching in enumerate(payload.teachings):
            if teaching.replaces_id:
                old = dict(
                    connection.execute(
                        text("SELECT * FROM fin_knowledge WHERE id=:id AND organization_id=:org"),
                        {"id": teaching.replaces_id, "org": organization_id},
                    )
                    .mappings()
                    .one()
                )
                identifier = connection.scalar(
                    text(
                        "UPDATE fin_knowledge SET enabled=false,version=version+1,updated_at=clock_timestamp() WHERE id=:id RETURNING id"
                    ),
                    {"id": teaching.replaces_id},
                )
                audit(
                    connection,
                    organization_id,
                    "fin_knowledge",
                    identifier,
                    "supersede",
                    old=old,
                    new={"enabled": False},
                )
            identifier = connection.scalar(
                text(
                    "INSERT INTO fin_knowledge(organization_id,payload,request_key,payload_hash,actor_id) VALUES(:org,CAST(:payload AS jsonb),:key,:hash,:actor) RETURNING id"
                ),
                {
                    "org": organization_id,
                    "payload": teaching.model_dump_json(),
                    "key": payload.request_key
                    if index == 0
                    else uuid5(payload.request_key, str(index)),
                    "hash": digest,
                    "actor": actor(connection),
                },
            )
            ids.append(identifier)
            audit(
                connection,
                organization_id,
                "fin_knowledge",
                identifier,
                "create",
                new=teaching.model_dump(mode="json"),
            )
        return {"ids": ids, "repeated": False}


@router.post("/{knowledge_id}/state-preview")
def state_preview(
    organization_id: UUID, knowledge_id: UUID, payload: StateChange, request: Request
):
    from app.fin_actions import action_catalogs, readable_teaching

    with request.app.state.database.connect() as connection:
        lock_organization(connection, organization_id)
        old = next(
            (
                r
                for r in load_knowledge(connection, organization_id, False)
                if str(r["id"]) == str(knowledge_id)
            ),
            None,
        )
        if not old:
            raise HTTPException(404, "Ensinamento não encontrado.")
        if old["version"] != payload.expected_version:
            raise HTTPException(409, "O ensinamento mudou. Confira novamente.")
        return {
            "summaries": [
                readable_teaching(
                    Teaching.model_validate(old["payload"]),
                    action_catalogs(connection, organization_id),
                )
            ],
            "expected_revision": "0" * 64,
            "note": "Confirmar "
            + ("reativação" if payload.enabled else "desativação")
            + ". O histórico confirmado não será alterado.",
        }


@router.post("/{knowledge_id}/state")
def set_state(organization_id: UUID, knowledge_id: UUID, payload: StateChange, request: Request):
    with request.app.state.database.begin() as connection:
        lock_organization(connection, organization_id)
        old = (
            connection.execute(
                text("SELECT * FROM fin_knowledge WHERE id=:id AND organization_id=:org"),
                {"id": knowledge_id, "org": organization_id},
            )
            .mappings()
            .first()
        )
        if not old:
            raise HTTPException(404, "Ensinamento não encontrado.")
        if old["version"] != payload.expected_version:
            if old["version"] == payload.expected_version + 1 and old["enabled"] == payload.enabled:
                return {"enabled": payload.enabled, "repeated": True}
            raise HTTPException(409, "O ensinamento mudou. Atualize a lista.")
        if payload.enabled:
            validate_teaching(
                connection,
                organization_id,
                Teaching.model_validate(
                    {**old["payload"], "replaces_id": None, "expected_version": None}
                ),
            )
        connection.execute(
            text(
                "UPDATE fin_knowledge SET enabled=:enabled,version=version+1,updated_at=clock_timestamp() WHERE id=:id"
            ),
            {"enabled": payload.enabled, "id": knowledge_id},
        )
        audit(
            connection,
            organization_id,
            "fin_knowledge",
            knowledge_id,
            "enable" if payload.enabled else "disable",
            old=dict(old),
            new=payload.model_dump(),
        )
        return {"enabled": payload.enabled}
