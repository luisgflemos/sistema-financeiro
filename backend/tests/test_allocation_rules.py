from datetime import date
from decimal import Decimal
from uuid import uuid4

import pytest
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError
from test_dre import member, source
from test_statements import statements as statement_fixture  # noqa: F401
from test_transactions import dimensions, imported

from app.allocation_rules import Rule, distribute, window_bounds
from app.dre import Layout, matrix


def test_rounding_equal_custom_and_zero_basis():
    shares = distribute(Decimal("10.00"), {"c": Decimal(1), "b": Decimal(1), "a": Decimal(1)})
    assert [s["amount"] for s in shares] == ["3.34", "3.33", "3.33"]
    shares = distribute(Decimal(".01"), {"a": Decimal(1), "b": Decimal(99)})
    assert [s["amount"] for s in shares] == ["0.00", "0.01"]
    with pytest.raises(ValueError, match="zerada"):
        distribute(Decimal(10), {"a": Decimal(0)})
    assert window_bounds(date(2026, 12, 15), 3) == (date(2026, 9, 1), date(2026, 11, 30))
    assert window_bounds(date(2024, 3, 1), 1) == (date(2024, 2, 1), date(2024, 2, 29))


def test_custom_rule_requires_explanation_and_exact_percentages():
    config = dict(
        name="Critério sintético",
        source_center_id=uuid4(),
        category_id=uuid4(),
        method="CUSTOM",
        targets=[dict(center_id=uuid4(), percentage="99.99")],
    )
    with pytest.raises(ValueError, match="100%"):
        Rule(**config)
    config["targets"][0]["percentage"] = "100"
    with pytest.raises(ValueError, match="Explique"):
        Rule(**config)


def test_dre_rateio_is_last_and_totals_do_not_duplicate_facts():
    data = source()
    data["rows"][3]["is_rateio"] = True
    layout = Layout(
        rows=[
            member("p", "category", "payroll"),
            {
                "id": "total",
                "kind": "total",
                "label": "Total",
                "refs": ["p", "p/subcategory:rateio:payroll"],
            },
        ],
        columns=[{"id": "year", "kind": "field", "label": "Ano", "dimension": "year"}],
    )
    result = matrix(data, layout)
    children = result["rows"][0]["children"]
    assert [c["label"] for c in children] == ["Despesas oriundas de rateio"]
    assert children[0]["children"][0]["label"] == "Salários"
    assert children[-1]["is_rateio"]
    empty = source()
    empty["rateio_categories"] = ["payroll"]
    empty["rows"] = []
    empty_layout = Layout.model_validate(
        {**layout.model_dump(), "columns": [member("y", "year", "2026")]}
    )
    empty_result = matrix(empty, empty_layout)
    assert empty_result["rows"][0]["children"] == []
    assert empty_result["values"]["p/subcategory:rateio:payroll"]["y"] == "0.00"
    assert empty_result["values"]["total"]["y"] == "0.00"
    assert result["values"]["total"]["year:2026"] == "-20.00"


@pytest.fixture
def statements(statement_fixture):  # noqa: F811
    return statement_fixture


def setup(statements):
    client, connection, base, _ = statements
    rows = imported(client, base)
    values = dimensions(client, base, "EXPENSE")
    destinations = [
        client.post(base + "/cost-centers", json={"name": "Destino sintético " + x}).json()["id"]
        for x in ("A", "B")
    ]
    tx = next(r for r in rows if r["direction"] == "DEBIT")
    identified = client.put(base + "/transactions/" + tx["id"] + "/identification", json=values)
    assert identified.status_code == 200, identified.text
    rule = dict(
        name="Divisão sintética",
        source_center_id=values["cost_center_id"],
        category_id=values["category_id"],
        method="EQUAL",
        targets=[dict(center_id=c) for c in destinations],
    )
    period = dict(start="2026-01-01", end="2026-01-31")
    return client, connection, base, tx, values, destinations, rule, period


def save_rule(client, base, rule):
    response = client.post(base + "/allocation-rules", json=rule)
    assert response.status_code == 200, response.text
    return response.json()


