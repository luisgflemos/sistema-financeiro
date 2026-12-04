# ruff: noqa: F811
from decimal import Decimal
from uuid import UUID, uuid4

import pytest
from fastapi import HTTPException
from test_cash_flow import flow_data, statements  # noqa: F401
from test_planning import new_plan
from test_statements import statements as statement_fixture  # noqa: F401

from app.cash_flow import CashFilters, matches
from app.filter_selection import choices, ids


def test_filter_parser_and_cash_membership():
    a, b = str(uuid4()), str(uuid4())
    assert ids(a + "," + b + "," + a) == [UUID(a), UUID(b)]
    assert matches({"account_id": b}, CashFilters(account_id=a + "," + b))
    assert not matches({"account_id": str(uuid4())}, CashFilters(account_id=a + "," + b))
    assert choices("open,loss", {"open", "loss"}) == ["open", "loss"]
    for value in ("bad", a + ",", "," + a):
        with pytest.raises(HTTPException):
            ids(value)


def test_multifilters_union_intersection_totals_and_selected_ids(statements):
    client, _, base, accounts = statements
    _, a = new_plan(client, base, description="Um", account_id=accounts[0], amount="100.00")
    category_b = client.post(
        base + "/categories", json={"name": "Outra classificação sintética", "kind": "REVENUE"}
    ).json()["id"]
    sub_b = client.post(
        base + "/subcategories", json={"name": "Outro detalhe", "category_id": category_b}
    ).json()["id"]
    _, b = new_plan(
        client,
        base,
        description="Dois",
        account_id=accounts[1],
        amount="200.00",
        category_id=category_b,
        subcategory_id=sub_b,
    )
    new_plan(client, base, description="Fora", amount="300.00")
    params = {
        "account_id": ",".join(accounts[:2]),
        "category_id": a["category_id"] + "," + b["category_id"],
        "state": "open,loss",
        "page_size": 1,
    }
    response = client.get(base + "/planned-entries", params=params)
    assert response.status_code == 200, response.text
    data = response.json()
    assert data["total"] == 2 and len(data["rows"]) == 1
    assert data["totals"]["receivable"] == "300.00"
    assert data["overview"]["total"]["receivable"] == "300.00"
    result = client.get(base + "/planned-entries", params={**params, "selection_only": True}).json()
    assert len(result["rows"]) == 2
    result = client.get(
        base + "/planned-entries", params={**params, "category_id": a["category_id"]}
    ).json()
    assert result["total"] == 1 and result["totals"]["receivable"] == "100.00"
    for field in ("account_id", "category_id", "subcategory_id", "cost_center_id", "party_id"):
        response = client.get(base + "/planned-entries", params={field: str(uuid4())})
        assert response.status_code == 422, response.text
    assert (
        client.get(base + "/planned-entries", params={"import_source": "Sem Conta Azul"}).json()[
            "total"
        ]
        == 3
    )


def test_multifilter_monitor_history_and_cash_agree(flow_data):
    client, _, base, accounts, dims, _ = flow_data
    both = ",".join(accounts[:2])
    for endpoint in ("/financial-monitor", "/financial-monitor/details"):
        response = client.get(
            base + endpoint,
            params={
                "account_id": both,
                "cost_center_id": dims["cost_center_id"],
                "start": "2026-01-15",
                "end": "2026-06-15",
            },
        )
        assert response.status_code == 200, response.text
        data = response.json()
        assert (data["count"] if endpoint == "/financial-monitor" else data["total"]) == 6
    tx = client.get(
        base + "/transactions",
        params={
            "account_id": both,
            "state": "identified,pending",
            "cost_center_id": dims["cost_center_id"],
        },
    )
    assert tx.status_code == 200, tx.text
    assert tx.json()["total"] == 6
    bounds = client.get(base + "/transactions/periods", params={"account_id": both})
    assert bounds.status_code == 200 and bounds.json()["first"] == "2026-01-15"
    cash = client.get(base + "/cash-flow", params={"account_id": both})
    assert cash.status_code == 200, cash.text
    one = client.get(base + "/cash-flow", params={"account_id": accounts[0]}).json()
    assert cash.json()["totals"] == one["totals"]
    assert (
        client.get(
            base + "/financial-monitor", params={"account_id": both + "," + str(uuid4())}
        ).status_code
        == 422
    )
    assert (
        client.get(
            base + "/bank-balances/all", params={"account_ids": both + "," + str(uuid4())}
        ).status_code
        == 422
    )
    assert (
        Decimal(
            client.get(base + "/financial-monitor", params={"account_id": both}).json()["totals"][
                "net"
            ]
        )
        == -3000
    )
