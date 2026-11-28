"""Fluxo gerencial: fatos bancários, compromissos e estimativas auditáveis."""

import hashlib
import json
from datetime import date, datetime, timedelta
from decimal import Decimal
from typing import Literal
from uuid import UUID
from zoneinfo import ZoneInfo

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import text

from app.bank_balances import account_data, build_ledger, serialize
from app.bank_balances import data as bank_data
from app.cash_forecast import ZERO, add_month, cents, learn, month
from app.cash_policy import revised_projection
from app.cash_summary import summarize
from app.catalog import lock_organization
from app.history_context import load_history
from app.planning import SUMMARY, NewEntry, audit, occurrence_date, present, validate_fields
from app.statements import actor

router = APIRouter(prefix="/organizations/{organization_id}/cash-flow", tags=["Gerencial"])


class CashFilters(BaseModel):
    model_config = ConfigDict(extra="forbid")
    start: date | None = None
    end: date | None = None
    as_of: date | None = None
    account_id: UUID | None = None
    cost_center_id: UUID | None = None
    category_id: UUID | None = None
    scenario: Literal["base", "conservative", "optimistic"] = "base"
    focus_key: str | None = Field(default=None, max_length=64)
    focus_category: str | None = Field(default=None, max_length=200)
    focus_subcategory: str | None = Field(default=None, max_length=200)
    focus_center: str | None = Field(default=None, max_length=200)
    focus_direction: Literal["CREDIT", "DEBIT"] | None = None


def matches(row, filters):
    return all(
        not getattr(filters, k) or str(row.get(k)) == str(getattr(filters, k))
        for k in ("account_id", "cost_center_id", "category_id")
    )


def catalogs(connection, org):
    result = {}
    for table, column in (
        ("bank_accounts", "label"),
        ("categories", "name"),
        ("cost_centers", "name"),
        ("parties", "display_name"),
    ):
        result[table] = [
            dict(r)
            for r in connection.execute(
                text(
                    f"SELECT id,{column} AS name,active FROM {table} WHERE organization_id=:org ORDER BY {column}"
                ),
                {"org": org},
            ).mappings()
        ]
    result["subcategories"] = [
        dict(r)
        for r in connection.execute(
            text(
                "SELECT s.id,s.name,s.active FROM subcategories s JOIN categories c ON c.id=s.category_id WHERE c.organization_id=:org"
            ),
            {"org": org},
        ).mappings()
    ]
    return result