def apply(client, base, period):
    preview = client.post(base + "/allocation-rules/preview", json=period)
    assert preview.status_code == 200, preview.text
    data = preview.json()
    assert data["ready"], data
    command = {**period, "token": data["token"], "request_key": str(uuid4())}
    response = client.post(base + "/allocation-rules/apply", json=command)
    assert response.status_code == 200, response.text
    return data, command, response.json()


def test_historical_allocation_snapshots_idempotence_reversal_and_dre(statements):
    client, connection, base, tx, values, destinations, rule, period = setup(statements)
    saved = save_rule(client, base, rule)
    preview, command, result = apply(client, base, period)
    assert result["count"] == 1 and set(preview["destinations"]) == set(destinations)
    assert sorted(Decimal(v) for v in preview["destinations"].values()) == [
        Decimal(-15),
        Decimal(-15),
    ]
    assert client.post(base + "/allocation-rules/apply", json=command).json()["repeated"]
    original = connection.execute(
        text("SELECT amount,raw_description FROM bank_transactions WHERE id=:id"), {"id": tx["id"]}
    ).one()
    assert original.amount == Decimal(30)
    assert client.get(base + "/transactions?state=all").json()["total"] == 4
    # History remains searchable by both the original source and actual destinations.
    for center in [values["cost_center_id"], *destinations]:
        filtered = client.get(
            base + "/transactions",
            params={"state": "all", "cost_center_id": center, "query": tx["raw_description"]},
        ).json()
        assert filtered["total"] == 1 and filtered["rows"][0]["id"] == tx["id"]
        selected = client.get(
            base + "/transactions",
            params={
                "state": "all",
                "cost_center_id": center,
                "query": tx["raw_description"],
                "selection_only": True,
            },
        ).json()
        assert selected["ids"] == [tx["id"]]

    details = client.get(base + "/allocation-rules/transactions/" + tx["id"])
    assert details.status_code == 200, details.text
    details = details.json()
    assert details["allocated_amount"] == "30.00" and details["remaining_amount"] == "0.00"
    assert isinstance(details["applications"][0]["amount"], str)
    assert details["applications"][0]["subcategory_id"] == values["subcategory_id"]
    assert sum(
        Decimal(share["amount"]) for share in details["applications"][0]["shares"]
    ) == Decimal("30.00")
    assert (
        client.get(
            "/organizations/" + str(uuid4()) + "/allocation-rules/transactions/" + tx["id"]
        ).status_code
        == 404
    )
    assert (
        client.get(
            base + "/transactions", params={"state": "all", "query": tx["raw_description"]}
        ).json()["rows"][0]["rateio_count"]
        == 1
    )
    report = client.get(base + "/financial-monitor", params=period).json()
    allocated = [r for r in report["rows"] if r.get("is_rateio")]
    from app.history_context import load_history, load_projection_history

    complete_history = load_history(connection, base.split("/")[2])
    projection_history = load_projection_history(connection, base.split("/")[2])
    fields = sorted(set(projection_history[0]) - {"amount", "record_count"})
    expected_projection = {}
    for row in complete_history:
        key = tuple(row[field] for field in fields)
        amount, count = expected_projection.get(key, (Decimal(0), 0))
        expected_projection[key] = (amount + row["amount"], count + 1)
    assert {
        tuple(row[field] for field in fields): (row["amount"], row["record_count"])
        for row in projection_history
    } == expected_projection

    assert len(allocated) == 2
    assert sum(Decimal(v) for r in allocated for v in r["months"].values()) == Decimal(-30)
    layout = dict(
        rows=[member("expense", "category", values["category_id"])],
        columns=[{"id": "centers", "kind": "field", "label": "Centros", "dimension": "center"}],
        start=period["start"],
        end=period["end"],
    )
    dre = client.post(base + "/dre/preview", json=layout)
    assert dre.status_code == 200, dre.text
    assert dre.json()["rows"][0]["children"][-1]["is_rateio"]
    updated = {
        **rule,
        "id": saved["id"],
        "expected_version": 1,
        "method": "CUSTOM",
        "explanation": "Critério manual sintético",
        "targets": [
            {"center_id": destinations[0], "percentage": "100"},
            {"center_id": destinations[1], "percentage": "0"},
        ],
    }
    save_rule(client, base, updated)
    listing = client.get(base + "/allocation-rules").json()
    application = listing["applications"][0]
    assert application["snapshot"]["rule"]["method"] == "EQUAL"
    assert len(application["shares"]) == 2
    assert client.post(base + "/allocation-rules/preview", json=period).json()["skipped"] == 1
    replacement, _, _ = apply(client, base, {**period, "replace_existing": True})
    assert sum(Decimal(v) for v in replacement["destinations"].values()) == Decimal(-30)
    listing = client.get(base + "/allocation-rules").json()
    latest = listing["applications"][0]
    with pytest.raises(DBAPIError), connection.begin_nested():
        connection.execute(
            text("UPDATE allocation_applications SET amount=1 WHERE id=:id"), {"id": latest["id"]}
        )
    response = client.post(
        base + "/allocation-rules/applications/" + latest["id"] + "/reverse",
        json={"reason": "Revisão sintética"},
    )
    assert response.status_code == 200, response.text
    current = client.get(base + "/allocation-rules/transactions/" + tx["id"]).json()
    assert current["applications"] == [] and current["allocated_amount"] == "0.00"
    assert (
        client.get(
            base + "/transactions", params={"state": "all", "query": tx["raw_description"]}
        ).json()["rows"][0]["rateio_count"]
        == 0
    )
    amounts = connection.execute(
        text(
            "SELECT cost_center_id,allocated_amount FROM managerial_identifications WHERE transaction_id=:tx"
        ),
        {"tx": tx["id"]},
    ).all()
    assert (
        len(amounts) == 1
        and str(amounts[0].cost_center_id) == values["cost_center_id"]
        and amounts[0].allocated_amount is None
    )


