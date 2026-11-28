"""Consolidação de sugestões, sem alterar o cálculo original."""

import hashlib
import json
from collections import defaultdict
from decimal import Decimal


def summarize(patterns):
    groups = defaultdict(list)
    for row in patterns:
        groups[
            (row["period"], str(row["category_id"]), str(row["subcategory_id"]), row["direction"])
        ].append(row)
    result = []
    for group, rows in sorted(groups.items()):
        members = sorted(rows, key=lambda r: r["key"])
        first = members[0]
        key = hashlib.sha256(("synthetic:" + ":".join(map(str, group[1:]))).encode()).hexdigest()
        revision = hashlib.sha256(
            json.dumps([(r["key"], r["revision"]) for r in members], sort_keys=True).encode()
        ).hexdigest()
        result.append(
            {
                **first,
                "key": key,
                "revision": revision,
                "synthetic": True,
                "scheduled_on": min(
                    (r["scheduled_on"] for r in members if r.get("scheduled_on")), default=None
                ),
                "member_keys": [r["key"] for r in members],
                "member_count": len(members),
                **{
                    field: sum((Decimal(str(r[field])) for r in members), Decimal("0.00"))
                    for field in (
                        "target",
                        "actual",
                        "registered",
                        "remaining",
                        "projected",
                        "original_projected",
                        "fixed_base",
                        "date_pending",
                    )
                },
                "account_id": None,
                "cost_center_id": None,
                "account_name": "Sem conta atribuída",
                "cost_center_name": "Sem centro atribuído",
                "confidence": "high"
                if all(r["confidence"] == "high" for r in members)
                else "medium",
                "nature": first["nature"]
                if all(r["nature"] == first["nature"] for r in members)
                else "mixed",
                "manual": any(r["manual"] for r in members),
                "has_rule": any(r["has_rule"] for r in members),
                "excluded": all(r["excluded"] for r in members),
                "excluded_by_user": all(r["excluded_by_user"] for r in members),
                "unscheduled": any(r["unscheduled"] for r in members),
                "frequent": any(r["frequent"] for r in members),
                "suggested_on": min(r["suggested_on"] for r in members),
                "reason": f"Soma de {len(members)} grupos analíticos neste mês, sem alterar o total projetado. Consulte a visão Analítico para premissas individuais.",
                "timing": "Distribuição preservada dos grupos componentes; o vencimento de um novo lançamento será confirmado pelo operador.",
            }
        )
    return result
