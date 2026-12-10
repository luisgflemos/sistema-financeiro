from uuid import uuid4

import pytest
from sqlalchemy import text
from test_planning import link, new_plan
from test_statements import statements as statement_fixture  # noqa: F401
from test_transactions import dimensions, imported


@pytest.fixture
def statements(statement_fixture):  # noqa: F811
    return statement_fixture


def identify(client, base, row, fields, version=0):
    result = client.put(
        base + "/transactions/" + row["id"] + "/identification",
        json={**fields, "expected_version": version},
    )
    assert result.status_code == 200, result.text


def test_undo_batch_preserves_bank_and_history_and_allows_reclassification(statements):
    client, db, base, _ = statements
    rows = [r for r in imported(client, base) if r["direction"] == "CREDIT"]
    fields = dimensions(client, base)
    for row in rows:
        identify(client, base, row, fields)
    recent = client.get(base + "/identification-undos").json()["rows"]
    assert len(recent) == 2
    assert all(r["amount"] == "100.00" and not r["blocked_reason"] for r in recent)
    payload = {"ids": [r["id"] for r in recent], "request_key": str(uuid4())}
    response = client.post(base + "/identification-undos", json=payload)
    assert response.status_code == 200, response.text
    assert response.json()["undone"] == 2
    assert client.post(base + "/identification-undos", json=payload).json()["repeated"]
    assert client.get(base + "/transactions?state=identified").json()["total"] == 0
    pending = client.get(base + "/transactions?state=pending").json()
    assert pending["total"] == 3
    changed = next(r for r in pending["rows"] if r["id"] == rows[0]["id"])
    assert changed["version"] == 2 and changed["category_id"] is None
    assert changed["state"] == "pending" and changed["suggestion_id"] is None
    assert (
        db.scalar(
            text("SELECT count(*) FROM managerial_identifications WHERE organization_id=:org"),
            {"org": base.split("/")[2]},
        )
        == 0
    )
    original = db.execute(
        text("SELECT amount,raw_description FROM bank_transactions WHERE id=:id"),
        {"id": rows[0]["id"]},
    ).one()
    assert (
        str(original.amount) == rows[0]["amount"]
        and original.raw_description == rows[0]["raw_description"]
    )
    assert (
        db.scalar(
            text("SELECT count(*) FROM transaction_identifications WHERE transaction_id=:id"),
            {"id": rows[0]["id"]},
        )
        == 2
    )
    identify(client, base, changed, fields, 2)
    assert client.get(base + "/transactions?state=identified").json()["total"] == 1
    assert (
        client.post(
            base + "/identification-undos", json={**payload, "ids": payload["ids"][:1]}
        ).status_code
        == 409
    )


def test_undo_blocks_stale_versions_cross_org_and_settlements_atomically(statements):
    client, db, base, _ = statements
    rows = [r for r in imported(client, base) if r["direction"] == "CREDIT"]
    fields = dimensions(client, base)
    for row in rows:
        identify(client, base, row, fields)
    first = client.get(base + "/identification-undos").json()["rows"]
    identify(client, base, rows[0], fields, 1)
    response = client.post(
        base + "/identification-undos",
        json={"ids": [r["id"] for r in first], "request_key": str(uuid4())},
    )
    assert response.status_code == 409
    assert client.get(base + "/transactions?state=identified").json()["total"] == 2
    other = client.post("/organizations", json={"name": "Outra empresa sintética"}).json()["id"]
    assert (
        client.post(
            f"/organizations/{other}/identification-undos",
            json={"ids": [first[0]["id"]], "request_key": str(uuid4())},
        ).status_code
        == 409
    )
    assert client.get(f"/organizations/{other}/identification-undos").json()["rows"] == []
    plans, _ = new_plan(client, base)
    current = next(
        r for r in client.get(base + "/transactions").json()["rows"] if r["id"] == rows[1]["id"]
    )
    result = link(client, base, plans[0], current)
    assert result.status_code == 200, result.text
    latest = client.get(base + "/identification-undos").json()["rows"]
    blocked = [r for r in latest if r["transaction_id"] == current["id"]]
    assert all(r["blocked_reason"] for r in blocked)
    assert (
        client.post(
            base + "/identification-undos",
            json={"ids": [blocked[0]["id"]], "request_key": str(uuid4())},
        ).status_code
        == 409
    )
    assert (
        db.scalar(
            text("SELECT count(*) FROM entry_settlements WHERE transaction_id=:id"),
            {"id": current["id"]},
        )
        == 1
    )


def test_undo_is_limited_to_ten_operator_confirmations_and_validates_selection(statements):
    client, db, base, _ = statements
    row = next(r for r in imported(client, base) if r["direction"] == "CREDIT")
    fields = dimensions(client, base)
    for version in range(12):
        identify(client, base, row, fields, version)
    recent = client.get(base + "/identification-undos").json()["rows"]
    assert len(recent) == 10
    assert sum(not r["blocked_reason"] for r in recent) == 1
    current = next(r for r in recent if not r["blocked_reason"])
    for ids in ([], [current["id"]] * 2, [str(uuid4())] * 11):
        assert (
            client.post(
                base + "/identification-undos", json={"ids": ids, "request_key": str(uuid4())}
            ).status_code
            == 422
        )
    key = str(uuid4())
    response = client.post(
        base + "/identification-undos", json={"ids": [current["id"]], "request_key": key}
    )
    assert response.status_code == 200, response.text
    assert all(
        r["blocked_reason"] for r in client.get(base + "/identification-undos").json()["rows"]
    )
    audit = db.scalar(
        text(
            "SELECT count(*) FROM audit_events WHERE action='undo_identification' AND organization_id=:org"
        ),
        {"org": base.split("/")[2]},
    )
    assert audit == 1
