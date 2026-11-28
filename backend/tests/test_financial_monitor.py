# ruff: noqa: F811
import base64
from datetime import date
from decimal import Decimal
from uuid import uuid4

import pytest
from test_cash_flow import flow_data, statements  # noqa: F401
from test_statements import statements as statement_fixture  # noqa: F401
from test_transactions import dimensions

from app.financial_monitor import equivalent_periods


def test_realized_matrix_details_exact_totals_and_historical_dates(flow_data):
    client, _, base, accounts, dims, _ = flow_data
    result = client.get(base + "/financial-monitor")
    assert result.status_code == 200, result.text
    data = result.json()
    assert data["start"] == "2026-01-15" and data["end"] == "2026-06-15"
    assert data["count"] == 6 and len(data["rows"]) == 1
    assert data["totals"] == {"credit": "0.00", "debit": "-3000.00", "net": "-3000.00"}
    assert len(data["months"]) == 6 and data["months"][0]["partial"]
    assert not data["months"][1]["partial"] and data["months"][-1]["partial"]
    assert sum(Decimal(v) for r in data["rows"] for v in r["months"].values()) == -3000
    filters = {
        "start": data["start"],
        "end": data["end"],
        "account_id": accounts[0],
        "category_id": dims["category_id"],
        "subcategory_id": dims["subcategory_id"],
        "cost_center_id": dims["cost_center_id"],
    }
    details = client.get(base + "/financial-monitor/details", params=filters)
    assert details.status_code == 200, details.text
    assert details.json()["total"] == 6 and details.json()["amount"] == "-3000.00"
    assert all(r["file_name"] and r["source_row"] for r in details.json()["rows"])
    assert all(r["signed_amount"] == "-500.00" for r in details.json()["rows"])
    page = client.get(base + "/financial-monitor/details", params={**filters, "page": 2}).json()
    assert page["rows"] == [] and page["total"] == 6 and page["amount"] == "-3000.00"
    month = client.get(
        base + "/financial-monitor", params={"start": "2026-02-01", "end": "2026-02-28"}
    ).json()
    assert month["count"] == 1 and month["totals"]["net"] == "-500.00"
    assert client.get(base + "/financial-monitor", params={"end": "2099-01-01"}).status_code == 422
    assert (
        client.get(base + "/financial-monitor", params={"category_id": str(uuid4())}).status_code
        == 422
    )
    other = client.post("/organizations", json={"name": "Outro histórico sintético"}).json()["id"]
    assert client.get(f"/organizations/{other}/financial-monitor").json()["count"] == 0
    assert (
        client.get(
            f"/organizations/{other}/financial-monitor", params={"account_id": accounts[0]}
        ).status_code
        == 422
    )


