"""Operator-defined cost allocation with frozen, reversible applications."""

import hashlib
import json
from datetime import date, datetime, timedelta
from decimal import ROUND_FLOOR, Decimal
from typing import Literal
from uuid import UUID, uuid4
from zoneinfo import ZoneInfo

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field, model_validator
from sqlalchemy import text

from app.cash_forecast import add_month
from app.catalog import lock_organization
from app.planning import audit
from app.statements import actor

router = APIRouter(prefix="/organizations/{organization_id}/allocation-rules", tags=["Gerencial"])
ZERO = Decimal("0.00")


class Target(BaseModel):
    model_config = ConfigDict(extra="forbid")
    center_id: UUID
    percentage: Decimal = Field(default=Decimal("0"), ge=0, le=100, decimal_places=4)


class Scope(BaseModel):
    model_config = ConfigDict(extra="forbid")
    category_id: UUID
    subcategory_id: UUID | None = None


class Rule(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: UUID | None = None
    expected_version: int = Field(default=0, ge=0)
    name: str = Field(min_length=1, max_length=100)
    source_center_id: UUID
    category_id: UUID | None = None
    subcategory_id: UUID | None = None
    scopes: list[Scope] = Field(default_factory=list, max_length=500)
    method: Literal["EQUAL", "CUSTOM", "BASIS"]
    targets: list[Target] = Field(min_length=1, max_length=100)
    explanation: str = Field(default="", max_length=2000)
    window: Literal[1, 3, 6, 9, 12] = 3
    basis_kind: Literal["REVENUE", "EXPENSE", "SELECTED"] = "REVENUE"
    basis_categories: list[UUID] = Field(default_factory=list, max_length=100)
    basis_subcategories: list[UUID] = Field(default_factory=list, max_length=100)
    active: bool = True

    @model_validator(mode="after")
    def coherent(self):
        if not self.scopes:
            if not self.category_id:
                raise ValueError("Selecione pelo menos uma classificação.")
            self.scopes = [Scope(category_id=self.category_id, subcategory_id=self.subcategory_id)]
        pairs = {(s.category_id, s.subcategory_id) for s in self.scopes}
        if len(pairs) != len(self.scopes) or any(
            s.subcategory_id is not None and (s.category_id, None) in pairs for s in self.scopes
        ):
            raise ValueError(
                "Selecione cada escopo uma única vez, sem repetir a classificação inteira e suas subclasses."
            )
        self.category_id = self.scopes[0].category_id
        self.subcategory_id = self.scopes[0].subcategory_id
        if not self.name.strip():
            raise ValueError("Informe o nome do critério.")
        if len({t.center_id for t in self.targets}) != len(self.targets):
            raise ValueError("Escolha cada destino uma única vez.")
        if self.method == "CUSTOM":
            if sum(t.percentage for t in self.targets) != 100:
                raise ValueError("Os percentuais devem fechar 100%.")
            if not self.explanation.strip():
                raise ValueError("Explique o critério dos percentuais.")
        if (
            self.method == "BASIS"
            and self.basis_kind == "SELECTED"
            and not (self.basis_categories or self.basis_subcategories)
        ):
            raise ValueError("Selecione a classificação ou subclassificação da base.")
        return self


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, default=str).encode()).hexdigest()


def distribute(amount, weights):
    """Largest remainder in cents, with deterministic target tie breaking."""
    amount = Decimal(amount)
    if amount <= 0 or amount != amount.quantize(Decimal(".01")):
        raise ValueError("Valor de rateio inválido.")
    if not weights or any(w < 0 or not w.is_finite() for w in weights.values()):
        raise ValueError("Base de distribuição inválida.")
    total = sum(weights.values())
    if total <= 0:
        raise ValueError("A base do período está zerada. Revise o critério.")
    cents = int(amount * 100)
    exact = {k: Decimal(cents) * w / total for k, w in weights.items()}
    allocated = {k: int(v.to_integral_value(rounding=ROUND_FLOOR)) for k, v in exact.items()}
    remainder = cents - sum(allocated.values())
    for key in sorted(weights, key=lambda k: (-(exact[k] - allocated[k]), k))[:remainder]:
        allocated[key] += 1
    return [
        {
            "center_id": key,
            "amount": f"{Decimal(allocated[key]) / 100:.2f}",
            "percentage": str(weights[key] * 100 / total),
        }
        for key in sorted(weights)
    ]