def test_overlapping_rule_is_rejected_and_edit_invalidates_preview(statements):
    client, _, base, _, values, destinations, rule, period = setup(statements)
    saved = save_rule(client, base, rule)
    first = client.post(base + "/allocation-rules/preview", json=period).json()
    conflict = client.post(
        base + "/allocation-rules", json={**rule, "subcategory_id": values["subcategory_id"]}
    )
    assert conflict.status_code == 409
    specific = save_rule(
        client,
        base,
        {
            **rule,
            "id": saved["id"],
            "expected_version": saved["version"],
            "name": "Subclasse específica",
            "subcategory_id": values["subcategory_id"],
            "targets": [dict(center_id=destinations[1])],
        },
    )
    stale = client.post(
        base + "/allocation-rules/apply",
        json={**period, "token": first["token"], "request_key": str(uuid4())},
    )
    assert stale.status_code == 409
    assert (
        client.post(
            base + "/allocation-rules/preview", json={**period, "rule_id": saved["id"]}
        ).json()["count"]
        == 1
    )
    result, _, _ = apply(client, base, {**period, "rule_id": specific["id"]})
    assert result["destinations"] == {destinations[1]: "-30.00"}


def test_zero_basis_never_falls_back_and_org_scope_is_enforced(statements):
    client, connection, base, _, _, _, rule, period = setup(statements)
    save_rule(client, base, {**rule, "method": "BASIS", "basis_kind": "EXPENSE", "window": 1})
    preview = client.post(base + "/allocation-rules/preview", json=period).json()
    assert not preview["ready"] and len(preview["blocked"]) == 1
    assert (
        connection.scalar(
            text("SELECT count(*) FROM allocation_applications WHERE organization_id=:org"),
            {"org": base.split("/")[2]},
        )
        == 0
    )
    other = client.post("/organizations", json={"name": "Outra organização para rateio"}).json()[
        "id"
    ]
    assert client.post(f"/organizations/{other}/allocation-rules", json=rule).status_code == 422
    assert not client.get(f"/organizations/{other}/allocation-rules").json()["rules"]


def test_future_operator_confirmation_applies_rule_without_auto_approval(statements):
    client, connection, base, tx, values, destinations, rule, _ = setup(statements)
    save_rule(client, base, rule)
    # Merely saving the rule never changes the existing transaction.
    assert (
        connection.scalar(
            text("SELECT count(*) FROM allocation_applications WHERE organization_id=:org"),
            {"org": base.split("/")[2]},
        )
        == 0
    )
    response = client.put(
        base + "/transactions/" + tx["id"] + "/identification",
        json={**values, "expected_version": 1},
    )
    assert response.status_code == 200, response.text
    rows = connection.execute(
        text(
            "SELECT cost_center_id,allocated_amount FROM managerial_identifications WHERE transaction_id=:tx"
        ),
        {"tx": tx["id"]},
    ).all()
    assert {str(r.cost_center_id) for r in rows} == set(destinations)
    assert sum(r.allocated_amount for r in rows) == Decimal(30)