def report(connection, org, filters, proposed_rule=None):
    if not connection.scalar(text("SELECT 1 FROM organizations WHERE id=:org"), {"org": org}):
        raise HTTPException(404, "Organização não encontrada.")
    names = catalogs(connection, org)
    for field, table in (
        ("account_id", "bank_accounts"),
        ("cost_center_id", "cost_centers"),
        ("category_id", "categories"),
    ):
        identifier = getattr(filters, field)
        if identifier and not any(str(r["id"]) == str(identifier) for r in names[table]):
            raise HTTPException(422, "Selecione filtros desta organização.")
    accounts = [a for a in account_data(connection, org) if a["currency"] == "BRL"]
    history = load_history(connection, org)
    bank_ids = {str(a["id"]) for a in accounts}
    history = [r for r in history if str(r["account_id"]) in bank_ids]
    today = datetime.now(ZoneInfo("America/Sao_Paulo")).date()
    last_imported = max((r["posted_on"] for r in history if r["posted_on"] <= today), default=today)
    as_of = filters.as_of or last_imported
    if as_of > today:
        raise HTTPException(422, "A data-base não pode estar no futuro.")
    start = max(filters.start or as_of, as_of)
    end = filters.end or add_month(as_of.replace(day=1), 4) - timedelta(days=1)
    if start > end or end > add_month(as_of, 12) or (end - start).days > 730 or end <= as_of:
        raise HTTPException(
            422, "Escolha um período com projeção após a data-base e horizonte de até 12 meses."
        )
    entries = [
        present(r)
        for r in connection.execute(
            text(
                SUMMARY
                + " WHERE e.organization_id=:org AND e.deleted_at IS NULL AND NOT e.cancelled"
            ),
            {"org": org},
        ).mappings()
    ]
    entries = [e for e in entries if Decimal(e["outstanding"]) > 0]
    dates = {
        str(r["entry_id"]): r
        for r in connection.execute(
            text(
                "SELECT DISTINCT ON (entry_id) * FROM cash_entry_dates WHERE organization_id=:org ORDER BY entry_id,created_at DESC,id DESC"
            ),
            {"org": org},
        ).mappings()
    }
    for e in entries:
        original = e["due_on"]
        scheduled = dates.get(str(e["id"]))
        e["original_due_on"] = original
        e["due_on"] = scheduled["expected_on"] if scheduled else original
        e["cash_revision"] = hashlib.sha256(
            (
                f"{e['id']}:{original}:{e['outstanding']}:{scheduled['id'] if scheduled else ''}"
                + str(
                    tuple(
                        e.get(k)
                        for k in (
                            "description",
                            "direction",
                            "category_id",
                            "subcategory_id",
                            "cost_center_id",
                            "account_id",
                            "party_id",
                        )
                    )
                )
            ).encode()
        ).hexdigest()
    # Recorte como era conhecido na data-base: não usar movimentos futuros no treinamento.
    learned = [r for r in history if r["posted_on"] <= as_of]
    starts = {}
    for r in learned:
        key = str(r["account_id"])
        starts[key] = min(starts.get(key, r["posted_on"]), r["posted_on"])
    patterns = learn(
        learned, as_of, starts, {str(r["id"]): r["name"] for r in names["subcategories"]}
    )
    active = {table: {str(r["id"]) for r in rows if r["active"]} for table, rows in names.items()}
    patterns = [
        p
        for p in patterns
        if all(
            p["dimensions"][field] in active[table]
            for field, table in (
                ("account_id", "bank_accounts"),
                ("category_id", "categories"),
                ("subcategory_id", "subcategories"),
                ("cost_center_id", "cost_centers"),
            )
        )
    ]
    decisions = {}
    for r in connection.execute(
        text(
            "SELECT DISTINCT ON (pattern_key,period) * FROM cash_projection_decisions WHERE organization_id=:org AND scenario=:scenario ORDER BY pattern_key,period,created_at DESC,id DESC"
        ),
        {"org": org, "scenario": filters.scenario},
    ).mappings():
        decisions[(r["pattern_key"], r["period"])] = dict(r)
    rule_records = [
        dict(r)
        for r in connection.execute(
            text(
                "SELECT id,payload,created_at FROM cash_projection_rules WHERE organization_id=:org AND scenario=:scenario ORDER BY created_at,id"
            ),
            {"org": org, "scenario": filters.scenario},
        ).mappings()
    ]
    rules = [r["payload"] for r in rule_records]
    if proposed_rule:
        rules.append(proposed_rule)
    budgets, predictions = revised_projection(
        patterns,
        learned,
        [e for e in entries if matches(e, filters)],
        as_of,
        end,
        decisions,
        filters.scenario,
        rules,
    )
    lookups = {table: {str(r["id"]): r["name"] for r in rows} for table, rows in names.items()}

    def describe(row):
        return {
            "account_name": lookups["bank_accounts"].get(
                str(row.get("account_id")), "Sem conta definida"
            ),
            "category_name": lookups["categories"].get(
                str(row.get("category_id")), "A identificar"
            ),
            "subcategory_name": lookups["subcategories"].get(
                str(row.get("subcategory_id")), "A identificar"
            ),
            "cost_center_name": lookups["cost_centers"].get(
                str(row.get("cost_center_id")), "Sem centro definido"
            ),
            "party_name": lookups["parties"].get(str(row.get("party_id"))),
        }

    selected_accounts = [
        a for a in accounts if not filters.account_id or a["id"] == filters.account_id
    ]
    movements, events = bank_data(connection, org)
    positions = []
    start_balance = ZERO
    balance_known = 0
    missing = []
    for account in selected_accounts:
        summary, _ = build_ledger(
            account,
            [r for r in movements if r["account_id"] == account["id"] and r["posted_on"] <= as_of],
            [
                dict(e)
                for e in events
                if e["account_id"] == account["id"] and e["posted_on"] <= as_of
            ],
        )
        positions.append(
            {k: summary[k] for k in ("account_id", "label", "calculated_balance", "as_of", "state")}
        )
        if summary["calculated_balance"] is None:
            missing.append(account["label"])
            continue
        balance_known += 1
        start_balance += summary["calculated_balance"]
    filtered = bool(filters.cost_center_id or filters.category_id)
    anchor = None if filtered or not balance_known else start_balance
    daily = {}
    effective_start = min(start, as_of + timedelta(days=1))
    for i in range((end - effective_start).days + 1):
        day = effective_start + timedelta(days=i)
        daily[day] = {
            "date": day,
            **{
                f"{layer}_{side}": ZERO
                for layer in ("realized", "registered", "forecast")
                for side in ("credit", "debit")
            },
            "balance": None,
        }
    items = []
    pending_amount = sum(
        (
            r["amount"]
            for r in learned
            if not r.get("method") and (r.get("movement_kind") or "NORMAL") == "NORMAL"
        ),
        ZERO,
    )
    overdue = []
    for e in entries:
        if not matches(e, filters):
            continue
        item = {
            "id": str(e["id"]),
            "date": e["due_on"],
            "amount": Decimal(e["outstanding"]),
            "layer": "registered",
            "direction": e["direction"],
            "description": e["description"],
            "due_on": e["original_due_on"],
            "revision": e["cash_revision"],
            "rescheduled": e["due_on"] != e["original_due_on"],
            **describe(e),
        }
        if e["due_on"] <= as_of:
            overdue.append(item)
        elif effective_start <= e["due_on"] <= end:
            if e["due_on"] >= start:
                items.append(item)
            daily[e["due_on"]]["registered_" + e["direction"].lower()] += item["amount"]
    for p in predictions:
        if effective_start <= p["date"] <= end and matches(p, filters):
            item = {**p, "id": p["pattern_key"] + str(p["date"]), **describe(p)}
            item["description"] = "Estimativa · " + item["subcategory_name"]
            if p["date"] >= start:
                items.append(item)
            daily[p["date"]]["forecast_" + p["direction"].lower()] += p["amount"]
    # Saldo bancário é a âncora; não reconstruir saldos passados com neutros omitidos.
    running = anchor
    for day, line in daily.items():
        if running is not None:
            if day > as_of:
                running += (
                    line["registered_credit"]
                    + line["forecast_credit"]
                    - line["registered_debit"]
                    - line["forecast_debit"]
                )
            if day >= as_of:
                line["balance"] = cents(running)
    rows = [line for day, line in daily.items() if day >= start]
    monthly = {}
    for line in rows:
        m = month(line["date"])
        target = monthly.setdefault(
            m,
            {
                **{k: ZERO for k in line if k not in ("date", "balance")},
                "date": m,
                "balance": None,
                "minimum": None,
                "maximum": None,
                "minimum_on": None,
                "maximum_on": None,
            },
        )
        for k in target:
            if k not in ("date", "balance", "minimum", "maximum", "minimum_on", "maximum_on"):
                target[k] += line[k]
        target["balance"] = line["balance"]
        if line["balance"] is not None:
            for metric, compare in (("minimum", min), ("maximum", max)):
                if (
                    target[metric] is None
                    or compare(target[metric], line["balance"]) != target[metric]
                ):
                    target[metric] = line["balance"]
                    target[metric + "_on"] = line["date"]
    public_budgets = []
    for b in budgets:
        if not matches(b["dimensions"], filters):
            continue
        scenario_name = {"base": "Base", "conservative": "Conservador", "optimistic": "Otimista"}[
            filters.scenario
        ]
        base_label = f"{b['base']:,.2f}".replace(",", "_").replace(".", ",").replace("_", ".")
        why = f"{b['observed_months']} de {b['months']} meses recentes com movimento. Média ponderada R$ {base_label}; tendência {cents((b['trend'] - 1) * 100):.2f}%; fator sazonal {b['seasonal']:.2f}. Cenário {scenario_name}: fator {b['scenario_factor']:.2f}."
        if b.get("nature") == "fixed":
            why = f"{b['nature_reason']} Referência mensal: mediana dos últimos três meses completos com movimento, R$ {b['fixed_base']:.2f}. Sem tendência, sazonalidade ou multiplicador de cenário. Distribuição pelos dias de pagamento observados."
        elif b["dimensions"]["direction"] == "DEBIT":
            why += " Despesa variável: sazonalidade desativada."
        if (
            b.get("nature") != "fixed"
            and b["dimensions"]["direction"] == "CREDIT"
            and len(b["annual"].get(b["period"].month, [])) < 2
        ):
            why += " Sazonalidade não aplicada: faltam duas observações do mesmo mês em anos anteriores."
        public_budgets.append(
            {
                **{
                    k: b[k]
                    for k in (
                        "key",
                        "period",
                        "target",
                        "actual",
                        "registered",
                        "remaining",
                        "projected",
                        "confidence",
                        "observed_months",
                        "months",
                        "last_seen",
                        "revision",
                        "excluded",
                        "manual",
                        "unscheduled",
                        "original_projected",
                        "excluded_by_user",
                        "has_rule",
                    )
                },
                **b["dimensions"],
                **describe(b["dimensions"]),
                "reason": why,
                "nature": b.get("nature", "variable"),
                "fixed_base": b.get("fixed_base", b["base"]),
                "date_pending": b["date_pending"],
                "scheduled_on": b.get("scheduled_on"),
                "frequent": b["frequent"],
                "suggested_on": date(
                    b["period"].year,
                    b["period"].month,
                    min(b["typical_day"], (add_month(b["period"], 1) - timedelta(days=1)).day),
                ),
                "timing": "Dias de pagamento observados para a despesa fixa"
                if b.get("nature") == "fixed"
                else "Distribuição histórica por dia da semana"
                if b["frequent"]
                else f"Dia habitual {b['typical_day']}",
            }
        )
    warnings = [
        "Movimentos neutros são desconsiderados no fluxo. O saldo bancário da data-base é o ponto de partida, sem reconstrução de saldos passados.",
        "Estimativas dependem da completude do histórico e não são garantia de recebimento ou pagamento.",
    ]
    if missing:
        warnings.append("Saldo parcial: sem referência para " + ", ".join(missing) + ".")
    if filtered:
        warnings.append(
            "Centro de custos/classificação não têm saldo bancário próprio. Exibindo fluxos, sem saldo de conta atribuído."
        )
    if any(p["state"] != "consistent" for p in positions if p["calculated_balance"] is not None):
        warnings.append("Há posições bancárias com ajustes ou necessidade de conferência.")
    if any(p["as_of"] and p["as_of"] < as_of for p in positions):
        warnings.append(
            "As contas têm datas de última movimentação diferentes; confira se os extratos estão completos até a data-base."
        )
    if pending_amount:
        warnings.append(
            f"Há R$ {pending_amount:.2f} em movimentos ainda não identificados no período. Não treinam projeções."
        )
    if overdue:
        warnings.append(
            "Títulos vencidos estão separados: falta definir quando serão recebidos ou pagos. Não foram somados ao saldo futuro."
        )
    if any(not e.get("account_id") for e in entries) and filters.account_id:
        warnings.append(
            "Há compromissos sem conta definida, presentes apenas na visão consolidada. Não foram atribuídos a esta conta."
        )
    totals = (
        {k: sum((r[k] for r in rows), ZERO) for k in rows[0] if k not in ("date", "balance")}
        if rows
        else {}
    )
    return {
        "scenario": filters.scenario,
        "as_of": as_of,
        "start": start,
        "end": end,
        "history_scanned": len(history),
        "training_records": sum(
            r.get("method") in ("OPERATOR", "AI_CONFIRMED") and r.get("movement_kind") == "NORMAL"
            for r in learned
        ),
        "anchor": anchor,
        "known_accounts": balance_known,
        "total_accounts": len(selected_accounts),
        "positions": positions,
        "warnings": warnings,
        "totals": totals,
        "closing": rows[-1]["balance"] if rows else anchor,
        "daily": rows,
        "monthly": list(monthly.values()),
        "patterns": public_budgets,
        "synthetic_patterns": summarize(public_budgets),
        "items": items,
        "overdue": overdue,
        "open_entries": [
            {
                "id": str(e["id"]),
                "date": e["due_on"],
                "due_on": e["original_due_on"],
                "amount": Decimal(e["outstanding"]),
                "direction": e["direction"],
                "layer": "registered",
                "description": e["description"],
                "revision": e["cash_revision"],
                **describe(e),
            }
            for e in entries
            if matches(e, filters)
        ],
        "incomplete": bool(overdue or any(b["date_pending"] > 0 for b in public_budgets)),
        "catalogs": names,
        "rule_revision": hashlib.sha256(
            json.dumps(
                {
                    "as_of": as_of,
                    "anchor": anchor,
                    "items": items,
                    "overdue": overdue,
                    "patterns": public_budgets,
                    "rules": rule_records,
                },
                default=str,
                sort_keys=True,
            ).encode()
        ).hexdigest(),
        "rules": [
            {"id": str(r["id"]), **r["payload"], "created_at": r["created_at"]}
            for r in rule_records
        ],
    }