def window_bounds(day, months):
    end = day.replace(day=1)
    return add_month(end, -months), end - timedelta(days=1)


def catalogs(connection, org):
    if not connection.scalar(text("SELECT 1 FROM organizations WHERE id=:org"), {"org": org}):
        raise HTTPException(404, "Organização não encontrada.")
    result = {}
    for name, query in (
        (
            "categories",
            "SELECT id,name,active,kind FROM categories WHERE organization_id=:org ORDER BY name",
        ),
        (
            "subcategories",
            "SELECT s.id,s.name,s.active,s.category_id FROM subcategories s JOIN categories c ON c.id=s.category_id WHERE c.organization_id=:org ORDER BY s.name",
        ),
        (
            "cost_centers",
            "SELECT id,name,active FROM cost_centers WHERE organization_id=:org ORDER BY name",
        ),
    ):
        result[name] = [dict(r) for r in connection.execute(text(query), {"org": org}).mappings()]
    result["source_relations"] = [
        dict(r)
        for r in connection.execute(
            text("""SELECT DISTINCT i.cost_center_id AS source_center_id,i.category_id,i.subcategory_id
        FROM base_managerial_identifications i JOIN active_bank_transactions t ON t.id=i.transaction_id
        JOIN bank_accounts a ON a.id=t.account_id
        WHERE i.organization_id=:org AND a.organization_id=:org AND a.currency='BRL'
        AND i.movement_kind='NORMAL' AND i.category_id IS NOT NULL AND i.subcategory_id IS NOT NULL
        AND t.posted_on <= (now() AT TIME ZONE 'America/Sao_Paulo')::date"""),
            {"org": org},
        ).mappings()
    ]
    return result


def scope_values(rule):
    config = rule["config"]
    return config.get("scopes") or [
        {"category_id": config["category_id"], "subcategory_id": config.get("subcategory_id")}
    ]


def validate_rule(connection, org, rule):
    names = catalogs(connection, org)
    for identifiers, table in (
        ([rule.source_center_id, *[t.center_id for t in rule.targets]], "cost_centers"),
        ([*[s.category_id for s in rule.scopes], *rule.basis_categories], "categories"),
        (
            [
                *[s.subcategory_id for s in rule.scopes if s.subcategory_id],
                *rule.basis_subcategories,
            ],
            "subcategories",
        ),
    ):
        valid = {str(r["id"]) for r in names[table] if r["active"] or not rule.active}
        if any(str(v) not in valid for v in identifiers):
            raise HTTPException(422, "Selecione cadastros ativos desta organização.")
    for scope in rule.scopes:
        if scope.subcategory_id and not any(
            str(r["id"]) == str(scope.subcategory_id)
            and str(r["category_id"]) == str(scope.category_id)
            for r in names["subcategories"]
        ):
            raise HTTPException(422, "A subclassificação não pertence à classificação.")
        if rule.active and not any(
            str(r["source_center_id"]) == str(rule.source_center_id)
            and str(r["category_id"]) == str(scope.category_id)
            and (
                scope.subcategory_id is None
                or str(r["subcategory_id"]) == str(scope.subcategory_id)
            )
            for r in names["source_relations"]
        ):
            raise HTTPException(
                422,
                "Selecione somente classificações e subclassificações com movimentos identificados no centro de origem.",
            )


def active_rules(connection, org):
    return [
        dict(r)
        for r in connection.execute(
            text("""SELECT q.*,v.id AS version_id FROM allocation_rules q
        JOIN allocation_rule_versions v ON v.rule_id=q.id AND v.version=q.version
        WHERE q.organization_id=:org AND q.active ORDER BY (q.subcategory_id IS NULL),q.id"""),
            {"org": org},
        ).mappings()
    ]


