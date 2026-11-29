from copy import deepcopy
from decimal import Decimal
from uuid import uuid4

import pytest
from sqlalchemy import text
from test_planning import new_plan
from test_statements import statements as statement_fixture  # noqa: F401
from test_transactions import dimensions, imported


@pytest.fixture
def statements(statement_fixture):  # noqa: F811
    return statement_fixture


def setup(client, base):
    tx = next(r for r in imported(client, base) if r["direction"] == "CREDIT")
    fields = dimensions(client, base)
    fields.pop("movement_kind")
    path = base + "/transactions/" + tx["id"] + "/distribution"
    row = {**fields, "amount": "100.00"}
    return tx, path, {"request_key": str(uuid4()), "expected_transaction_version": 0, "rows": [row]}


def test_mixed_titles_direct_allocations_reports_and_reversal(statements):
    client, conn, base, _ = statements
    tx, path, payload = setup(client, base)
    new_plan(
        client,
        base,
        amount="80.00",
        **{k: v for k, v in payload["rows"][0].items() if k.endswith("_id")},
    )
    plan = client.get(base + "/planned-entries").json()["rows"][0]
    other = client.post(
        base + "/parties", json={"display_name": "Cliente lote Beta", "type": "CUSTOMER"}
    ).json()
    center = client.post(base + "/cost-centers", json={"name": "Outra loja do lote"}).json()
    payload["rows"] = [
        {
            **payload["rows"][0],
            "entry_id": plan["id"],
            "expected_entry_version": plan["version"],
            "amount": "70.00",
            "discount": "10.00",
            "finish": True,
        },
        {
            **payload["rows"][0],
            "entry_id": None,
            "party_id": other["id"],
            "cost_center_id": center["id"],
            "amount": "30.00",
        },
    ]
    preview = client.post(path + "/preview", json=payload)
    assert preview.status_code == 200, preview.text
    assert preview.json()["rows"][0] == {"principal": "80.00", "remaining": "0.00"}
    assert client.get(path).json() is None
    assert client.post(path, json=payload).status_code == 422
    payload["confirm_adjustments"] = True
    result = client.post(path, json=payload)
    assert result.status_code == 200, result.text
    assert client.post(path, json=payload).json()["repeated"]
    saved = client.get(path).json()
    assert len(saved["rows"]) == 2
    assert [r["linked"] for r in saved["rows"]] == [True, False]
    plan = client.get(base + "/planned-entries").json()["rows"][0]
    assert (plan["paid"], plan["discount"], plan["outstanding"]) == ("70.00", "10.00", "0.00")
    monitor = client.get(
        base + "/financial-monitor", params={"start": tx["posted_on"], "end": tx["posted_on"]}
    ).json()
    assert monitor["totals"]["credit"] == "100.00"
    assert len(monitor["rows"]) == 2
    filtered = client.get(
        base + "/financial-monitor", params={"cost_center_id": center["id"]}
    ).json()
    assert filtered["totals"]["credit"] == "30.00"
    details = client.get(
        base + "/financial-monitor/details",
        params={"start": tx["posted_on"], "end": tx["posted_on"], "cost_center_id": center["id"]},
    ).json()
    assert details["amount"] == "30.00"
    assert (
        client.get(base + "/transactions", params={"state": "all", "party_id": other["id"]}).json()[
            "total"
        ]
        == 1
    )
    assert conn.scalar(
        text("SELECT amount FROM bank_transactions WHERE id=:tx"), {"tx": tx["id"]}
    ) == Decimal("100.00")
    assert client.post(base + "/planned-entries/links/" + tx["id"] + "/reverse").status_code == 200
    plan = client.get(base + "/planned-entries").json()["rows"][0]
    assert plan["outstanding"] == "80.00"
    # Reversal removes title settlement, retaining the identified cash allocation.
    assert client.get(base + "/financial-monitor").json()["totals"]["credit"] == "100.00"
    assert not any(r["linked"] for r in client.get(path).json()["rows"])


