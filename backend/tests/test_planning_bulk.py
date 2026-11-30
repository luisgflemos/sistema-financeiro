from copy import deepcopy
from uuid import uuid4

import pytest
from sqlalchemy import text
from test_planning import link, new_plan
from test_statements import statements as statement_fixture  # noqa: F401
from test_transactions import imported


@pytest.fixture
def statements(statement_fixture):  # noqa: F811
    return statement_fixture


def test_selection_spans_pages_and_date_change_is_atomic_audited_and_idempotent(statements):
    client, conn, base, _ = statements
    new_plan(client, base, frequency="MONTHLY", occurrences=105)
    assert len(client.get(base + "/planned-entries").json()["rows"]) == 100
    selected = client.get(base + "/planned-entries?selection_only=true").json()["rows"]
    assert len(selected) == 105
    payload = {
        "rows": [{"id": r["id"], "version": r["version"]} for r in selected],
        "due_on": "2027-04-15",
    }
    path = base + "/planned-entry-dates"
    preview = client.post(path + "/preview", json=payload)
    assert preview.status_code == 200, preview.text
    assert preview.json()["editable"] == 105
    assert preview.json()["outstanding"] == "10500.00"
    assert (
        len(
            {
                r["due_on"]
                for r in client.get(base + "/planned-entries?page_size=500").json()["rows"]
            }
        )
        > 1
    )
    body = {**payload, "revision": preview.json()["revision"], "request_key": str(uuid4())}
    assert client.post(path, json=body).json()["updated"] == 105
    assert client.post(path, json=body).json()["repeated"]
    records = client.get(base + "/planned-entries?page_size=500").json()["rows"]
    assert len({r["due_on"] for r in records}) > 1
    assert {r["revised_on"] for r in records} == {"2027-04-15"}
    assert all(r["follow_up_count"] == 1 for r in records)
    assert all(r["version"] == 2 and r["expected_amount"] == "100.00" for r in records)
    assert (
        conn.scalar(
            text(
                "SELECT count(*) FROM audit_events WHERE organization_id=:org AND action='revise_expected_date'"
            ),
            {"org": base.split("/")[2]},
        )
        == 105
    )
    assert client.post(path, json={**body, "due_on": "2028-01-01"}).status_code == 409


def test_paid_records_are_preserved_partial_date_changes_and_stale_previews_fail(statements):
    client, _, base, _ = statements
    movements = imported(client, base)
    credit = next(r for r in movements if r["direction"] == "CREDIT")
    new_plan(client, base, amount="200.00", description="Parcial sintético")
    plan = client.get(base + "/planned-entries").json()["rows"][0]
    assert link(client, base, plan, credit).status_code == 200
    new_plan(client, base, description="Cancelado sintético")
    rows = client.get(base + "/planned-entries").json()["rows"]
    cancelled = next(r for r in rows if r["description"] == "Cancelado sintético")
    assert (
        client.post(
            base + "/planned-entries/" + cancelled["id"] + "/cancel",
            json={"expected_version": cancelled["version"]},
        ).status_code
        == 200
    )
    selected = client.get(base + "/planned-entries?selection_only=true").json()["rows"]
    payload = {
        "rows": [{"id": r["id"], "version": r["version"]} for r in selected],
        "due_on": "2027-03-02",
    }
    path = base + "/planned-entry-dates"
    preview = client.post(path + "/preview", json=payload).json()
    assert (preview["editable"], preview["unchanged"]) == (1, 1)
    bad = deepcopy(payload)
    bad["rows"][0]["version"] += 1
    assert client.post(path + "/preview", json=bad).status_code == 409
    assert (
        client.post(
            path, json={**payload, "revision": "0" * 64, "request_key": str(uuid4())}
        ).status_code
        == 409
    )
    assert (
        client.post(
            path, json={**payload, "revision": preview["revision"], "request_key": str(uuid4())}
        ).status_code
        == 200
    )
    rows = client.get(base + "/planned-entries").json()["rows"]
    partial = next(r for r in rows if r["id"] == plan["id"])
    assert (partial["revised_on"], partial["paid"], partial["outstanding"]) == (
        "2027-03-02",
        "100.00",
        "100.00",
    )
    assert partial["due_on"] == plan["due_on"]
    assert next(r for r in rows if r["id"] == cancelled["id"])["due_on"] == cancelled["due_on"]


def test_foreign_selection_and_changed_cash_schedule_are_rejected(statements):
    client, conn, base, _ = statements
    new_plan(client, base)
    row = client.get(base + "/planned-entries").json()["rows"][0]
    payload = {"rows": [{"id": row["id"], "version": row["version"]}], "due_on": "2027-05-01"}
    path = base + "/planned-entry-dates"
    preview = client.post(path + "/preview", json=payload).json()
    other = client.post("/organizations", json={"name": "Outra seleção sintética"}).json()
    assert (
        client.post(
            "/organizations/" + other["id"] + "/planned-entry-dates/preview", json=payload
        ).status_code
        == 409
    )
    org = base.split("/")[2]
    actor = conn.scalar(text("SELECT id FROM users ORDER BY id LIMIT 1"))
    conn.execute(
        text(
            "INSERT INTO cash_entry_dates(organization_id,entry_id,expected_on,reason,request_key,payload_hash,actor_id) VALUES(:org,:entry,'2027-04-01','Programação sintética',:key,'synthetic',:actor)"
        ),
        {"org": org, "entry": row["id"], "key": uuid4(), "actor": actor},
    )
    assert (
        client.post(
            path, json={**payload, "revision": preview["revision"], "request_key": str(uuid4())}
        ).status_code
        == 409
    )
    preview = client.post(path + "/preview", json=payload).json()
    assert (
        client.post(
            path, json={**payload, "revision": preview["revision"], "request_key": str(uuid4())}
        ).status_code
        == 200
    )
    assert (
        str(
            conn.scalar(
                text(
                    "SELECT expected_on FROM cash_entry_dates WHERE entry_id=:id ORDER BY created_at DESC,id DESC LIMIT 1"
                ),
                {"id": row["id"]},
            )
        )
        == "2027-05-01"
    )