def test_realized_uses_latest_identification_excludes_neutral_and_planned_and_shows_pending(
    flow_data,
):
    client, _, base, accounts, dims, _ = flow_data
    planned = {k: v for k, v in dims.items() if k != "movement_kind"}
    created = client.post(
        base + "/planned-entries",
        json={
            **planned,
            "description": "Previsto não é realizado",
            "due_on": "2026-06-15",
            "direction": "DEBIT",
            "expected_amount": "999.99",
            "request_key": str(uuid4()),
        },
    )
    assert created.status_code == 201, created.text
    movement = client.get(base + "/transactions", params={"state": "all"}).json()["rows"][0]
    neutral = client.put(
        base + "/transactions/" + movement["id"] + "/identification",
        json={"movement_kind": "AUTOMATIC_PROCESS", "expected_version": movement["version"]},
    )
    assert neutral.status_code == 200, neutral.text
    csv = "AGENCIA;0001;CONTA;123456\n;;;;\nData;Histórico;Documento;Valor (R$);Saldo (R$)\n20/06/2026;PENDENTE SINTETICO;novo;100;7100\n"
    files = [
        {"file_name": "pendente-sintetico.csv", "content": base64.b64encode(csv.encode()).decode()}
    ]
    preview = client.post(base + "/statements/preview", json={"files": files})
    assert preview.status_code == 200, preview.text
    commit = client.post(
        base + "/statements/commit", json={"files": files, "token": preview.json()["token"]}
    )
    assert commit.status_code == 200, commit.text
    report = client.get(base + "/financial-monitor").json()
    assert report["count"] == 5 and report["totals"]["net"] == "-2500.00"
    assert report["pending"] == {"count": 1, "amount": "100.00"}
    filters = {"start": report["start"], "end": report["end"]}
    details = client.get(base + "/financial-monitor/details", params=filters).json()
    assert details["total"] == 5 and details["amount"] == report["totals"]["net"]
    assert (
        client.get(base + "/financial-monitor", params={"direction": "CREDIT"}).json()["count"] == 0
    )
    new_center = client.post(base + "/cost-centers", json={"name": "Unidade Água"}).json()["id"]
    remaining = next(
        r
        for r in client.get(base + "/transactions", params={"state": "all"}).json()["rows"]
        if r["method"] and r["movement_kind"] == "NORMAL"
    )
    changed = client.put(
        base + "/transactions/" + remaining["id"] + "/identification",
        json={**dims, "cost_center_id": new_center, "expected_version": remaining["version"]},
    )
    assert changed.status_code == 200, changed.text
    after = client.get(base + "/financial-monitor").json()
    assert len(after["rows"]) == 2 and after["count"] == 5
    search = client.get(base + "/financial-monitor/details", params={**filters, "search": "agua"})
    assert search.status_code == 200, search.text
    assert search.json()["total"] == 1 and search.json()["amount"] == "-500.00"
    assert (
        client.get(base + "/financial-monitor/details", params={**filters, "search": "%"}).json()[
            "total"
        ]
        == 0
    )
    category = client.post(
        base + "/categories", json={"name": "Outra classificação", "kind": "EXPENSE"}
    ).json()["id"]
    invalid = client.get(
        base + "/financial-monitor",
        params={"category_id": category, "subcategory_id": dims["subcategory_id"]},
    )
    assert invalid.status_code == 422


def test_realized_credit_and_debit_reconcile_with_details(flow_data):
    client, _, base, _, _, _ = flow_data
    csv = "AGENCIA;0001;CONTA;123456\n;;;;\nData;Histórico;Documento;Valor (R$);Saldo (R$)\n20/06/2026;RECEITA SINTETICA;credito;1000;8000\n"
    files = [
        {"file_name": "receita-sintetica.csv", "content": base64.b64encode(csv.encode()).decode()}
    ]
    preview = client.post(base + "/statements/preview", json={"files": files}).json()
    saved = client.post(
        base + "/statements/commit", json={"files": files, "token": preview["token"]}
    )
    assert saved.status_code == 200, saved.text
    credit = client.get(base + "/transactions").json()["rows"][0]
    identified = client.put(
        base + "/transactions/" + credit["id"] + "/identification",
        json=dimensions(client, base, "REVENUE"),
    )
    assert identified.status_code == 200, identified.text
    report = client.get(base + "/financial-monitor").json()
    assert report["totals"] == {"credit": "1000.00", "debit": "-3000.00", "net": "-2000.00"}
    assert report["count"] == 7
    details = client.get(
        base + "/financial-monitor/details", params={"start": report["start"], "end": report["end"]}
    ).json()
    assert details["total"] == 7 and details["amount"] == "-2000.00"
    revenue = client.get(base + "/financial-monitor", params={"direction": "CREDIT"}).json()
    assert revenue["count"] == 1 and revenue["totals"]["net"] == "1000.00"