def winner(rules, source):
    matches = []
    for rule in rules:
        if rule["source_center_id"] != source["cost_center_id"]:
            continue
        for scope in scope_values(rule):
            if str(scope["category_id"]) == str(source["category_id"]) and (
                scope.get("subcategory_id") is None
                or str(scope["subcategory_id"]) == str(source["subcategory_id"])
            ):
                matches.append((scope.get("subcategory_id") is None, str(rule["id"]), rule))
    return min(matches, key=lambda item: item[:2])[2] if matches else None


SOURCE = """ SELECT i.*,t.posted_on,t.raw_description,t.direction,coalesce(i.allocated_amount,t.amount) AS source_amount,
    a.id AS previous_id,a.sequence AS previous_sequence,rv.application_id AS reversed_id
    FROM base_managerial_identifications i JOIN active_bank_transactions t ON t.id=i.transaction_id
    JOIN bank_accounts b ON b.id=t.account_id
    LEFT JOIN LATERAL (SELECT x.id,x.sequence FROM allocation_applications x WHERE x.identification_id=i.id
        AND x.source_allocation_id IS NOT DISTINCT FROM i.allocation_id ORDER BY x.sequence DESC LIMIT 1) a ON true
    LEFT JOIN allocation_reversals rv ON rv.application_id=a.id
    WHERE i.organization_id=:org AND i.movement_kind='NORMAL' AND i.category_id IS NOT NULL
        AND i.subcategory_id IS NOT NULL AND b.currency='BRL' """


def weights_for(connection, org, rule, day, current_month=False):
    config = rule["config"]
    targets = [str(t["center_id"]) for t in config["targets"]]
    if config["method"] == "EQUAL":
        return {t: Decimal(1) for t in targets}, None
    if config["method"] == "CUSTOM":
        return {str(t["center_id"]): Decimal(t["percentage"]) for t in config["targets"]}, None
    start, end = window_bounds(day, config["window"])
    if current_month:
        start = day.replace(day=1)
        end = min(
            add_month(start, 1) - timedelta(days=1),
            datetime.now(ZoneInfo("America/Sao_Paulo")).date(),
        )
    kind = config["basis_kind"]
    values = connection.execute(
        text("""SELECT i.cost_center_id,sum(coalesce(i.allocated_amount,t.amount)) AS amount
        FROM base_managerial_identifications i JOIN active_bank_transactions t ON t.id=i.transaction_id
        JOIN bank_accounts b ON b.id=t.account_id JOIN categories c ON c.id=i.category_id
        WHERE i.organization_id=:org AND b.currency='BRL' AND i.movement_kind='NORMAL'
        AND i.subcategory_id IS NOT NULL AND t.posted_on BETWEEN :start AND :end
        AND i.cost_center_id=ANY(CAST(:centers AS uuid[]))
        AND ((:kind='REVENUE' AND c.kind='REVENUE' AND t.direction='CREDIT')
          OR (:kind='EXPENSE' AND c.kind='EXPENSE' AND t.direction='DEBIT')
          OR (:kind='SELECTED' AND (i.category_id=ANY(CAST(:categories AS uuid[])) OR i.subcategory_id=ANY(CAST(:subs AS uuid[])))))
        GROUP BY i.cost_center_id"""),
        {
            "org": org,
            "start": start,
            "end": end,
            "kind": kind,
            "centers": targets,
            "categories": config["basis_categories"],
            "subs": config["basis_subcategories"],
        },
    ).mappings()
    weights = {t: ZERO for t in targets}
    for row in values:
        weights[str(row["cost_center_id"])] = row["amount"]
    return weights, {
        "start": str(start),
        "end": str(end),
        "kind": kind,
        "values": {k: str(v) for k, v in weights.items()},
    }


