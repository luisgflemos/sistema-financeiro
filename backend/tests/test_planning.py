from uuid import uuid4

import pytest
from sqlalchemy import text
from test_statements import statements as statement_fixture  # noqa: F401
from test_transactions import dimensions, imported

from app.planning import occurrence_date


@pytest.fixture
def statements(statement_fixture):  # noqa: F811
    return statement_fixture


def new_plan(client, base, amount="100.00", direction="CREDIT", **kwargs):
    fields = dimensions(client, base, kind="REVENUE" if direction == "CREDIT" else "EXPENSE")
    fields.pop("movement_kind")
    payload = {
        **fields,
        "request_key": str(uuid4()),
        "description": "Compromisso sintético",
        "due_on": "2027-01-31",
        "direction": direction,
        "expected_amount": amount,
        **kwargs,
    }
    response = client.post(base + "/planned-entries", json=payload)
    assert response.status_code == 201, response.text
    return client.get(base + "/planned-entries").json()["rows"], payload


def link(client, base, plan, movement, **kwargs):
    return client.post(
        base + "/planned-entries/" + plan["id"] + "/settle",
        json={
            "transaction_id": movement["id"],
            "expected_transaction_version": movement["version"],
            "expected_entry_version": plan["version"],
            **kwargs,
        },
    )


def test_estimated_value_defaults_false_recurs_filters_and_can_be_revised(statements):
    client, connection, base, _ = statements
    rows, exact = new_plan(client, base)
    assert rows[0]["estimated_value"] is False
    rows, estimated = new_plan(
        client,
        base,
        description="Provisão sintética",
        estimated_value=True,
        frequency="MONTHLY",
        occurrences=3,
    )
    found = client.get(base + "/planned-entries", params={"estimated_value": "true"}).json()
    assert found["total"] == 3
    assert found["totals"]["receivable"] == "300.00"
    assert all(row["estimated_value"] for row in found["rows"])
    correct = client.get(base + "/planned-entries", params={"estimated_value": "false"}).json()
    assert correct["total"] == 1 and correct["rows"][0]["description"] == exact["description"]
    row = found["rows"][0]
    fields = {
        k: estimated[k]
        for k in (
            "description",
            "due_on",
            "direction",
            "expected_amount",
            "category_id",
            "subcategory_id",
            "cost_center_id",
            "party_id",
        )
    }
    fields["due_on"] = row["due_on"]
    changed = client.put(
        base + "/planned-entries/" + row["id"],
        json={**fields, "estimated_value": False, "expected_version": row["version"]},
    )
    assert changed.status_code == 200, changed.text
    assert changed.json()["estimated_value"] is False
    assert (
        client.get(base + "/planned-entries", params={"estimated_value": "true"}).json()["total"]
        == 2
    )
    assert (
        client.get(base + "/planned-entries", params={"estimated_value": "false"}).json()["total"]
        == 2
    )
    assert client.post(base + "/planned-entries", json=estimated).json()["repeated"]


def test_recurring_edits_preview_changed_fields_versions_and_protect_settlements(statements):
    client, _, base, _ = statements
    rows, _ = new_plan(client, base, frequency="MONTHLY", occurrences=3)
    dates = [r["due_on"] for r in rows]

    def body(row, **changes):
        return {
            **{
                key: row[key]
                for key in (
                    "description",
                    "due_on",
                    "direction",
                    "expected_amount",
                    "estimated_value",
                    "account_id",
                    "category_id",
                    "subcategory_id",
                    "cost_center_id",
                    "party_id",
                    "notes",
                )
            },
            "expected_version": row["version"],
            **changes,
        }

    endpoint = base + "/planned-entries/" + rows[0]["id"]
    request = body(rows[0], estimated_value=True, scope="following")
    preview = client.post(endpoint + "/edit-preview", json=request).json()
    assert preview["count"] == 3 and preview["changed_fields"] == ["estimated_value"]
    assert client.put(endpoint, json=request).status_code == 422
    second_url = base + "/planned-entries/" + rows[1]["id"]
    individual = client.put(
        second_url, json=body(rows[1], notes="Nota individual sintética")
    ).json()
    assert (
        client.put(endpoint, json={**request, "expected_revision": preview["revision"]}).status_code
        == 409
    )
    assert not any(
        r["estimated_value"] for r in client.get(base + "/planned-entries").json()["rows"]
    )
    preview = client.post(endpoint + "/edit-preview", json=request).json()
    result = client.put(endpoint, json={**request, "expected_revision": preview["revision"]})
    assert result.status_code == 200, result.text
    assert result.json()["updated"] == 3
    rows = client.get(base + "/planned-entries").json()["rows"]
    assert all(r["estimated_value"] for r in rows)
    assert [r["due_on"] for r in rows] == dates
    assert rows[1]["notes"] == individual["notes"]
    assert rows[0]["notes"] is None and rows[2]["notes"] is None
    changed = client.put(second_url, json=body(rows[1], estimated_value=False)).json()
    assert changed["estimated_value"] is False
    request = body(changed, expected_amount="200.00", scope="following")
    preview = client.post(second_url + "/edit-preview", json=request).json()
    assert preview["count"] == 2 and preview["changed_fields"] == ["expected_amount"]
    assert (
        client.put(
            second_url, json={**request, "expected_revision": preview["revision"]}
        ).status_code
        == 200
    )
    rows = client.get(base + "/planned-entries").json()["rows"]
    assert [r["expected_amount"] for r in rows] == ["100.00", "200.00", "200.00"]
    assert [r["estimated_value"] for r in rows] == [True, False, True]
    movements = imported(client, base)
    assert (
        link(client, base, rows[2], movements[0], finish=True, confirm_difference=True).status_code
        == 200
    )
    request = body(rows[0], estimated_value=False, scope="following")
    preview = client.post(endpoint + "/edit-preview", json=request).json()
    assert preview["blocked"] == 1
    assert (
        client.put(endpoint, json={**request, "expected_revision": preview["revision"]}).status_code
        == 409
    )
    assert client.get(base + "/planned-entries").json()["rows"][0]["estimated_value"] is True