def test_expense_basis_selected_subclass_and_snapshots_do_not_feed_back(statements):
    import base64

    client, _, base, _, _, destinations, rule, period = setup(statements)
    csv = "AGENCIA;0001;CONTA;123456\n;;;;\nData;Histórico;Documento;Valor (R$);Saldo (R$)\n21/12/2025;BASE B SINTETICA;BB;-30;\n20/12/2025;BASE A SINTETICA;BA;-10;\n"
    file = dict(file_name="base-sintetica.csv", content=base64.b64encode(csv.encode()).decode())
    pre = client.post(base + "/statements/preview", json={"files": [file]}).json()
    assert (
        client.post(
            base + "/statements/commit", json={"files": [file], "token": pre["token"]}
        ).status_code
        == 200
    )
    values = dimensions(client, base, "EXPENSE")
    for row in client.get(base + "/transactions").json()["rows"]:
        if row["raw_description"].startswith("BASE "):
            center = destinations[0] if "BASE A" in row["raw_description"] else destinations[1]
            response = client.put(
                base + "/transactions/" + row["id"] + "/identification",
                json={**values, "cost_center_id": center},
            )
            assert response.status_code == 200, response.text
    saved = save_rule(
        client, base, {**rule, "method": "BASIS", "basis_kind": "EXPENSE", "window": 1}
    )
    preview, _, _ = apply(client, base, period)
    assert preview["destinations"] == {destinations[0]: "-7.50", destinations[1]: "-22.50"}
    basis = preview["examples"][0]["basis"]
    assert (basis["start"], basis["end"]) == ("2025-12-01", "2025-12-31")
    save_rule(
        client,
        base,
        {
            **rule,
            "id": saved["id"],
            "expected_version": 1,
            "method": "BASIS",
            "basis_kind": "SELECTED",
            "basis_subcategories": [values["subcategory_id"]],
            "window": 1,
        },
    )
    repeated = client.post(
        base + "/allocation-rules/preview", json={**period, "replace_existing": True}
    ).json()
    assert repeated["destinations"] == preview["destinations"]


def test_receipt_distributions_are_not_multiplied_by_cost_allocations(statements):
    from test_receipt_distribution import setup as receipt_setup

    client, connection, base, _ = statements
    tx, path, payload = receipt_setup(client, base)
    fields = payload["rows"][0]
    # The criterion can only target a classification already observed at its origin.
    other = next(
        r
        for r in client.get(base + "/transactions").json()["rows"]
        if r["direction"] == "CREDIT" and r["id"] != tx["id"]
    )
    identified = client.put(
        base + "/transactions/" + other["id"] + "/identification",
        json={k: v for k, v in fields.items() if k.endswith("_id")},
    )
    assert identified.status_code == 200, identified.text
    destinations = [
        client.post(base + "/cost-centers", json={"name": "Loja sintética " + x}).json()["id"]
        for x in ("A", "B")
    ]
    save_rule(
        client,
        base,
        dict(
            name="Receita compartilhada sintética",
            category_id=fields["category_id"],
            source_center_id=fields["cost_center_id"],
            method="EQUAL",
            targets=[dict(center_id=c) for c in destinations],
        ),
    )
    payload["rows"] = [{**fields, "amount": "60.00"}, {**fields, "amount": "40.00"}]
    result = client.post(path, json=payload)
    assert result.status_code == 200, result.text
    shares = (
        connection.execute(
            text(
                "SELECT allocated_amount FROM managerial_identifications WHERE transaction_id=:tx"
            ),
            {"tx": tx["id"]},
        )
        .scalars()
        .all()
    )
    assert len(shares) == 4 and sum(shares) == Decimal(100)
    assert client.get(base + "/financial-monitor").json()["totals"]["credit"] == "200.00"
    assert client.get(base + "/transactions?state=all").json()["total"] == 4