class Resolution(BaseModel):
    model_config = ConfigDict(extra="forbid")
    key: str = Field(min_length=1, max_length=100)
    method: Literal["CURRENT_MONTH", "CUSTOM", "SKIP"]
    targets: list[Target] = Field(default_factory=list, max_length=100)
    explanation: str = Field(default="", max_length=2000)

    @model_validator(mode="after")
    def coherent(self):
        if self.method == "CUSTOM":
            if not self.explanation.strip():
                raise ValueError("Explique os percentuais desta exceção.")
            if (
                not self.targets
                or len({t.center_id for t in self.targets}) != len(self.targets)
                or sum(t.percentage for t in self.targets) != 100
            ):
                raise ValueError(
                    "Os percentuais desta exceção devem fechar 100%, sem destinos repetidos."
                )
        elif self.targets:
            raise ValueError("Informe percentuais somente para uma exceção manual.")
        return self


class Period(BaseModel):
    model_config = ConfigDict(extra="forbid")
    start: date
    end: date
    rule_id: UUID | None = None
    replace_existing: bool = False
    resolutions: list[Resolution] = Field(default_factory=list, max_length=2000)

    @model_validator(mode="after")
    def unique_resolutions(self):
        if len({r.key for r in self.resolutions}) != len(self.resolutions):
            raise ValueError("Escolha uma solução por lançamento.")
        return self


class Apply(Period):
    token: str = Field(min_length=64, max_length=64)
    request_key: UUID


def make_plan(connection, org, payload):
    today = datetime.now(ZoneInfo("America/Sao_Paulo")).date()
    if payload.start > payload.end or payload.end > today:
        raise HTTPException(422, "Escolha um período realizado válido, até hoje.")
    rules = active_rules(connection, org)
    if payload.rule_id and not any(str(r["id"]) == str(payload.rule_id) for r in rules):
        raise HTTPException(422, "Escolha um critério ativo desta organização.")
    sources = (
        connection.execute(
            text(
                SOURCE
                + """ AND t.posted_on BETWEEN :start AND :end
        AND EXISTS(SELECT 1 FROM allocation_rules q WHERE q.organization_id=i.organization_id AND q.active
            AND q.source_center_id=i.cost_center_id
            AND EXISTS(SELECT 1 FROM jsonb_array_elements(coalesce(q.config->'scopes',jsonb_build_array(jsonb_build_object('category_id',q.category_id,'subcategory_id',q.subcategory_id)))) x
                WHERE x->>'category_id'=i.category_id::text AND (x->>'subcategory_id' IS NULL OR x->>'subcategory_id'=i.subcategory_id::text)))
        ORDER BY t.posted_on,i.id,i.allocation_id LIMIT 2001"""
            ),
            {"org": org, "start": payload.start, "end": payload.end},
        )
        .mappings()
        .all()
    )
    if len(sources) > 2000:
        raise HTTPException(422, "Simule até 2.000 parcelas por vez; reduza o período.")
    parts, blocked, skipped, cache = [], [], 0, {}
    considered = 0
    decisions = {r.key: r for r in payload.resolutions}
    used_decisions = set()
    for source in sources:
        rule = winner(rules, source)
        if not rule or (payload.rule_id and str(rule["id"]) != str(payload.rule_id)):
            continue
        considered += 1
        if considered > 2000:
            raise HTTPException(422, "Simule até 2.000 parcelas por vez; reduza o período.")
        if source["previous_id"] and not source["reversed_id"] and not payload.replace_existing:
            skipped += 1
            continue
        key = (str(rule["version_id"]), source["posted_on"].replace(day=1))
        if key not in cache:
            cache[key] = weights_for(connection, org, rule, source["posted_on"])
        weights, basis = cache[key]
        source_key = (
            str(source["id"])
            + ":"
            + (str(source["allocation_id"]) if source["allocation_id"] else "")
        )
        resolution = decisions.get(source_key)
        exception = None
        if sum(weights.values()) <= 0:
            current_key = ("current", *key)
            if current_key not in cache:
                cache[current_key] = weights_for(
                    connection, org, rule, source["posted_on"], current_month=True
                )
            current_weights, current_basis = cache[current_key]
            current_shares = (
                distribute(source["source_amount"], current_weights)
                if sum(current_weights.values()) > 0
                else []
            )
            issue = {
                "key": source_key,
                "date": str(source["posted_on"]),
                "description": source["raw_description"],
                "amount": str(source["source_amount"]),
                "direction": source["direction"],
                "rule_name": rule["config"]["name"],
                "reason": f"Sem base de cálculo de {basis['start']} a {basis['end']}.",
                "original_basis": basis,
                "current_month": {
                    "available": bool(current_shares),
                    "basis": current_basis,
                    "shares": current_shares,
                },
                "targets": [str(t["center_id"]) for t in rule["config"]["targets"]],
                "deferred": False,
            }
            if not resolution:
                blocked.append(issue)
                continue
            used_decisions.add(source_key)
            exception = {**resolution.model_dump(mode="json"), "original_basis": basis}
            if resolution.method == "SKIP":
                blocked.append({**issue, "deferred": True, "resolution": exception})
                continue
            if resolution.method == "CURRENT_MONTH":
                if not current_shares:
                    raise HTTPException(
                        422,
                        "O mês do lançamento também não tem base. Informe percentuais ou deixe o caso pendente.",
                    )
                weights, basis = current_weights, current_basis
            else:
                weights = {str(t.center_id): t.percentage for t in resolution.targets}
                if set(weights) != set(issue["targets"]):
                    raise HTTPException(
                        422, "Use exatamente os destinos do critério nesta exceção."
                    )
                basis = None
        elif resolution:
            raise HTTPException(
                409, "A base deste lançamento mudou. Simule novamente sem a exceção anterior."
            )
        shares = distribute(source["source_amount"], weights)
        parts.append(
            {
                "identification_id": str(source["id"]),
                "source_allocation_id": str(source["allocation_id"])
                if source["allocation_id"]
                else None,
                "transaction_id": str(source["transaction_id"]),
                "previous_id": str(source["previous_id"]) if source["previous_id"] else None,
                "reversed": bool(source["reversed_id"]),
                "rule_version_id": str(rule["version_id"]),
                "rule_id": str(rule["id"]),
                "rule": rule["config"],
                "date": str(source["posted_on"]),
                "description": source["raw_description"],
                "direction": source["direction"],
                "amount": str(source["source_amount"]),
                "basis": basis,
                "shares": shares,
                **({"resolution": exception} if exception else {}),
            }
        )
    if set(decisions) != used_decisions:
        raise HTTPException(
            422, "Uma solução não corresponde às pendências deste lote. Simule novamente."
        )
    return parts, blocked, skipped


