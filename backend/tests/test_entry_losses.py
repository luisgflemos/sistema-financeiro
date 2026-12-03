import pytest
from sqlalchemy import text
from test_planning import link, new_plan
from test_statements import statements as statement_fixture  # noqa: F401
from test_transactions import imported


@pytest.fixture
def statements(statement_fixture):  # noqa: F811
    return statement_fixture


def test_losses_require_reason_preview_preserve_paid_and_skip_closed_occurrences(statements):
    client, connection, base, _ = statements
    rows, payload = new_plan(client, base, amount="200.00", frequency="MONTHLY", occurrences=3)
    dates = [row["due_on"] for row in rows]
    credits = [row for row in imported(client, base) if row["direction"] == "CREDIT"]
    assert link(client, base, rows[0], credits[0]).status_code == 200
    assert link(client, base, rows[2], credits[1]).status_code == 200
    last = client.get(base + "/planned-entries").json()["rows"][2]
    assert link(client, base, last, credits[2]).status_code == 200
    rows = client.get(base + "/planned-entries").json()["rows"]
    endpoint = base + "/planned-entries/" + rows[0]["id"]
    body = {
        "expected_version": rows[0]["version"],
        "scope": "following",
        "reason": "Cobrança encerrada após tentativas sintéticas documentadas",
    }
    assert (
        client.post(endpoint + "/loss-preview", json={**body, "reason": "   "}).status_code == 422
    )
    assert client.post(endpoint + "/loss", json=body).status_code == 409
    preview = client.post(endpoint + "/loss-preview", json=body).json()
    assert preview["count"] == 2 and preview["skipped"] == 1 and preview["amount"] == "300.00"
    assert client.get(base + "/planned-entries").json()["totals"]["receivable"] == "300.00"
    before_bank = connection.scalar(
        text(
            "SELECT count(*) FROM bank_transactions t JOIN bank_accounts a ON a.id=t.account_id WHERE a.organization_id=:org"
        ),
        {"org": base.split("/")[2]},
    )
    result = client.post(
        endpoint + "/loss", json={**body, "expected_revision": preview["revision"]}
    )
    assert result.status_code == 200, result.text
    after = client.get(base + "/planned-entries").json()
    assert [row["state"] for row in after["rows"]] == ["loss", "loss", "realized"]
    assert [row["loss_amount"] for row in after["rows"]] == ["100.00", "200.00", "0.00"]
    assert [row["paid"] for row in after["rows"]] == ["100.00", "0.00", "200.00"]
    assert [row["due_on"] for row in after["rows"]] == dates
    assert all(row["discount"] == row["surcharge"] == "0.00" for row in after["rows"])
    assert after["totals"]["receivable"] == "0.00" and after["totals"]["paid"] == "300.00"
    assert after["rows"][0]["loss_reason"] == body["reason"]
    assert client.get(base + "/planned-entries", params={"state": "loss"}).json()["total"] == 2
    flow = client.get(
        base + "/cash-flow",
        params={"as_of": "2026-12-01", "start": "2026-12-01", "end": "2027-04-30"},
    )
    assert flow.status_code == 200, flow.text
    assert flow.json()["totals"]["registered_credit"] == "0.00"
    assert (
        connection.scalar(
            text(
                "SELECT count(*) FROM bank_transactions t JOIN bank_accounts a ON a.id=t.account_id WHERE a.organization_id=:org"
            ),
            {"org": base.split("/")[2]},
        )
        == before_bank
    )
    reversal = client.post(base + "/planned-entries/links/" + credits[0]["id"] + "/reverse")
    assert reversal.status_code == 409 and "Reabra" in reversal.text
    reopened = client.post(
        endpoint + "/reopen-loss",
        json={
            "expected_version": after["rows"][0]["version"],
            "reason": "Cliente retomou negociação sintética",
        },
    )
    assert reopened.status_code == 200, reopened.text
    assert reopened.json()["state"] == "partial" and reopened.json()["outstanding"] == "100.00"
    assert client.get(base + "/planned-entries", params={"state": "loss"}).json()["total"] == 1
    assert (
        connection.scalar(
            text(
                "SELECT count(*) FROM audit_events WHERE organization_id=:org AND action='declare_loss'"
            ),
            {"org": base.split("/")[2]},
        )
        == 2
    )


def test_loss_preview_rejects_concurrent_changes_and_expense_titles(statements):
    client, _, base, _ = statements
    rows, payload = new_plan(client, base, frequency="MONTHLY", occurrences=2)
    endpoint = base + "/planned-entries/" + rows[0]["id"]
    body = {
        "expected_version": rows[0]["version"],
        "scope": "following",
        "reason": "Motivo sintético",
    }
    preview = client.post(endpoint + "/loss-preview", json=body).json()
    fields = {
        key: value
        for key, value in payload.items()
        if key not in ("request_key", "frequency", "occurrences")
    }
    changed = client.put(
        base + "/planned-entries/" + rows[1]["id"],
        json={
            **fields,
            "due_on": rows[1]["due_on"],
            "notes": "Revisado em outra sessão",
            "expected_version": rows[1]["version"],
        },
    )
    assert changed.status_code == 200, changed.text
    assert (
        client.post(
            endpoint + "/loss", json={**body, "expected_revision": preview["revision"]}
        ).status_code
        == 409
    )
    assert not any(
        row["state"] == "loss" for row in client.get(base + "/planned-entries").json()["rows"]
    )
    expense_rows, _ = new_plan(client, base, direction="DEBIT", description="Despesa sintética")
    expense = next(row for row in expense_rows if row["direction"] == "DEBIT")
    assert (
        client.post(
            base + "/planned-entries/" + expense["id"] + "/loss-preview",
            json={"expected_version": expense["version"], "reason": "Motivo sintético"},
        ).status_code
        == 422
    )
