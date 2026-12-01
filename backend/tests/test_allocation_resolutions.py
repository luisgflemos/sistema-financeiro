import base64
from decimal import Decimal
from uuid import uuid4

import pytest
from sqlalchemy import text
from test_allocation_rules import save_rule, setup
from test_statements import statements as statement_fixture  # noqa: F401


@pytest.fixture
def statements(statement_fixture):  # noqa: F811
    return statement_fixture


def seed(client, base, records):
    csv = "AGENCIA;0001;CONTA;123456\n;;;;\nData;Histórico;Documento;Valor (R$);Saldo (R$)\n"
    csv += "".join(f"15/01/2026;{name};{name};-{amount};\n" for name, amount, _ in records)
    file = {
        "file_name": "excecoes-sinteticas.csv",
        "content": base64.b64encode(csv.encode()).decode(),
    }
    preview = client.post(base + "/statements/preview", json={"files": [file]}).json()
    assert (
        client.post(
            base + "/statements/commit", json={"files": [file], "token": preview["token"]}
        ).status_code
        == 200
    )
    for row in client.get(base + "/transactions").json()["rows"]:
        match = next(
            (values for name, _, values in records if name == row["raw_description"]), None
        )
        if match:
            result = client.put(base + "/transactions/" + row["id"] + "/identification", json=match)
            assert result.status_code == 200, result.text


def preview(client, base, period):
    r = client.post(base + "/allocation-rules/preview", json=period)
    assert r.status_code == 200, r.text
    return r.json()


def apply_preview(client, base, period, p):
    command = {**period, "token": p["token"], "request_key": str(uuid4())}
    r = client.post(base + "/allocation-rules/apply", json=command)
    assert r.status_code == 200, r.text
    return command, r.json()


def test_current_month_is_explicit_and_frozen_without_changing_rule(statements):
    client, connection, base, tx, values, destinations, rule, period = setup(statements)
    rule = {**rule, "method": "BASIS", "basis_kind": "EXPENSE", "window": 6}
    saved = save_rule(client, base, rule)
    seed(
        client,
        base,
        [
            ("BASE A", 20, {**values, "cost_center_id": destinations[0]}),
            ("BASE B", 60, {**values, "cost_center_id": destinations[1]}),
        ],
    )
    p = preview(client, base, period)
    assert not p["ready"] and p["count"] == 0
    issue = p["blocked"][0]
    assert issue["current_month"]["available"]
    assert issue["current_month"]["basis"]["start"] == "2026-01-01"
    shares = {s["center_id"]: s["percentage"] for s in issue["current_month"]["shares"]}
    assert shares == {destinations[0]: "25", destinations[1]: "75"}
    decision = {"key": issue["key"], "method": "CURRENT_MONTH"}
    chosen = {**period, "resolutions": [decision]}
    q = preview(client, base, chosen)
    assert q["ready"] and not q["blocked"] and len(q["resolved"]) == 1
    part = q["resolved"][0]
    assert part["resolution"]["method"] == "CURRENT_MONTH"
    assert part["resolution"]["original_basis"]["end"] == "2025-12-31"
    assert sum(Decimal(s["amount"]) for s in part["shares"]) == Decimal(part["amount"])
    command, result = apply_preview(client, base, chosen, q)
    assert result["count"] == 1
    assert client.post(base + "/allocation-rules/apply", json=command).json()["repeated"]
    report = client.get(base + "/allocation-rules").json()
    assert report["rules"][0]["id"] == saved["id"] and report["rules"][0]["version"] == 1
    assert report["applications"][0]["snapshot"]["resolution"]["method"] == "CURRENT_MONTH"
    assert connection.scalar(
        text("SELECT amount FROM bank_transactions WHERE id=:id"), {"id": tx["id"]}
    ) == Decimal("30.00")
    bad = client.post(
        base + "/allocation-rules/preview",
        json={**period, "resolutions": [{"key": str(uuid4()), "method": "SKIP"}]},
    )
    assert bad.status_code == 422


def test_defer_applies_valid_parts_and_manual_exception_keeps_pending_origin(statements):
    client, _, base, _, values, destinations, rule, period = setup(statements)
    save_rule(client, base, {**rule, "method": "BASIS", "basis_kind": "REVENUE", "window": 3})
    cat = client.post(
        base + "/categories", json={"name": "Outra despesa sintética", "kind": "EXPENSE"}
    ).json()["id"]
    sub = client.post(
        base + "/subcategories", json={"name": "Outra sub sintética", "category_id": cat}
    ).json()["id"]
    other = {**values, "category_id": cat, "subcategory_id": sub}
    seed(client, base, [("OUTRA ORIGEM", 10, other)])
    save_rule(client, base, {**rule, "name": "Outra regra", "category_id": cat})
    p = preview(client, base, period)
    issue = p["blocked"][0]
    assert p["count"] == 1 and not issue["current_month"]["available"]
    invalid = client.post(
        base + "/allocation-rules/preview",
        json={**period, "resolutions": [{"key": issue["key"], "method": "CURRENT_MONTH"}]},
    )
    assert invalid.status_code == 422
    chosen = {**period, "resolutions": [{"key": issue["key"], "method": "SKIP"}]}
    q = preview(client, base, chosen)
    assert q["ready"] and q["blocked"][0]["deferred"]
    apply_preview(client, base, chosen, q)
    assert preview(client, base, period)["blocked"][0]["key"] == issue["key"]
    decision = {
        "key": issue["key"],
        "method": "CUSTOM",
        "explanation": "Exceção sintética acordada.",
        "targets": [
            {"center_id": destinations[0], "percentage": "60"},
            {"center_id": destinations[1], "percentage": "40"},
        ],
    }
    chosen = {**period, "resolutions": [decision]}
    q = preview(client, base, chosen)
    assert q["ready"] and q["resolved"][0]["resolution"]["explanation"] == decision["explanation"]
    apply_preview(client, base, chosen, q)
    assert not preview(client, base, period)["blocked"]
    malformed = {**decision, "targets": [{"center_id": str(uuid4()), "percentage": "100"}]}
    assert (
        client.post(
            base + "/allocation-rules/preview",
            json={**period, "replace_existing": True, "resolutions": [malformed]},
        ).status_code
        == 422
    )
    assert (
        client.post(
            base + "/allocation-rules/preview", json={**period, "resolutions": [decision, decision]}
        ).status_code
        == 422
    )
