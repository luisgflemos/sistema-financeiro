from datetime import datetime, timedelta
from decimal import Decimal
from uuid import uuid4
from zoneinfo import ZoneInfo

import pytest
from test_planning import new_plan
from test_statements import statements as statement_fixture  # noqa: F401

from app.planning import planning_overview


def test_overview_separates_today_overdue_future_partial_and_cancelled():
    today = datetime.now(ZoneInfo("America/Sao_Paulo")).date()

    def row(day, direction, expected, paid=0, cancelled=False):
        return {
            "due_on": day,
            "direction": direction,
            "expected_amount": str(expected),
            "paid": str(paid),
            "outstanding": str(expected - paid),
            "state": "cancelled" if cancelled else "partial" if paid else "open",
        }

    result = planning_overview(
        [
            row(today - timedelta(days=1), "CREDIT", 100, 20),
            row(today - timedelta(days=1), "DEBIT", 30),
            row(today, "CREDIT", 90),
            row(today + timedelta(days=1), "DEBIT", 50),
            row(today, "CREDIT", 999, cancelled=True),
        ]
    )
    assert result["overdue"] == {
        "count": 2,
        "receivable": "80.00",
        "payable": "30.00",
        "net": "50.00",
    }
    assert result["due_today"]["net"] == "90.00"
    assert result["upcoming"]["net"] == "-50.00"
    assert result["realized"]["net"] == "20.00"
    assert result["total"]["net"] == "110.00"


@pytest.fixture
def statements(statement_fixture):  # noqa: F811
    return statement_fixture


def test_period_and_dimensions_apply_before_pagination_and_bulk_selection(statements):
    client, _, base, accounts = statements
    rows, payload = new_plan(
        client,
        base,
        description="Janeiro sintético",
        amount="120.00",
        due_on="2027-01-10",
        account_id=accounts[0],
    )
    first = next(r for r in rows if r["description"] == "Janeiro sintético")
    new_plan(
        client,
        base,
        description="Fevereiro sintético",
        amount="80.00",
        due_on="2027-02-10",
        account_id=accounts[1],
    )
    revised = client.post(
        base + "/planned-entries/" + first["id"] + "/collection-diary",
        json={
            "expected_on": "2027-02-20",
            "summary": "Previsão sintética revista",
            "expected_version": first["version"],
            "request_key": str(uuid4()),
        },
    )
    assert revised.status_code == 201, revised.text
    jan = dict(start="2027-01-01", end="2027-01-31")
    original = client.get(base + "/planned-entries", params=jan).json()
    assert original["total"] == 1 and original["overview"]["total"]["net"] == "120.00"
    assert original["rows"][0]["due_on"] == "2027-01-10"
    assert (
        client.get(base + "/planned-entries", params={**jan, "date_basis": "expected_on"}).json()[
            "total"
        ]
        == 0
    )
    feb = {
        "start": "2027-02-01",
        "end": "2027-02-28",
        "date_basis": "expected_on",
        "account_id": accounts[0],
        "category_id": payload["category_id"],
        "subcategory_id": payload["subcategory_id"],
        "cost_center_id": payload["cost_center_id"],
        "party_id": payload["party_id"],
    }
    response = client.get(base + "/planned-entries", params={**feb, "page_size": 1}).json()
    assert response["total"] == 1 and response["rows"][0]["id"] == first["id"]
    selection = client.get(base + "/planned-entries", params={**feb, "selection_only": True}).json()
    assert [r["id"] for r in selection["rows"]] == [first["id"]]
    all_feb = client.get(
        base + "/planned-entries",
        params={
            "start": "2027-02-01",
            "end": "2027-02-28",
            "date_basis": "expected_on",
            "page_size": 1,
        },
    ).json()
    assert len(all_feb["rows"]) == 1 and all_feb["total"] == 2
    assert Decimal(all_feb["overview"]["total"]["net"]) == Decimal(200)
    invalid = client.get(
        base + "/planned-entries", params={"start": "2027-03-01", "end": "2027-02-01"}
    )
    assert invalid.status_code == 422
    other = client.post("/organizations", json={"name": "Outra organização dos filtros"}).json()[
        "id"
    ]
    assert (
        client.get(
            f"/organizations/{other}/planned-entries", params={"account_id": accounts[0]}
        ).status_code
        == 422
    )