def save_part(connection, org, part, batch=None):
    shares = [{**s, "id": str(uuid4())} for s in part["shares"] if Decimal(s["amount"]) > 0]
    identifier = connection.scalar(
        text("""INSERT INTO allocation_applications(organization_id,identification_id,source_allocation_id,rule_version_id,batch_id,amount,snapshot,shares,actor_id)
        VALUES(:org,:ident,:source,:version,:batch,:amount,CAST(:snapshot AS jsonb),CAST(:shares AS jsonb),:actor) RETURNING id"""),
        {
            "org": org,
            "ident": part["identification_id"],
            "source": part["source_allocation_id"],
            "version": part["rule_version_id"],
            "batch": batch,
            "amount": Decimal(part["amount"]),
            "snapshot": json.dumps(part),
            "shares": json.dumps(shares),
            "actor": actor(connection),
        },
    )
    return identifier


def apply_for_transaction(connection, org, transaction_id):
    """Run only after operator confirmation; missing bases leave original allocation intact."""
    rules = active_rules(connection, org)
    pending = []
    if not rules:
        return pending
    sources = (
        connection.execute(
            text(SOURCE + " AND i.transaction_id=:tx"), {"org": org, "tx": transaction_id}
        )
        .mappings()
        .all()
    )
    for source in sources:
        rule = winner(rules, source)
        if not rule or (source["previous_id"] and not source["reversed_id"]):
            continue
        weights, basis = weights_for(connection, org, rule, source["posted_on"])
        try:
            shares = distribute(source["source_amount"], weights)
        except ValueError as error:
            pending.append(str(error))
            continue
        part = {
            "identification_id": str(source["id"]),
            "source_allocation_id": str(source["allocation_id"])
            if source["allocation_id"]
            else None,
            "rule_version_id": str(rule["version_id"]),
            "rule": rule["config"],
            "date": str(source["posted_on"]),
            "direction": source["direction"],
            "amount": str(source["source_amount"]),
            "basis": basis,
            "shares": shares,
        }
        save_part(connection, org, part)
    return pending


