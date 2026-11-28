"""Distribuições calculadas sobre todo o histórico confirmado, sem inferir regras silenciosamente."""

from collections import Counter, defaultdict
from decimal import Decimal
from statistics import median

from app.fin_knowledge import normalized


def payment_patterns(history, catalogs, discussion, target):
    words = normalized(discussion)
    sub_ids = {str(r["id"]) for r in catalogs["subcategories"] if normalized(r["name"]) in words}
    category_ids = {str(r["id"]) for r in catalogs["categories"] if normalized(r["name"]) in words}
    if not sub_ids and target.get("subcategory_id"):
        sub_ids = {str(target["subcategory_id"])}
    if not category_ids and target.get("category_id"):
        category_ids = {str(target["category_id"])}
    groups = defaultdict(list)
    for row in history:
        if row.get("movement_kind") != "NORMAL":
            continue
        if sub_ids and str(row.get("subcategory_id")) not in sub_ids:
            continue
        if not sub_ids and category_ids and str(row.get("category_id")) not in category_ids:
            continue
        groups[
            (
                str(row.get("category_id") or ""),
                str(row.get("subcategory_id") or ""),
                row["direction"],
            )
        ].append(row)
    results = []
    for (category, sub, direction), rows in groups.items():
        amounts = [Decimal(str(r["amount"])) for r in rows]
        days = Counter(str(r["posted_on"])[8:10] for r in rows if r.get("posted_on"))
        endings = defaultdict(Counter)
        for row in rows:
            amount = Decimal(str(row["amount"]))
            if amount == amount.to_integral_value():
                endings[str(int(amount) % 10)][str(row.get("cost_center_id") or "MISSING")] += 1
        results.append(
            {
                "category_id": category,
                "subcategory_id": sub,
                "direction": direction,
                "records": len(rows),
                "amount_min": str(min(amounts)),
                "amount_max": str(max(amounts)),
                "amount_median": str(median(amounts)),
                "payment_days": dict(sorted(days.items())),
                "integer_amount_endings_by_cost_center": {k: dict(v) for k, v in endings.items()},
                "cost_centers": dict(
                    Counter(str(r.get("cost_center_id") or "MISSING") for r in rows)
                ),
            }
        )
    results.sort(key=lambda r: r["records"], reverse=True)
    return {
        "confirmed_records_examined": len(history),
        "matching_records": sum(r["records"] for r in results),
        "group_count": len(results),
        "returned_groups": results[:50],
        "scope": "Contagens usam todos os registros confirmados do escopo. Retorno limitado a 50 grupos por frequência; isso não é prova de causalidade nem autorização para gravar.",
    }