def test_recurring_plans_are_idempotent_and_do_not_create_bank_movements(statements):
    client, connection, base, _ = statements
    rows, payload = new_plan(client, base, frequency="MONTHLY", occurrences=3)
    assert [row["due_on"] for row in rows] == ["2027-01-31", "2027-02-28", "2027-03-31"]
    assert [row["occurrence"] for row in rows] == [1, 2, 3]
    assert client.post(base + "/planned-entries", json=payload).json()["repeated"]
    assert client.get(base + "/planned-entries").json()["total"] == 3
    assert (
        client.post(
            base + "/planned-entries", json={**payload, "expected_amount": "200.00"}
        ).status_code
        == 409
    )
    assert (
        connection.scalar(
            text(
                "SELECT count(*) FROM bank_transactions t JOIN bank_accounts a ON a.id=t.account_id WHERE a.organization_id=:org"
            ),
            {"org": base.split("/")[2]},
        )
        == 0
    )
    assert client.get(base + "/planned-entries").json()["totals"]["receivable"] == "300.00"


def test_partial_settlement_reversal_and_direct_identification_guard(statements):
    client, _, base, _ = statements
    movements = imported(client, base)
    credit = next(row for row in movements if row["direction"] == "CREDIT")
    plans, _ = new_plan(client, base, amount="200.00")
    plan = plans[0]
    response = link(client, base, plan, credit)
    assert response.status_code == 200, response.text
    entry = response.json()["entry"]
    assert (entry["state"], entry["paid"], entry["outstanding"]) == ("partial", "100.00", "100.00")
    assert link(client, base, plan, credit).json()["repeated"]
    fields = dimensions(client, base)
    assert (
        client.put(
            base + "/transactions/" + credit["id"] + "/identification",
            json={**fields, "expected_version": 1},
        ).status_code
        == 409
    )
    assert (
        client.post(
            base + "/planned-entries/links/" + credit["id"] + "/reverse", json={}
        ).status_code
        == 200
    )
    updated = client.get(base + "/planned-entries").json()["rows"][0]
    assert (updated["state"], updated["paid"], updated["outstanding"]) == ("open", "0.00", "200.00")
    history = client.get(base + "/planned-entries/" + plan["id"] + "/settlements").json()
    assert history[0]["reversed"]
    assert client.get(base + "/transactions?state=all").json()["total"] == 4


def test_difference_requires_confirmation_and_preserves_expected(statements):
    client, _, base, _ = statements
    credit = next(row for row in imported(client, base) if row["direction"] == "CREDIT")
    plans, _ = new_plan(client, base, amount="80.00")
    assert link(client, base, plans[0], credit).status_code == 422
    response = link(client, base, plans[0], credit, confirm_difference=True)
    assert response.status_code == 200, response.text
    row = response.json()["entry"]
    assert (
        row["expected_amount"],
        row["paid"],
        row["difference"],
        row["outstanding"],
        row["state"],
    ) == ("80.00", "100.00", "20.00", "0.00", "realized")


def test_finish_short_payment_requires_confirmation(statements):
    client, _, base, _ = statements
    credit = next(row for row in imported(client, base) if row["direction"] == "CREDIT")
    plans, _ = new_plan(client, base, amount="120.00")
    assert link(client, base, plans[0], credit, finish=True).status_code == 422
    row = link(client, base, plans[0], credit, finish=True, confirm_difference=True).json()["entry"]
    assert (row["state"], row["difference"], row["outstanding"]) == ("realized", "-20.00", "0.00")


def test_matching_direction_organization_account_and_versions_are_required(statements):
    client, _, base, accounts = statements
    credit = next(row for row in imported(client, base) if row["direction"] == "CREDIT")
    plans, _ = new_plan(client, base, direction="DEBIT")
    assert link(client, base, plans[0], credit).status_code == 422
    plans, _ = new_plan(client, base, account_id=accounts[1])
    plan = next(row for row in plans if row["account_id"] == accounts[1])
    assert link(client, base, plan, credit).status_code == 422
    assert link(client, base, plan, credit, expected_entry_version=100).status_code == 409
    other = client.post("/organizations", json={"name": "Outra sintética"}).json()["id"]
    assert (
        client.get(
            f"/organizations/{other}/planned-entries/" + plan["id"] + "/settlements"
        ).status_code
        == 404
    )
    assert (
        client.get(f"/organizations/{other}/planned-entries/links/" + credit["id"]).status_code
        == 404
    )