@router.get("")
def listing(
    organization_id: UUID,
    request: Request,
    application_sort: Literal["created_at", "amount", "name", "reversed"] = "created_at",
    application_order: Literal["asc", "desc"] = "desc",
):
    with request.app.state.database.connect() as connection:
        names = catalogs(connection, organization_id)
        rules = [
            dict(r)
            for r in connection.execute(
                text(
                    "SELECT * FROM allocation_rules WHERE organization_id=:org ORDER BY lower(config->>'name'),id"
                ),
                {"org": organization_id},
            ).mappings()
        ]
        order = {
            "created_at": "a.created_at",
            "amount": "a.amount",
            "name": "lower(a.snapshot->'rule'->>'name')",
            "reversed": "reversed",
        }[application_sort]
        applications = [
            dict(r)
            for r in connection.execute(
                text(
                    """SELECT a.id,a.created_at,a.amount,a.snapshot,a.shares,
            EXISTS(SELECT 1 FROM allocation_reversals r WHERE r.application_id=a.id) AS reversed,
            (EXISTS(SELECT 1 FROM base_managerial_identifications b WHERE b.id=a.identification_id AND b.allocation_id IS NOT DISTINCT FROM a.source_allocation_id) AND a.id=(SELECT z.id FROM allocation_applications z WHERE z.identification_id=a.identification_id AND z.source_allocation_id IS NOT DISTINCT FROM a.source_allocation_id ORDER BY z.sequence DESC LIMIT 1)) AS latest
            FROM allocation_applications a WHERE a.organization_id=:org ORDER BY """
                    + order
                    + " "
                    + application_order
                    + ",a.sequence DESC LIMIT 100"
                ),
                {"org": organization_id},
            ).mappings()
        ]
        bounds = (
            connection.execute(
                text("""SELECT min(t.posted_on) AS first,max(t.posted_on) AS last
            FROM active_bank_transactions t JOIN bank_accounts a ON a.id=t.account_id WHERE a.organization_id=:org"""),
                {"org": organization_id},
            )
            .mappings()
            .one()
        )
        return {
            "catalogs": names,
            "rules": rules,
            "applications": applications,
            "bounds": dict(bounds),
        }


@router.get("/transactions/{transaction_id}")
def transaction_details(organization_id: UUID, transaction_id: UUID, request: Request):
    with request.app.state.database.connect() as connection:
        transaction = (
            connection.execute(
                text("""SELECT t.id,t.posted_on,t.raw_description,t.direction,t.amount,a.label AS account_name
            FROM active_bank_transactions t JOIN bank_accounts a ON a.id=t.account_id
            WHERE t.id=:tx AND a.organization_id=:org"""),
                {"tx": transaction_id, "org": organization_id},
            )
            .mappings()
            .first()
        )
        if not transaction:
            raise HTTPException(404, "Movimento não encontrado nesta organização.")
        names = catalogs(connection, organization_id)
        applications = [
            {**dict(r), "amount": str(r["amount"])}
            for r in connection.execute(
                text("""SELECT a.id,a.created_at,a.amount,a.snapshot,a.shares,
                (SELECT i.category_id FROM managerial_identifications i WHERE i.rateio_application_id=a.id LIMIT 1) AS category_id,
                (SELECT i.subcategory_id FROM managerial_identifications i WHERE i.rateio_application_id=a.id LIMIT 1) AS subcategory_id
            FROM allocation_applications a
            WHERE a.organization_id=:org AND a.id IN (
                SELECT DISTINCT i.rateio_application_id FROM managerial_identifications i
                WHERE i.organization_id=:org AND i.transaction_id=:tx AND i.rateio_application_id IS NOT NULL)
            ORDER BY a.sequence"""),
                {"tx": transaction_id, "org": organization_id},
            ).mappings()
        ]
        allocated = sum((Decimal(r["amount"]) for r in applications), ZERO)
        return {
            "transaction": {**dict(transaction), "amount": str(transaction["amount"])},
            "allocated_amount": str(allocated),
            "remaining_amount": str(transaction["amount"] - allocated),
            "applications": applications,
            "catalogs": {k: names[k] for k in ("categories", "subcategories", "cost_centers")},
        }