@router.get("")
def get_report(
    organization_id: UUID,
    request: Request,
    start: date | None = None,
    end: date | None = None,
    as_of: date | None = None,
    account_id: UUID | None = None,
    cost_center_id: UUID | None = None,
    category_id: UUID | None = None,
    scenario: Literal["base", "conservative", "optimistic"] = "base",
):
    filters = CashFilters(
        start=start,
        end=end,
        as_of=as_of,
        account_id=account_id,
        cost_center_id=cost_center_id,
        category_id=category_id,
        scenario=scenario,
    )
    with request.app.state.database.connect() as connection:
        if not connection.in_transaction():
            connection.execution_options(isolation_level="REPEATABLE READ")
        return serialize(report(connection, organization_id, filters))


class Decision(BaseModel):
    model_config = ConfigDict(extra="forbid")
    filters: CashFilters
    key: str = Field(min_length=64, max_length=64)
    period: date
    expected_revision: str = Field(min_length=64, max_length=64)
    action: Literal["ADJUST", "EXCLUDE", "RESET"]
    amount: Decimal | None = Field(default=None, ge=0, max_digits=18, decimal_places=2)
    reason: str = Field(min_length=3, max_length=1000)
    request_key: UUID


class CashDateRow(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: UUID
    revision: str = Field(min_length=64, max_length=64)
    expected_on: date


class ProjectionTarget(BaseModel):
    model_config = ConfigDict(extra="forbid")
    key: str = Field(min_length=64, max_length=64)
    period: date


class ProjectionRule(BaseModel):
    model_config = ConfigDict(extra="forbid")
    keys: list[str] = Field(min_length=1, max_length=2000)
    from_on: date
    until_on: date
    operation: Literal["EXCLUDE", "PERCENT", "AMOUNT", "FIXED", "VARIABLE", "RESET", "SCHEDULE"]
    value: Decimal | None = Field(default=None, max_digits=18, decimal_places=2)
    distribution: Literal["per_group", "total"] = "per_group"
    targets: list[ProjectionTarget] = Field(default_factory=list, max_length=2000)
    scheduled_on: date | None = None
    reason: str = Field(min_length=3, max_length=1000)


class RulePreview(BaseModel):
    model_config = ConfigDict(extra="forbid")
    filters: CashFilters
    rule: ProjectionRule


class RuleCommit(RulePreview):
    expected_revision: str = Field(min_length=64, max_length=64)
    request_key: UUID


def validate_projection_rule(current, rule):
    known = {p["key"] for p in current["patterns"]}
    if len(set(rule.keys)) != len(rule.keys) or not set(rule.keys) <= known:
        raise HTTPException(422, "Escolha grupos disponíveis nesta organização e neste recorte.")
    if (
        rule.from_on < max(current["as_of"] + timedelta(days=1), current["start"])
        or rule.from_on > rule.until_on
        or rule.until_on > current["end"]
    ):
        raise HTTPException(
            422,
            "Escolha datas futuras dentro do horizonte exibido. Amplie o horizonte para revisar outros períodos.",
        )
    if len(rule.reason.strip()) < 3:
        raise HTTPException(422, "Informe o motivo da alteração.")
    if rule.targets:
        available = {(p["key"], p["period"]): p for p in current["patterns"]}
        chosen = [(t.key, t.period) for t in rule.targets]
        if (
            len(set(chosen)) != len(chosen)
            or set(rule.keys) != {t.key for t in rule.targets}
            or not set(chosen) <= set(available)
        ):
            raise HTTPException(422, "Escolha sugestões disponíveis neste recorte.")
    if rule.operation == "SCHEDULE":
        if (
            not rule.targets
            or rule.scheduled_on is None
            or rule.from_on != rule.scheduled_on
            or rule.until_on != rule.scheduled_on
        ):
            raise HTTPException(422, "Informe uma data única e as sugestões que aguardam data.")
        if any(available[(t.key, t.period)]["date_pending"] <= 0 for t in rule.targets):
            raise HTTPException(
                409, "O fluxo mudou. Selecione novamente as sugestões fora do fluxo."
            )
    elif rule.scheduled_on is not None:
        raise HTTPException(422, "Data única é exclusiva da programação de sugestões.")
    if rule.operation == "PERCENT" and (rule.value is None or not -100 <= rule.value <= 1000):
        raise HTTPException(422, "Informe um percentual entre -100% e 1.000%.")
    if rule.operation == "AMOUNT" and rule.value is None:
        raise HTTPException(422, "Informe o orçamento mensal por grupo.")
    if rule.operation in ("AMOUNT", "FIXED") and rule.value is not None and rule.value < 0:
        raise HTTPException(422, "O valor mensal não pode ser negativo.")
    if rule.operation in ("EXCLUDE", "VARIABLE", "RESET", "SCHEDULE") and rule.value is not None:
        raise HTTPException(422, "Esta operação não recebe um valor.")
    if rule.operation == "FIXED" and any(
        p["direction"] != "DEBIT" for p in current["patterns"] if p["key"] in rule.keys
    ):
        raise HTTPException(422, "A premissa de despesa fixa se aplica somente a despesas.")


def rule_impact(before, after):
    return {
        "revision": before["rule_revision"],
        "before_closing": before["closing"],
        "after_closing": after["closing"],
        "before_credit": before["totals"]["forecast_credit"],
        "after_credit": after["totals"]["forecast_credit"],
        "before_debit": before["totals"]["forecast_debit"],
        "after_debit": after["totals"]["forecast_debit"],
        "monthly": [
            {
                "date": a["date"],
                "before": a["balance"],
                "after": b["balance"],
                "before_credit": a["forecast_credit"],
                "after_credit": b["forecast_credit"],
                "before_debit": a["forecast_debit"],
                "after_debit": b["forecast_debit"],
            }
            for a, b in zip(before["monthly"], after["monthly"], strict=True)
        ],
    }


def rule_token(current, payload):
    return hashlib.sha256(
        (
            current["rule_revision"]
            + payload.rule.model_dump_json()
            + payload.filters.model_dump_json()
        ).encode()
    ).hexdigest()


@router.post("/rules/preview")
def preview_rule(organization_id: UUID, payload: RulePreview, request: Request):
    with request.app.state.database.connect() as connection:
        if not connection.in_transaction():
            connection.execution_options(isolation_level="REPEATABLE READ")
        before = report(connection, organization_id, payload.filters)
        validate_projection_rule(before, payload.rule)
        after = report(
            connection, organization_id, payload.filters, payload.rule.model_dump(mode="json")
        )
        impact = rule_impact(before, after)
        if payload.rule.operation == "SCHEDULE":
            selected = {(t.key, t.period) for t in payload.rule.targets}
            amounts = [p for p in before["patterns"] if (p["key"], p["period"]) in selected]
            impact["scheduled_count"] = len(amounts)
            impact["scheduled_credit"] = sum(
                (p["date_pending"] for p in amounts if p["direction"] == "CREDIT"), ZERO
            )
            impact["scheduled_debit"] = sum(
                (p["date_pending"] for p in amounts if p["direction"] == "DEBIT"), ZERO
            )
        impact["revision"] = rule_token(before, payload)
        return serialize(impact)


@router.post("/rules", status_code=201)
def commit_rule(organization_id: UUID, payload: RuleCommit, request: Request):
    digest = hashlib.sha256(payload.model_dump_json().encode()).hexdigest()
    with request.app.state.database.begin() as connection:
        lock_organization(connection, organization_id)
        prior = (
            connection.execute(
                text(
                    "SELECT id,payload_hash FROM cash_projection_rules WHERE organization_id=:org AND request_key=:key"
                ),
                {"org": organization_id, "key": payload.request_key},
            )
            .mappings()
            .first()
        )
        if prior:
            if prior["payload_hash"] != digest:
                raise HTTPException(409, "Esta solicitação já foi usada com outros dados.")
            return {"id": str(prior["id"]), "repeated": True}
        current = report(connection, organization_id, payload.filters)
        validate_projection_rule(current, payload.rule)
        if rule_token(current, payload) != payload.expected_revision:
            raise HTTPException(409, "O fluxo mudou. Gere outra prévia antes de confirmar.")
        identifier = connection.scalar(
            text(
                "INSERT INTO cash_projection_rules(organization_id,scenario,payload,request_key,payload_hash,actor_id) VALUES(:org,:scenario,CAST(:payload AS jsonb),:key,:hash,:actor) RETURNING id"
            ),
            {
                "org": organization_id,
                "scenario": payload.filters.scenario,
                "payload": payload.rule.model_dump_json(),
                "key": payload.request_key,
                "hash": digest,
                "actor": actor(connection),
            },
        )
        audit(
            connection,
            organization_id,
            "cash_projection_rules",
            identifier,
            "create",
            new=payload.rule.model_dump(),
        )
        return {"id": str(identifier), "repeated": False}


class CashDates(BaseModel):
    model_config = ConfigDict(extra="forbid")
    filters: CashFilters
    rows: list[CashDateRow] = Field(min_length=1, max_length=2000)
    reason: str = Field(min_length=3, max_length=1000)
    request_key: UUID


@router.post("/dates", status_code=201)
def schedule_dates(organization_id: UUID, payload: CashDates, request: Request):
    if len(payload.reason.strip()) < 3 or len({r.id for r in payload.rows}) != len(payload.rows):
        raise HTTPException(422, "Informe uma justificativa e selecione cada título uma única vez.")
    digest = hashlib.sha256(payload.model_dump_json().encode()).hexdigest()
    with request.app.state.database.begin() as connection:
        lock_organization(connection, organization_id)
        prior = connection.scalar(
            text(
                "SELECT payload_hash FROM cash_entry_dates WHERE organization_id=:org AND request_key=:key LIMIT 1"
            ),
            {"org": organization_id, "key": payload.request_key},
        )
        if prior:
            if prior != digest:
                raise HTTPException(409, "Esta solicitação já foi usada com outros dados.")
            return {"repeated": True, "updated": len(payload.rows)}
        current = report(connection, organization_id, payload.filters)
        entries = {r["id"]: r for r in current["open_entries"]}
        for row in payload.rows:
            entry = entries.get(str(row.id))
            if not entry or entry["revision"] != row.revision:
                raise HTTPException(
                    409, "Um título mudou. Atualize a preparação e revise antes de salvar."
                )
            if row.expected_on <= current["as_of"] or row.expected_on > add_month(
                current["as_of"], 12
            ):
                raise HTTPException(
                    422,
                    "A previsão deve ser posterior ao saldo de partida e ter horizonte de até 12 meses.",
                )
        user = actor(connection)
        for row in payload.rows:
            identifier = connection.scalar(
                text(
                    "INSERT INTO cash_entry_dates(organization_id,entry_id,expected_on,reason,request_key,payload_hash,actor_id) VALUES(:org,:entry,:day,:reason,:key,:hash,:actor) RETURNING id"
                ),
                {
                    "org": organization_id,
                    "entry": row.id,
                    "day": row.expected_on,
                    "reason": payload.reason.strip(),
                    "key": payload.request_key,
                    "hash": digest,
                    "actor": user,
                },
            )
            audit(
                connection,
                organization_id,
                "cash_entry_dates",
                identifier,
                "schedule",
                new={
                    "entry_id": str(row.id),
                    "expected_on": str(row.expected_on),
                    "reason": payload.reason.strip(),
                },
            )
        return {"updated": len(payload.rows)}


@router.post("/decisions", status_code=201)
def decide(organization_id: UUID, payload: Decision, request: Request):
    if len(payload.reason.strip()) < 3 or (payload.action == "ADJUST" and payload.amount is None):
        raise HTTPException(422, "Informe valor e justificativa da revisão.")
    digest = hashlib.sha256(payload.model_dump_json().encode()).hexdigest()
    with request.app.state.database.begin() as connection:
        lock_organization(connection, organization_id)
        prior = (
            connection.execute(
                text(
                    "SELECT payload_hash FROM cash_projection_decisions WHERE organization_id=:org AND request_key=:key"
                ),
                {"org": organization_id, "key": payload.request_key},
            )
            .mappings()
            .first()
        )
        if prior:
            if prior["payload_hash"] != digest:
                raise HTTPException(409, "Esta solicitação já foi usada com outros dados.")
            return {"repeated": True}
        current = report(connection, organization_id, payload.filters)
        pattern = next(
            (
                p
                for p in current["patterns"]
                if p["key"] == payload.key and p["period"] == payload.period
            ),
            None,
        )
        if not pattern or pattern["revision"] != payload.expected_revision:
            raise HTTPException(
                409, "A projeção mudou. Atualize e revise os valores antes de salvar."
            )
        identifier = connection.scalar(
            text(
                "INSERT INTO cash_projection_decisions(organization_id,pattern_key,period,scenario,action,amount,reason,request_key,payload_hash,actor_id) VALUES(:org,:pattern,:period,:scenario,:action,:amount,:reason,:key,:hash,:actor) RETURNING id"
            ),
            {
                "org": organization_id,
                "pattern": payload.key,
                "period": payload.period,
                "scenario": payload.filters.scenario,
                "action": payload.action,
                "amount": payload.amount,
                "reason": payload.reason.strip(),
                "key": payload.request_key,
                "hash": digest,
                "actor": actor(connection),
            },
        )
        audit(
            connection,
            organization_id,
            "cash_projection_decisions",
            identifier,
            "create",
            new=payload.model_dump(),
        )
    return {"id": identifier, "repeated": False}


class Conversion(BaseModel):
    model_config = ConfigDict(extra="forbid")
    filters: CashFilters
    key: str = Field(min_length=64, max_length=64)
    period: date
    expected_revision: str = Field(min_length=64, max_length=64)
    due_on: date
    amount: Decimal = Field(gt=0, max_digits=18, decimal_places=2)
    frequency: Literal["ONCE", "MONTHLY"] = "ONCE"
    occurrences: int = Field(default=1, ge=1, le=12)
    request_key: UUID


@router.post("/convert", status_code=201)
def convert(organization_id: UUID, payload: Conversion, request: Request):
    digest = hashlib.sha256(payload.model_dump_json().encode()).hexdigest()
    with request.app.state.database.begin() as connection:
        lock_organization(connection, organization_id)
        prior = (
            connection.execute(
                text(
                    "SELECT id,payload_hash FROM planned_series WHERE organization_id=:org AND request_key=:key"
                ),
                {"org": organization_id, "key": payload.request_key},
            )
            .mappings()
            .first()
        )
        if prior:
            if prior["payload_hash"] != digest:
                raise HTTPException(409, "Esta solicitação já foi usada com outros dados.")
            return {"created": payload.occurrences, "repeated": True}
        current = report(connection, organization_id, payload.filters)
        pattern = next(
            (
                p
                for p in current["patterns"] + current["synthetic_patterns"]
                if p["key"] == payload.key and p["period"] == payload.period
            ),
            None,
        )
        if not pattern or pattern["revision"] != payload.expected_revision or pattern["excluded"]:
            raise HTTPException(409, "A projeção mudou. Atualize antes de criar o lançamento.")
        if payload.due_on > add_month(current["as_of"], 12):
            raise HTTPException(422, "Escolha vencimento dentro dos próximos 12 meses.")
        if payload.due_on <= current["as_of"] or (
            payload.frequency == "ONCE" and payload.occurrences != 1
        ):
            raise HTTPException(422, "Revise vencimento e quantidade de ocorrências.")
        entry = NewEntry(
            description="Previsão confirmada — " + pattern["subcategory_name"],
            due_on=payload.due_on,
            direction=pattern["direction"],
            expected_amount=payload.amount,
            account_id=pattern["account_id"],
            category_id=pattern["category_id"],
            subcategory_id=pattern["subcategory_id"],
            cost_center_id=pattern["cost_center_id"],
            notes="Criado por confirmação de projeção do Fin.",
            request_key=payload.request_key,
            frequency=payload.frequency,
            occurrences=payload.occurrences,
        )
        validate_fields(connection, organization_id, entry)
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
        for index in range(entry.occurrences):
            due = occurrence_date(entry.due_on, entry.frequency, index)
            connection.execute(
                text("""INSERT INTO planned_entries(organization_id,series_id,occurrence,occurrences,frequency,description,due_on,direction,expected_amount,account_id,category_id,subcategory_id,cost_center_id,party_id,notes)
                VALUES(:org,:series,:occurrence,:occurrences,:frequency,:description,:due_on,:direction,:expected_amount,:account_id,:category_id,:subcategory_id,:cost_center_id,:party_id,:notes)"""),
                {
                    **entry.model_dump(),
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
            "create_from_forecast",
            new=payload.model_dump(),
        )
        return {"created": entry.occurrences, "repeated": False}