def test_edit_cancel_and_decimal_validation(statements):
    client, _, base, _ = statements
    plans, payload = new_plan(client, base)
    plan = plans[0]
    editing = {
        key: value
        for key, value in payload.items()
        if key not in ("request_key", "frequency", "occurrences")
    }
    assert (
        client.put(
            base + "/planned-entries/" + plan["id"],
            json={**editing, "description": "Editado", "expected_version": 1},
        ).status_code
        == 200
    )
    assert (
        client.post(
            base + "/planned-entries/" + plan["id"] + "/cancel", json={"expected_version": 1}
        ).status_code
        == 409
    )
    assert (
        client.post(
            base + "/planned-entries/" + plan["id"] + "/cancel", json={"expected_version": 2}
        ).json()["state"]
        == "cancelled"
    )
    assert client.get(base + "/planned-entries").json()["totals"]["receivable"] == "0.00"
    for amount in ("0", "-1", "10.001"):
        assert (
            client.post(
                base + "/planned-entries",
                json={**payload, "request_key": str(uuid4()), "expected_amount": amount},
            ).status_code
            == 422
        )


def test_annual_leap_day_uses_original_anchor():
    from datetime import date

    assert occurrence_date(date(2028, 2, 29), "YEARLY", 1) == date(2029, 2, 28)
    assert occurrence_date(date(2028, 2, 29), "YEARLY", 4) == date(2032, 2, 29)


def test_partial_title_edit_preserves_settlements_and_next_recurring_occurrences(statements):
    client, connection, base, _ = statements
    credits = [r for r in imported(client, base) if r["direction"] == "CREDIT"]
    plans, payload = new_plan(client, base, amount="200.00", frequency="MONTHLY", occurrences=3)
    current = link(client, base, plans[0], credits[0]).json()["entry"]
    assert current["state"] == "partial"
    before = (
        connection.execute(text("SELECT * FROM entry_settlements ORDER BY id")).mappings().all()
    )
    identifications = (
        connection.execute(text("SELECT * FROM transaction_identifications ORDER BY id"))
        .mappings()
        .all()
    )
    group = client.post(base + "/cost-center-groups", json={"name": "Grupo futuro"}).json()
    body = {
        key: value
        for key, value in payload.items()
        if key not in ("request_key", "frequency", "occurrences")
    }
    body.update(
        description="Título revisado",
        cost_center_id=None,
        cost_center_group_id=group["id"],
        expected_version=current["version"],
    )
    endpoint = base + "/planned-entries/" + current["id"]
    rejected = client.put(endpoint, json={**body, "expected_amount": "99.99"})
    assert rejected.status_code == 409, rejected.text
    response = client.put(endpoint, json=body)
    assert response.status_code == 200, response.text
    edited = response.json()
    assert edited["paid"] == "100.00" and edited["outstanding"] == "100.00"
    assert edited["cost_center_group_id"] == group["id"] and edited["cost_center_id"] is None
    assert (
        connection.execute(text("SELECT * FROM entry_settlements ORDER BY id")).mappings().all()
        == before
    )
    assert (
        connection.execute(text("SELECT * FROM transaction_identifications ORDER BY id"))
        .mappings()
        .all()
        == identifications
    )
    request = {
        **body,
        "expected_version": edited["version"],
        "scope": "following",
        "notes": "Revisão para próximas parcelas",
    }
    preview = client.post(endpoint + "/edit-preview", json=request)
    assert preview.status_code == 200, preview.text
    assert preview.json()["blocked"] == 0 and preview.json()["count"] == 3
    result = client.put(endpoint, json={**request, "expected_revision": preview.json()["revision"]})
    assert result.status_code == 200, result.text
    entries = client.get(base + "/planned-entries").json()["rows"]
    assert all(row["notes"] == "Revisão para próximas parcelas" for row in entries)
    assert (
        connection.execute(text("SELECT * FROM entry_settlements ORDER BY id")).mappings().all()
        == before
    )
    assert (
        connection.execute(text("SELECT * FROM transaction_identifications ORDER BY id"))
        .mappings()
        .all()
        == identifications
    )


def test_partial_title_cannot_change_nature_or_reduce_liquidated_principal():
    from app.planning import edit_block_reason

    row = {
        "state": "partial",
        "direction": "CREDIT",
        "paid": "110.00",
        "discount": "5.00",
        "surcharge": "10.00",
        "expected_amount": "200.00",
    }
    assert edit_block_reason(row, {"expected_amount": "104.99"})
    assert edit_block_reason(row, {"expected_amount": "105.00"}) is None
    assert edit_block_reason(row, {"direction": "DEBIT"})
    assert edit_block_reason(row, {"description": "Nova descrição"}) is None
