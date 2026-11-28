"""Intervenções humanas sobre estimativas; nunca toca em títulos ou extratos."""

import hashlib
import json
from collections import defaultdict
from datetime import date
from decimal import Decimal

from app.cash_forecast import ZERO, cents, distribute, project


def day(value):
    return value if isinstance(value, date) else date.fromisoformat(value)


def revised_projection(patterns, history, entries, as_of, until, decisions, scenario, rules):
    original_budgets, original = project(patterns, history, entries, as_of, until, {}, scenario)
    budgets, current = project(patterns, history, entries, as_of, until, decisions, scenario)
    originals = {(i["pattern_key"], i["date"]): i for i in original}
    slots = {
        (i["pattern_key"], i["date"]): {**i, "manual": False, "excluded_by_user": False}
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
    for rule in rules:
        keys = set(rule["keys"])
        first, last = day(rule["from_on"]), day(rule["until_on"])
        op = rule["operation"]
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
            nominal, _ = project(modified, [], [], as_of, until, {}, scenario)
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
            _, alternate_items = project(modified, [], [], as_of, until, amounts, scenario)
            alternative = {(i["pattern_key"], i["date"]): i for i in alternate_items}
        if op == "PERCENT":
            grouped = defaultdict(list)
            for key, item in slots.items():
                if key[0] in keys and first <= key[1] <= last:
                    grouped[
                        (None if rule.get("distribution") == "total" else key[0], item["period"])
                    ].append(item)
            for items in grouped.values():
                total = sum((i["amount"] for i in items), ZERO)
                target = cents(total * (1 + Decimal(str(rule["value"])) / 100))
                values = dict(
                    distribute(
                        target,
                        [(i["pattern_key"], i["date"]) for i in items],
                        [i["amount"] for i in items],
                    )
                )
                for item in items:
                    item.update(
                        amount=values.get((item["pattern_key"], item["date"]), ZERO),
                        manual=True,
                        excluded_by_user=False,
                        intervention=rule["reason"],
                    )
            continue
        for key in set(slots) | set(alternative) | set(originals):
            if key[0] not in keys or not first <= key[1] <= last:
                continue
            reference = slots.get(key) or alternative.get(key) or originals[key]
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
        if item["amount"] or original_amount:
            result.append({**item, "original_amount": original_amount})
    originals_by_budget = {(b["key"], b["period"]): b for b in original_budgets}
    groups = defaultdict(list)
    for item in result:
        groups[(item["pattern_key"], item["period"])].append(item)
    for b in budgets:
        items = groups[(b["key"], b["period"])]
        b["original_projected"] = originals_by_budget[(b["key"], b["period"])]["projected"]
        b["projected"] = sum((i["amount"] for i in items), ZERO)
        b["manual"] = any(i.get("manual") for i in items)
        b["excluded_by_user"] = bool(items) and all(i.get("excluded_by_user") for i in items)
        relevant = [
            r
            for r in rules
            if b["key"] in r["keys"]
            and day(r["from_on"]).replace(day=1) <= b["period"] <= day(r["until_on"]).replace(day=1)
        ]
        b["has_rule"] = bool(relevant)
        if relevant:
            b["excluded"] = b["excluded_by_user"]
            b["remaining"] = b["projected"]
            b["revision"] = hashlib.sha256(
                (b["revision"] + json.dumps(relevant, default=str, sort_keys=True)).encode()
            ).hexdigest()
    return budgets, result
