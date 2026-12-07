"""Projeções explicáveis por grupos, separadas de compromissos e do banco."""

import calendar
import hashlib
import json
import re
import unicodedata
from collections import defaultdict
from datetime import date, timedelta
from decimal import ROUND_HALF_UP, Decimal

ZERO = Decimal("0.00")
ONE = Decimal(1)
CENT = Decimal(".01")
DIMS = ("account_id", "direction", "category_id", "subcategory_id", "cost_center_id")


def month(day):
    return day.replace(day=1)


def add_month(day, count):
    year, offset = divmod(day.year * 12 + day.month - 1 + count, 12)
    return date(year, offset + 1, min(day.day, calendar.monthrange(year, offset + 1)[1]))


def months(first, last):
    current = month(first)
    while current <= month(last):
        yield current
        current = add_month(current, 1)


def cents(value):
    return value.quantize(CENT, rounding=ROUND_HALF_UP)


def key_of(row):
    return tuple(str(row.get(k) or "") for k in DIMS)


def pattern_key(key):
    return hashlib.sha256("|".join(key).encode()).hexdigest()


def weighted(values):
    return sum((v * (i + 1) for i, v in enumerate(values)), ZERO) / sum(range(1, len(values) + 1))


def clamp(value, lower, upper):
    return max(Decimal(lower), min(Decimal(upper), value))


def distribute(amount, days, weights):
    """Inteiros em centavos; maior resto, desempate cronológico determinístico."""
    total = sum(weights, ZERO)
    if not days or total <= 0 or amount <= 0:
        return []
    units = int(cents(amount) * 100)
    exact = [Decimal(units) * w / total for w in weights]
    values = [int(n) for n in exact]
    rest = units - sum(values)
    for index in sorted(range(len(days)), key=lambda i: (-(exact[i] - values[i]), days[i]))[:rest]:
        values[index] += 1
    return [(d, Decimal(v) / 100) for d, v in zip(days, values, strict=True) if v]


