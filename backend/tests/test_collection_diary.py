import importlib.util
from pathlib import Path
from uuid import uuid4

import pytest
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError
from test_planning import new_plan
from test_statements import statements as statement_fixture  # noqa: F401

from app.planning import audit


@pytest.fixture
def statements(statement_fixture):  # noqa: F811
    return statement_fixture


def test_contacts_preserve_original_use_last_record_not_max_date_and_are_idempotent(statements):
    client, connection, base, _ = statements
    rows, original = new_plan(client, base)
    record = rows[0]
    path = base + "/planned-entries/" + record["id"] + "/collection-diary"
    assert record["revised_on"] is None and record["expected_on"] == record["due_on"]
    body = {
        "expected_on": "2027-03-10",
        "summary": "Cliente informou nova programação.",
        "expected_version": record["version"],
        "request_key": str(uuid4()),
    }
    saved = client.post(path, json=body)
    assert saved.status_code == 201, saved.text
    assert client.post(path, json=body).json()["repeated"]
    assert client.post(path, json={**body, "summary": "Outro contato"}).status_code == 409
    assert client.post(path, json={**body, "request_key": str(uuid4())}).status_code == 409
    updated = saved.json()["entry"]
    second = {
        **body,
        "expected_on": "2027-02-05",
        "summary": "Antecipou o recebimento.",
        "expected_version": updated["version"],
        "request_key": str(uuid4()),
    }
    assert client.post(path, json=second).status_code == 201
    diary = client.get(path).json()
    assert diary["entry"]["due_on"] == original["due_on"]
    assert diary["entry"]["revised_on"] == diary["entry"]["expected_on"] == "2027-02-05"
    assert diary["entry"]["follow_up_count"] == 2
    assert [r["expected_on"] for r in diary["rows"]] == ["2027-02-05", "2027-03-10"]
    assert all(r["operator_name"] and r["created_at"] for r in diary["rows"])
    assert diary["rows"][0]["summary"] == second["summary"]
    changed = {
        k: v for k, v in original.items() if k not in ("request_key", "frequency", "occurrences")
    }
    changed.update(due_on="2027-05-01", expected_version=diary["entry"]["version"])
    assert client.put(base + "/planned-entries/" + record["id"], json=changed).status_code == 422
    with pytest.raises(DBAPIError), connection.begin_nested():
        connection.execute(
            text("UPDATE planned_entries SET due_on='2028-01-01' WHERE id=:id"),
            {"id": record["id"]},
        )
    with pytest.raises(DBAPIError), connection.begin_nested():
        connection.execute(
            text("DELETE FROM cash_entry_dates WHERE entry_id=:id"), {"id": record["id"]}
        )


def test_diary_is_organization_scoped_and_closed_titles_are_read_only(statements):
    client, _, base, _ = statements
    rows, _ = new_plan(client, base)
    record = rows[0]
    suffix = "/planned-entries/" + record["id"] + "/collection-diary"
    other = client.post("/organizations", json={"name": "Outra organização sintética"}).json()["id"]
    body = {
        "expected_on": "2027-03-10",
        "summary": "Contato sintético.",
        "expected_version": record["version"],
        "request_key": str(uuid4()),
    }
    assert client.get("/organizations/" + other + suffix).status_code == 404
    assert client.post("/organizations/" + other + suffix, json=body).status_code == 404
    assert (
        client.post(
            base + "/planned-entries/" + record["id"] + "/cancel",
            json={"expected_version": record["version"]},
        ).status_code
        == 200
    )
    current = client.get(base + suffix).json()
    assert current["rows"] == []
    assert (
        client.post(
            base + suffix, json={**body, "expected_version": current["entry"]["version"]}
        ).status_code
        == 409
    )


def test_migration_recovers_audited_original_and_converts_old_edit_once(statements, monkeypatch):
    client, connection, base, _ = statements
    rows, _ = new_plan(client, base)
    record = rows[0]
    connection.execute(text("DROP TRIGGER immutable_original_due_date ON planned_entries"))
    connection.execute(
        text("UPDATE planned_entries SET due_on='2027-02-20' WHERE id=:id"), {"id": record["id"]}
    )
    audit(
        connection,
        base.split("/")[2],
        "planned_entries",
        record["id"],
        "edit",
        old={"due_on": record["due_on"], "version": 1},
        new={"due_on": "2027-02-20"},
    )
    path = Path(__file__).parents[1] / "migrations/versions/0022_collection_diary.py"
    spec = importlib.util.spec_from_file_location("diary_migration", path)
    migration = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(migration)
    captured = []
    monkeypatch.setattr(migration.op, "execute", captured.append)
    migration.upgrade()
    sql = captured[0]
    recovery = sql[sql.index("-- Recover") : sql.index("CREATE FUNCTION")]
    connection.execute(text(recovery))
    connection.execute(text(recovery))
    diary = client.get(base + "/planned-entries/" + record["id"] + "/collection-diary").json()
    assert diary["entry"]["due_on"] == record["due_on"]
    assert diary["entry"]["revised_on"] == "2027-02-20"
    assert len(diary["rows"]) == 1 and diary["rows"][0]["source"] == "LEGACY"