@pytest.mark.parametrize(
    "dates,expected",
    [
        (("2026-02-01", "2026-02-28", "2026-01-01", "2026-01-31"), True),
        (("2026-04-01", "2026-06-30", "2026-01-01", "2026-03-31"), True),
        (("2026-07-01", "2026-12-31", "2025-07-01", "2025-12-31"), True),
        (("2024-01-01", "2024-03-15", "2023-01-01", "2023-03-15"), True),
        (("2026-06-10", "2026-06-15", "2026-05-20", "2026-05-25"), True),
        (("2026-06-01", "2026-06-15", "2026-05-01", "2026-05-31"), False),
        (("2026-06-15", "2026-06-01", "2026-05-01", "2026-05-15"), False),
    ],
)
def test_equivalent_comparison_periods(dates, expected):
    assert equivalent_periods(*(date.fromisoformat(d) for d in dates)) is expected


def test_comparison_identical_scope_union_and_detail_reconciliation(flow_data):
    client, _, base, accounts, dims, _ = flow_data
    filters = {
        "start": "2026-04-01",
        "end": "2026-06-30",
        "previous_start": "2026-01-01",
        "previous_end": "2026-03-31",
        "account_id": accounts[0],
    }
    result = client.get(base + "/financial-monitor/comparison", params=filters)
    assert result.status_code == 200, result.text
    previous, current = result.json()["previous"], result.json()["current"]
    assert previous["count"] == current["count"] == 3
    assert previous["totals"]["net"] == current["totals"]["net"] == "-1500.00"
    for report in (previous, current):
        details = client.get(
            base + "/financial-monitor/details",
            params={"start": report["start"], "end": report["end"], "account_id": accounts[0]},
        )
        assert details.status_code == 200, details.text
        assert details.json()["amount"] == report["totals"]["net"]
    # A group present only in the earlier period is retained by the comparison.
    earlier = next(
        r
        for r in client.get(base + "/transactions", params={"state": "all"}).json()["rows"]
        if r["posted_on"] == "2026-01-15"
    )
    new_center = client.post(
        base + "/cost-centers", json={"name": "Só no período anterior"}
    ).json()["id"]
    saved = client.put(
        base + "/transactions/" + earlier["id"] + "/identification",
        json={**dims, "cost_center_id": new_center, "expected_version": earlier["version"]},
    )
    assert saved.status_code == 200, saved.text
    changed = client.get(base + "/financial-monitor/comparison", params=filters).json()
    assert len(changed["previous"]["rows"]) == 2 and len(changed["current"]["rows"]) == 1
    filtered = client.get(
        base + "/financial-monitor/comparison", params={**filters, "cost_center_id": new_center}
    ).json()
    assert filtered["previous"]["totals"]["net"] == "-500.00"
    assert filtered["current"]["count"] == 0
    assert (
        client.get(
            base + "/financial-monitor/comparison",
            params={**filters, "cost_center_id": str(uuid4())},
        ).status_code
        == 422
    )
    assert (
        client.get(
            base + "/financial-monitor/comparison", params={**filters, "previous_end": "2026-03-15"}
        ).status_code
        == 422
    )
    assert (
        client.get(
            base + "/financial-monitor/comparison",
            params={**filters, "previous_start": "2026-04-01", "previous_end": "2026-06-30"},
        ).status_code
        == 422
    )


def test_period_options_are_from_identified_history_and_comparison_rejects_unavailable_years(
    flow_data,
):
    client, _, base, accounts, _, _ = flow_data
    periods = client.get(base + "/financial-monitor/periods").json()
    assert periods["first"] == "2026-01-15" and periods["last"] == "2026-06-15"
    assert len(periods["months"]) == 6
    assert all(m["count"] == 1 for m in periods["months"])
    other = client.post("/organizations", json={"name": "Outra base sintética"}).json()["id"]
    assert client.get(f"/organizations/{other}/financial-monitor/periods").json()["months"] == []
    assert (
        client.get(
            f"/organizations/{other}/financial-monitor/periods", params={"account_id": accounts[0]}
        ).status_code
        == 422
    )
    invalid = client.get(
        base + "/financial-monitor/comparison",
        params={
            "start": "2026-01-01",
            "end": "2026-03-31",
            "previous_start": "2024-01-01",
            "previous_end": "2024-03-31",
        },
    )
    assert invalid.status_code == 422 and "histórico" in invalid.text