def learn(history, as_of, account_starts, labels=None):
    groups = defaultdict(list)
    for row in history:
        if (
            row.get("method") in ("OPERATOR", "AI_CONFIRMED")
            and row.get("movement_kind") == "NORMAL"
            and row.get("category_id")
            and row.get("subcategory_id")
            and row.get("cost_center_id")
            and row["posted_on"] <= as_of
        ):
            groups[key_of(row)].append(row)
    patterns = []
    for key, rows in sorted(groups.items()):
        first = max(month(account_starts[key[0]]), add_month(month(as_of), -6))
        complete = list(months(first, add_month(month(as_of), -1)))
        monthly = defaultdict(lambda: ZERO)
        for row in rows:
            monthly[month(row["posted_on"])] += row["amount"]
        totals = {m: monthly[m] for m in complete}
        observed = sum(v > 0 for v in totals.values())
        last_seen = max(r["posted_on"] for r in rows)
        if len(complete) < 3 or observed < 3 or (as_of - last_seen).days > 90:
            continue
        values = list(totals.values())
        base = weighted(values)
        old, recent = values[:-3], values[-3:]
        trend = (
            clamp((sum(recent, ZERO) / len(recent)) / (sum(old, ZERO) / len(old)), ".70", "1.30")
            if old and sum(old, ZERO)
            else ONE
        )
        # A média recente já captura a direção; amortecer a extrapolação.
        trend = ONE + (trend - ONE) / 2
        deviation = sum((abs(v - base) for v in values), ZERO) / len(values) / base if base else ONE
        confidence = "high" if observed >= 6 and deviation <= Decimal(".20") else "medium"
        recent_rows = [r for r in rows if first <= r["posted_on"] < month(as_of)]
        recent_count = sum(r.get("record_count", 1) for r in recent_rows)
        count_per_month = Decimal(recent_count) / len(complete)
        weekdays = [ZERO] * 7
        month_days = defaultdict(lambda: ZERO)
        day_counts = defaultdict(int)
        for row in recent_rows:
            weekdays[row["posted_on"].weekday()] += row["amount"]
            month_days[row["posted_on"].day] += row["amount"]
            day_counts[row["posted_on"].day] += row.get("record_count", 1)
        cumulative = 0
        for typical_day in sorted(day_counts):
            cumulative += day_counts[typical_day]
            if cumulative > recent_count // 2:
                break
        annual = defaultdict(list)
        for m in months(min(r["posted_on"] for r in rows), add_month(month(as_of), -1)):
            annual[m.month].append(monthly[m])
        positive = [v for v in values if v > 0][-3:]
        fixed_base = sorted(positive)[len(positive) // 2]
        label = (
            unicodedata.normalize("NFKD", (labels or {}).get(key[3], ""))
            .encode("ascii", "ignore")
            .decode()
            .lower()
        )
        named_fixed = bool(
            re.search(
                r"\b(consultoria|salarios?|alugue[l]|contabilidade|pro labore|condominio)\b", label
            )
        )
        fixed = key[1] == "DEBIT" and (named_fixed or deviation <= Decimal(".15"))
        patterns.append(
            {
                "key": pattern_key(key),
                "dimensions": dict(zip(DIMS, key, strict=True)),
                "base": cents(base),
                "fixed_base": cents(fixed_base),
                "nature": "fixed" if fixed else "variable",
                "nature_reason": "Hipótese de despesa fixa pelo nome da subclassificação; revise a premissa."
                if named_fixed
                else "Hipótese fixa pela estabilidade dos totais mensais observados."
                if fixed
                else "Comportamento variável; despesa sem sazonalidade automática.",
                "month_days": {d: month_days[d] for d in sorted(month_days)},
                "trend": trend,
                "confidence": confidence,
                "observed_months": observed,
                "months": len(complete),
                "last_seen": last_seen,
                "deviation": cents(deviation * 100),
                "typical_day": typical_day,
                "frequent": count_per_month > 3,
                "weekdays": weekdays,
                "annual": dict(annual),
            }
        )
    return patterns


def realized_totals(history, as_of):
    realized = defaultdict(lambda: ZERO)
    for row in history:
        if row["posted_on"] <= as_of and row.get("movement_kind") == "NORMAL":
            realized[(key_of(row), month(row["posted_on"]))] += row["amount"]
    return realized


def project(
    patterns,
    history,
    entries,
    as_of,
    until,
    decisions,
    scenario="base",
    scheduled_dates=None,
    extra_periods=None,
    realized=None,
):
    scheduled_dates = scheduled_dates or {}
    if realized is None:
        realized = realized_totals(history, as_of)
    budgets = []
    for pattern in patterns:
        dims = pattern["dimensions"]
        periods = set(months(as_of + timedelta(days=1), until))
        periods.update(period for key, period in (extra_periods or ()) if key == pattern["key"])
        periods.update(
            period
            for (key, period), due in scheduled_dates.items()
            if key == pattern["key"] and as_of < due <= until
        )
        for period in sorted(periods):
            annual = pattern["annual"].get(period.month, [])
            all_annual = [v for values in pattern["annual"].values() for v in values]
            seasonal = ONE
            fixed = pattern.get("nature") == "fixed"
            if (
                dims["direction"] == "CREDIT"
                and not fixed
                and len(annual) >= 2
                and sum(all_annual, ZERO) > 0
            ):
                seasonal = clamp(
                    (sum(annual, ZERO) / len(annual)) / (sum(all_annual, ZERO) / len(all_annual)),
                    ".50",
                    "1.50",
                )
                seasonal = ONE + (seasonal - ONE) / 2
            spread = clamp(pattern["deviation"] / 100, ".05", ".30")
            scenario_factor = ONE
            if scenario != "base" and not fixed:
                favorable = (scenario == "optimistic") == (dims["direction"] == "CREDIT")
                scenario_factor = ONE + (spread if favorable else -spread)
            target = cents(
                pattern.get("fixed_base", pattern["base"])
                if fixed
                else pattern["base"] * pattern["trend"] * seasonal * scenario_factor
            )
            decision = decisions.get((pattern["key"], period))
            if decision and decision["action"] == "ADJUST":
                target = decision["amount"]
            actual = realized[(tuple(dims[k] for k in DIMS), period)]
            budgets.append(
                {
                    **pattern,
                    "period": period,
                    "confidence": pattern["confidence"]
                    if period <= add_month(month(as_of), 3)
                    else "medium",
                    "target": target,
                    "seasonal": seasonal,
                    "scenario_factor": scenario_factor,
                    "actual": actual,
                    "registered": ZERO,
                    "remaining": max(ZERO, target - actual),
                    "excluded": bool(decision and decision["action"] == "EXCLUDE"),
                    "manual": bool(decision and decision["action"] != "RESET"),
                }
            )
    # Preserve original budget order inside each month/direction bucket.
    by_period = defaultdict(list)
    for budget in budgets:
        by_period[(budget["period"], budget["dimensions"]["direction"])].append(budget)
    # Cada compromisso cobre uma única vez a estimativa compatível, inclusive sem conta/centro.
    for entry in sorted(entries, key=lambda e: (str(e["due_on"]), str(e["id"]))):
        remaining = Decimal(entry["outstanding"])
        eligible = []
        period = month(entry.get("original_due_on", entry["due_on"]))
        for budget in by_period.get((period, entry["direction"]), ()):
            dims = budget["dimensions"]
            if any(
                entry.get(k) and str(entry[k]) != dims[k]
                for k in ("account_id", "category_id", "subcategory_id", "cost_center_id")
            ):
                continue
            eligible.append(budget)
            cover = min(remaining, budget["remaining"])
            budget["registered"] += cover
            budget["remaining"] -= cover
            remaining -= cover
            if remaining <= 0:
                break
        if remaining > 0 and eligible:
            eligible[0]["registered"] += remaining
    items = []
    for budget in budgets:
        period = budget["period"]
        # Distribuir o mês inteiro antes do recorte da janela, sem concentrar valores no último dia.
        first = max(period, as_of + timedelta(days=1))
        last = add_month(period, 1) - timedelta(days=1)
        if budget.get("nature") == "fixed":
            calendar_weights = defaultdict(lambda: ZERO)
            for day, weight in budget.get("month_days", {budget["typical_day"]: ONE}).items():
                due = date(period.year, period.month, min(int(day), last.day))
                if due >= first:
                    calendar_weights[due] += weight
            days = sorted(calendar_weights)
            weights = [calendar_weights[d] for d in days]
        elif budget["frequent"]:
            days = [first + timedelta(days=i) for i in range((last - first).days + 1)]
            weights = [budget["weekdays"][d.weekday()] for d in days]
            if not sum(weights, ZERO):
                weights = [ONE] * len(days)
        else:
            due = date(period.year, period.month, min(budget["typical_day"], last.day))
            # Despesa habitual já esperada no passado não vira vencimento inventado amanhã.
            days = [due] if due >= first else []
            weights = [ONE] if days else []
        forced = scheduled_dates.get((budget["key"], period))
        budget["scheduled_on"] = None
        if (
            not days
            and forced
            and as_of < forced <= until
            and budget["remaining"] > 0
            and not budget["excluded"]
        ):
            days, weights = [forced], [ONE]
            budget["scheduled_on"] = forced
        budget["unscheduled"] = not days and budget["remaining"] > 0 and not budget["excluded"]
        allocation = [] if budget["excluded"] else distribute(budget["remaining"], days, weights)
        for due, amount in allocation:
            if due <= until:
                items.append(
                    {
                        "date": due,
                        "amount": amount,
                        "layer": "forecast",
                        "pattern_key": budget["key"],
                        "period": period,
                        **budget["dimensions"],
                        "confidence": budget["confidence"],
                        "scheduled": bool(budget["scheduled_on"]),
                    }
                )
        budget["projected"] = sum((amount for due, amount in allocation if due <= until), ZERO)
        signature_data = {
            k: budget[k]
            for k in (
                "key",
                "period",
                "target",
                "actual",
                "registered",
                "remaining",
                "excluded",
                "last_seen",
                "base",
                "trend",
                "seasonal",
            )
        }
        budget["revision"] = hashlib.sha256(
            json.dumps(signature_data, default=str, sort_keys=True).encode()
        ).hexdigest()
    return budgets, items