@router.post("")
def save(organization_id: UUID, payload: Rule, request: Request):
    with request.app.state.database.begin() as connection:
        lock_organization(connection, organization_id)
        validate_rule(connection, organization_id, payload)
        previous = (
            connection.execute(
                text("SELECT * FROM allocation_rules WHERE id=:id AND organization_id=:org"),
                {"id": payload.id, "org": organization_id},
            )
            .mappings()
            .first()
            if payload.id
            else None
        )
        if (
            (payload.id and not previous)
            or (previous and previous["version"] != payload.expected_version)
            or (not previous and payload.expected_version)
        ):
            raise HTTPException(409, "O critério foi alterado. Atualize antes de salvar.")
        config = payload.model_dump(mode="json", exclude={"id", "expected_version"})
        config["name"] = payload.name.strip()
        selected = {
            (str(s.category_id), str(s.subcategory_id) if s.subcategory_id else None)
            for s in payload.scopes
        }
        for existing in active_rules(connection, organization_id):
            if (
                existing["id"] == payload.id
                or existing["source_center_id"] != payload.source_center_id
            ):
                continue
            occupied = {
                (
                    str(s["category_id"]),
                    str(s["subcategory_id"]) if s.get("subcategory_id") else None,
                )
                for s in scope_values(existing)
            }
            if payload.active and any(
                category == other_category
                and (sub is None or other_sub is None or sub == other_sub)
                for category, sub in selected
                for other_category, other_sub in occupied
            ):
                raise HTTPException(
                    409,
                    f"Uma das despesas desta origem já está definida no critério {existing['config']['name']}. Edite o critério existente ou escolha despesas livres.",
                )
        version = (previous["version"] if previous else 0) + 1
        params = {
            "org": organization_id,
            "id": payload.id or uuid4(),
            "category": payload.category_id,
            "source": payload.source_center_id,
            "sub": payload.subcategory_id,
            "active": payload.active,
            "version": version,
            "config": json.dumps(config),
        }
        if previous:
            connection.execute(
                text(
                    "UPDATE allocation_rules SET category_id=:category,subcategory_id=:sub,source_center_id=:source,active=:active,version=:version,config=CAST(:config AS jsonb),updated_at=clock_timestamp() WHERE id=:id AND organization_id=:org"
                ),
                params,
            )
        else:
            connection.execute(
                text(
                    "INSERT INTO allocation_rules(id,organization_id,category_id,subcategory_id,source_center_id,active,version,config) VALUES(:id,:org,:category,:sub,:source,:active,:version,CAST(:config AS jsonb))"
                ),
                params,
            )
        connection.execute(
            text(
                "INSERT INTO allocation_rule_versions(rule_id,version,config,actor_id) VALUES(:id,:version,CAST(:config AS jsonb),:actor)"
            ),
            {**params, "actor": actor(connection)},
        )
        audit(
            connection,
            organization_id,
            "allocation_rules",
            params["id"],
            "update" if previous else "create",
            new=config,
        )
        return {"id": params["id"], "version": version}


@router.post("/preview")
def preview(organization_id: UUID, payload: Period, request: Request):
    with request.app.state.database.begin() as connection:
        lock_organization(connection, organization_id)
        parts, blocked, skipped = make_plan(connection, organization_id, payload)
        totals = {}
        for part in parts:
            for share in part["shares"]:
                totals[share["center_id"]] = totals.get(share["center_id"], ZERO) + Decimal(
                    share["amount"]
                ) * (-1 if part["direction"] == "DEBIT" else 1)
        return {
            "token": digest([parts, blocked, skipped]),
            "count": len(parts),
            "skipped": skipped,
            "blocked": blocked,
            "total": str(
                sum(Decimal(p["amount"]) * (-1 if p["direction"] == "DEBIT" else 1) for p in parts)
            ),
            "destinations": {k: str(v) for k, v in totals.items()},
            "examples": parts[:10],
            "resolved": [p for p in parts if p.get("resolution")],
            "ready": bool(parts) and all(b.get("deferred") for b in blocked),
        }


