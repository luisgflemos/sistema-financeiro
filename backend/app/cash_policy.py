"""Intervenções humanas sobre estimativas; nunca toca em títulos ou extratos."""

import hashlib
import json
from collections import defaultdict
from datetime import date
from decimal import Decimal

from app.cash_forecast import ZERO, cents, distribute, project, realized_totals


def day(value):
    return value if isinstance(value, date) else date.fromisoformat(value)


def in_scope(item, first, last, targets=None):
    if targets:
        if not any(
            t["key"] == item["pattern_key"] and day(t["period"]) == item["period"] for t in targets
        ):
            return False
        return first <= item["date"] <= last or first.replace(day=1) <= item[
            "period"
        ] <= last.replace(day=1)
    if item.get("scheduled"):
        return first.replace(day=1) <= item["period"] <= last.replace(day=1)
    return first <= item["date"] <= last


def revised_projection(patterns, history, entries, as_of, until, decisions, scenario, rules):
    schedules, schedule_reasons = {}, {}
    for rule in rules:
        if rule["operation"] == "SCHEDULE":
            for target in rule["targets"]:
                key = (target["key"], day(target["period"]))
                schedules[key] = day(rule["scheduled_on"])
                schedule_reasons[key] = rule["reason"]
        elif rule["operation"] == "RESET":
            for key in list(schedules):
                if (
                    key[0] in rule["keys"]
                    and (
                        not rule.get("targets")
                        or any(
                            t["key"] == key[0] and day(t["period"]) == key[1]
                            for t in rule["targets"]
                        )
                    )
                    and (
                        day(rule["from_on"]).replace(day=1)
                        <= key[1]
                        <= day(rule["until_on"]).replace(day=1)
                        or day(rule["from_on"]) <= schedules[key] <= day(rule["until_on"])
                    )
                ):
                    del schedules[key]
    extra = {key for key, due in schedules.items() if as_of < due <= until}
    realized = realized_totals(history, as_of)
    original_budgets, original = project(
        patterns,
        history,
        entries,
        as_of,
        until,
        {},
        scenario,
        extra_periods=extra,
        realized=realized,
    )
    budgets, current = project(
        patterns,
        history,
        entries,
        as_of,
        until,
        decisions,
        scenario,
        scheduled_dates=schedules,
        extra_periods=extra,
        realized=realized,
    )
    originals = {(i["pattern_key"], i["date"], i["period"]): i for i in original}
    slots = {
        (i["pattern_key"], i["date"], i["period"]): {
            **i,
            "manual": bool(i.get("scheduled")),
            "excluded_by_user": False,
            **(
                {
                    "intervention": schedule_reasons.get(
                        (i["pattern_key"], i["period"]), "Data definida pelo operador"
                    )
                }
                if i.get("scheduled")
                else {}
            ),
        }
        for i in current
    }
    legacy = {(b["key"], b["period"]): b for b in budgets}
    for key, original_item in originals.items():
        b = legacy[(original_item["pattern_key"], original_item["period"])]
        slots.setdefault(key, {**original_item, "amount": ZERO})
        if b["manual"]:
            slots[key].update(
                manual=True,
                excluded_by_user=b["excluded"],
                intervention="Revisão mensal pelo operador",
            )
    amount_overrides = {}
    for rule in rules:
        keys = set(rule["keys"])
        first, last = day(rule["from_on"]), day(rule["until_on"])
        op = rule["operation"]
        if op == "SCHEDULE":
            continue
        alternative = {}
        if op in ("AMOUNT", "FIXED", "VARIABLE"):
            modified = [
                {
                    **p,
                    **(
                        {"nature": "fixed" if op == "FIXED" else "variable"}
                        if op != "AMOUNT"
                        else {}
                    ),
                }
                for p in patterns
                if p["key"] in keys
            ]
            nominal, _ = project(modified, [], [], as_of, until, {}, scenario, extra_periods=extra)
            nominal = {(b["key"], b["period"]): b["target"] for b in nominal}
            amounts = {}
            if rule.get("distribution") == "total":
                monthly = defaultdict(list)
                for b in budgets:
                    if b["key"] in keys:
                        monthly[b["period"]].append(b)
                for period, members in monthly.items():
                    identifiers = [b["key"] for b in members]
                    weights = [nominal[(b["key"], period)] for b in members]
                    if not sum(weights, ZERO):
                        weights = [Decimal(1)] * len(members)
                    target = (
                        Decimal(str(rule["value"]))
                        if rule.get("value") is not None
                        else sum(weights, ZERO)
                    )
                    shares = dict(distribute(target, identifiers, weights))
                    covered = sum((b["actual"] + b["registered"] for b in members), ZERO)
                    capacity = [
                        max(ZERO, shares.get(b["key"], ZERO) - b["actual"] - b["registered"])
                        for b in members
                    ]
                    residual = dict(
                        distribute(
                            max(ZERO, target - covered),
                            identifiers,
                            capacity if sum(capacity, ZERO) else weights,
                        )
                    )
                    for b in members:
                        amounts[(b["key"], period)] = {
                            "action": "ADJUST",
                            "amount": residual.get(b["key"], ZERO),
                        }
            for b in budgets:
                if b["key"] not in keys:
                    continue
                if rule.get("distribution") == "total":
                    continue
                target = (
                    Decimal(str(rule["value"]))
                    if rule.get("value") is not None
                    else nominal[(b["key"], b["period"])]
                )
                amounts[(b["key"], b["period"])] = {
                    "action": "ADJUST",
                    "amount": max(ZERO, target - b["actual"] - b["registered"]),
                }
            amount_overrides[id(rule)] = amounts
            _, alternate_items = project(
                modified,
                [],
                [],
                as_of,
                until,
                amounts,
                scenario,
                scheduled_dates=schedules,
                extra_periods=extra,
            )
            alternative = {(i["pattern_key"], i["date"], i["period"]): i for i in alternate_items}
        if op == "PERCENT":
            grouped = defaultdict(list)
            for key, item in slots.items():
                if key[0] in keys and in_scope(item, first, last, rule.get("targets")):
                    grouped[
                        (None if rule.get("distribution") == "total" else key[0], item["period"])
                    ].append(item)
            for items in grouped.values():
                total = sum((i["amount"] for i in items), ZERO)
                target = cents(total * (1 + Decimal(str(rule["value"])) / 100))
                values = dict(
                    distribute(
                        target,
                        [(i["pattern_key"], i["date"], i["period"]) for i in items],
                        [i["amount"] for i in items],
                    )
                )
                for item in items:
                    item.update(
                        amount=values.get(
                            (item["pattern_key"], item["date"], item["period"]), ZERO
                        ),
                        manual=True,
                        excluded_by_user=False,
                        intervention=rule["reason"],
                    )
            continue
        for key in set(slots) | set(alternative) | set(originals):
            reference = slots.get(key) or alternative.get(key) or originals[key]
            if key[0] not in keys or not in_scope(reference, first, last, rule.get("targets")):
                continue
            if op == "RESET":
                slots[key] = {
                    **reference,
                    "amount": originals.get(key, {}).get("amount", ZERO),
                    "manual": False,
                    "excluded_by_user": False,
                }
            elif op == "EXCLUDE":
                slots[key] = {
                    **reference,
                    "amount": ZERO,
                    "manual": True,
                    "excluded_by_user": True,
                    "intervention": rule["reason"],
                }
            else:
                slots[key] = {
                    **reference,
                    "amount": alternative.get(key, {}).get("amount", ZERO),
                    "manual": True,
                    "excluded_by_user": False,
                    "intervention": rule["reason"],
                }
    result = []
    for key, item in sorted(slots.items()):
        original_amount = originals.get(key, {}).get("amount", ZERO)
        if item["amount"] or original_amount or item.get("manual"):
            result.append({**item, "original_amount": original_amount})
    originals_by_budget = {(b["key"], b["period"]): b for b in original_budgets}
    groups = defaultdict(list)
    for item in result:
        groups[(item["pattern_key"], item["period"])].append(item)
    for b in budgets:
        items = groups[(b["key"], b["period"])]
        pending = b["remaining"] if b["unscheduled"] and not b["excluded"] else ZERO
        pending_manual, pending_excluded = b["manual"], b["excluded"]
        b["original_projected"] = originals_by_budget[(b["key"], b["period"])]["projected"]
        b["projected"] = sum((i["amount"] for i in items), ZERO)
        b["manual"] = any(i.get("manual") for i in items)
        b["excluded_by_user"] = bool(items) and all(i.get("excluded_by_user") for i in items)
        relevant = [
            r
            for r in rules
            if b["key"] in r["keys"]
            and (
                (
                    r.get("targets")
                    and any(
                        t["key"] == b["key"] and day(t["period"]) == b["period"]
                        for t in r["targets"]
                    )
                )
                or (
                    not r.get("targets")
                    and day(r["from_on"]).replace(day=1)
                    <= b["period"]
                    <= day(r["until_on"]).replace(day=1)
                )
            )
        ]
        if b["unscheduled"]:
            for rule in relevant:
                op = rule["operation"]
                if op == "EXCLUDE":
                    pending, pending_manual, pending_excluded = ZERO, True, True
                elif op == "RESET":
                    original_budget = originals_by_budget[(b["key"], b["period"])]
                    pending = (
                        original_budget["remaining"] if original_budget["unscheduled"] else ZERO
                    )
                    pending_manual, pending_excluded = False, False
                elif op == "PERCENT":
                    pending = cents(pending * (1 + Decimal(str(rule["value"])) / 100))
                    pending_manual, pending_excluded = True, False
                elif op in ("AMOUNT", "FIXED", "VARIABLE"):
                    pending = amount_overrides[id(rule)][(b["key"], b["period"])]["amount"]
                    pending_manual, pending_excluded = True, False
            b["manual"] = b["manual"] or pending_manual
            b["excluded_by_user"] = b["excluded_by_user"] or pending_excluded
        b["date_pending"] = pending if not b["excluded_by_user"] else ZERO
        b["has_rule"] = bool(relevant)
        if relevant:
            b["excluded"] = b["excluded_by_user"]
            b["remaining"] = b["projected"]
            b["revision"] = hashlib.sha256(
                (b["revision"] + json.dumps(relevant, default=str, sort_keys=True)).encode()
            ).hexdigest()
    return budgets, result