@pytest.mark.parametrize("amount", ["99.99", "100.01"])
def test_unbalanced_distribution_is_atomic(statements, amount):
    client, _, base, _ = statements
    _, path, payload = setup(client, base)
    payload["rows"][0]["amount"] = amount
    assert client.post(path + "/preview", json=payload).status_code == 422
    assert client.post(path, json=payload).status_code == 422
    assert client.get(path).json() is None


def test_two_titles_partial_surcharge_and_stale_versions(statements):
    client, _, base, _ = statements
    tx, path, payload = setup(client, base)
    new_plan(client, base, amount="40.00", description="Título A")
    new_plan(client, base, amount="80.00", description="Título B")
    plans = client.get(base + "/planned-entries").json()["rows"]
    a = next(p for p in plans if p["description"] == "Título A")
    b = next(p for p in plans if p["description"] == "Título B")
    fields = payload["rows"][0]
    payload["rows"] = [
        {
            **fields,
            "entry_id": a["id"],
            "expected_entry_version": a["version"],
            "amount": "50.00",
            "surcharge": "10.00",
            "finish": True,
        },
        {**fields, "entry_id": b["id"], "expected_entry_version": b["version"], "amount": "50.00"},
    ]
    stale = deepcopy(payload)
    stale["rows"][1]["expected_entry_version"] += 1
    assert client.post(path, json=stale).status_code == 409
    assert client.get(path).json() is None
    payload["confirm_adjustments"] = True
    assert client.post(path, json=payload).status_code == 200
    plans = client.get(base + "/planned-entries").json()["rows"]
    assert next(p for p in plans if p["id"] == a["id"])["surcharge"] == "10.00"
    assert next(p for p in plans if p["id"] == b["id"])["outstanding"] == "30.00"
    assert client.get(base + "/planned-entries/links/" + tx["id"]).status_code == 200
    assert (
        client.post(base + "/planned-entries/links/" + tx["id"] + "/reverse").json()["count"] == 2
    )


def test_scope_idempotence_edit_and_exclusion_protection(statements):
    client, conn, base, _ = statements
    tx, path, payload = setup(client, base)
    org = client.post("/organizations", json={"name": "Isolamento de lote"}).json()
    foreign = dimensions(client, "/organizations/" + org["id"])
    invalid = deepcopy(payload)
    invalid["rows"][0]["party_id"] = foreign["party_id"]
    assert client.post(path, json=invalid).status_code == 422
    assert (
        client.post(path.replace(base, "/organizations/" + org["id"]), json=payload).status_code
        == 404
    )
    assert client.post(path, json=payload).status_code == 200
    changed = deepcopy(payload)
    changed["notes"] = "Different request"
    assert client.post(path, json=changed).status_code == 409
    assert (
        client.put(
            path.replace("/distribution", "/identification"),
            json={
                **{k: v for k, v in payload["rows"][0].items() if k.endswith("_id")},
                "expected_version": 1,
            },
        ).status_code
        == 409
    )
    assert (
        client.post(base + "/transaction-exclusions/preview", json={"ids": [tx["id"]]}).json()[
            "blocked"
        ]
        == 1
    )
    assert (
        conn.scalar(
            text(
                "SELECT count(*) FROM audit_events WHERE organization_id=:org AND entity_type='receipt_distributions'"
            ),
            {"org": base.split("/")[2]},
        )
        == 1
    )


def test_one_title_split_across_two_centers_does_not_overpay(statements):
    client, _, base, _ = statements
    _, path, payload = setup(client, base)
    new_plan(client, base)
    plan = client.get(base + "/planned-entries").json()["rows"][0]
    fields = payload["rows"][0]
    payload["rows"] = [
        {
            **fields,
            "entry_id": plan["id"],
            "expected_entry_version": plan["version"],
            "amount": value,
        }
        for value in ("40.00", "60.00")
    ]
    assert client.post(path, json=payload).status_code == 200
    assert client.get(base + "/planned-entries").json()["rows"][0]["outstanding"] == "0.00"