@router.post("/apply")
def apply(organization_id: UUID, payload: Apply, request: Request):
    command = payload.model_dump(mode="json")
    with request.app.state.database.begin() as connection:
        lock_organization(connection, organization_id)
        previous = (
            connection.execute(
                text(
                    "SELECT * FROM allocation_batches WHERE organization_id=:org AND request_key=:key"
                ),
                {"org": organization_id, "key": payload.request_key},
            )
            .mappings()
            .first()
        )
        if previous:
            if previous["payload_hash"] != digest(command):
                raise HTTPException(409, "Esta confirmação já foi usada em outra aplicação.")
            return {"count": previous["count"], "repeated": True}
        parts, blocked, skipped = make_plan(connection, organization_id, payload)
        if digest([parts, blocked, skipped]) != payload.token:
            raise HTTPException(
                409, "Dados ou critérios mudaram. Simule novamente antes de aplicar."
            )
        if any(not b.get("deferred") for b in blocked) or not parts:
            raise HTTPException(422, "Resolva as pendências da simulação antes de aplicar.")
        batch = connection.scalar(
            text(
                "INSERT INTO allocation_batches(organization_id,request_key,payload_hash,count,actor_id) VALUES(:org,:key,:hash,:count,:actor) RETURNING id"
            ),
            {
                "org": organization_id,
                "key": payload.request_key,
                "hash": digest(command),
                "count": len(parts),
                "actor": actor(connection),
            },
        )
        for part in parts:
            save_part(connection, organization_id, part, batch)
        audit(
            connection,
            organization_id,
            "allocation_batches",
            batch,
            "apply",
            new={
                "count": len(parts),
                "period": command,
                "deferred": [b for b in blocked if b.get("deferred")],
            },
        )
        return {"count": len(parts), "repeated": False}


class Reversal(BaseModel):
    model_config = ConfigDict(extra="forbid")
    reason: str = Field(min_length=1, max_length=2000)


@router.post("/applications/{application_id}/reverse")
def reverse(organization_id: UUID, application_id: UUID, payload: Reversal, request: Request):
    with request.app.state.database.begin() as connection:
        lock_organization(connection, organization_id)
        record = (
            connection.execute(
                text("""SELECT a.*,EXISTS(SELECT 1 FROM allocation_reversals r WHERE r.application_id=a.id) AS reversed
            FROM allocation_applications a WHERE a.id=:id AND a.organization_id=:org"""),
                {"org": organization_id, "id": application_id},
            )
            .mappings()
            .first()
        )
        if not record:
            raise HTTPException(404, "Aplicação não encontrada.")
        if record["reversed"]:
            return {"reversed": True}
        latest = connection.scalar(
            text(
                "SELECT id FROM allocation_applications WHERE identification_id=:ident AND source_allocation_id IS NOT DISTINCT FROM CAST(:source AS uuid) ORDER BY sequence DESC LIMIT 1"
            ),
            {"ident": record["identification_id"], "source": record["source_allocation_id"]},
        )
        current = connection.scalar(
            text(
                "SELECT 1 FROM base_managerial_identifications WHERE id=:ident AND allocation_id IS NOT DISTINCT FROM CAST(:source AS uuid)"
            ),
            {"ident": record["identification_id"], "source": record["source_allocation_id"]},
        )
        if not current or latest != application_id or not payload.reason.strip():
            raise HTTPException(409, "Reverta somente a última aplicação e informe o motivo.")
        connection.execute(
            text(
                "INSERT INTO allocation_reversals(application_id,organization_id,reason,actor_id) VALUES(:id,:org,:reason,:actor)"
            ),
            {
                "id": application_id,
                "org": organization_id,
                "reason": payload.reason.strip(),
                "actor": actor(connection),
            },
        )
        audit(
            connection,
            organization_id,
            "allocation_applications",
            application_id,
            "reverse",
            new={"reason": payload.reason},
        )
        return {"reversed": True}
