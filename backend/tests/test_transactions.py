import pytest
from sqlalchemy import text
from test_statements import source
from test_statements import statements as statement_fixture  # noqa: F401

from app import recognition


@pytest.fixture
def statements(statement_fixture):  # noqa: F811
    return statement_fixture


def imported(client, base):
    payload = {"files": [source()]}
    preview = client.post(base + "/statements/preview", json=payload).json()
    response = client.post(base + "/statements/commit", json={**payload, "token": preview["token"]})
    assert response.status_code == 200, response.text
    return client.get(base + "/transactions").json()["rows"]


def dimensions(client, base, kind="REVENUE"):
    party = client.post(
        base + "/parties",
        json={"display_name": "Cliente sintético", "type": "CUSTOMER"},
    ).json()
    category = client.post(
        base + "/categories", json={"name": "Classificação sintética " + kind, "kind": kind}
    ).json()
    sub = client.post(
        base + "/subcategories",
        json={"name": "Sub sintética", "category_id": category["id"]},
    ).json()
    center = client.post(base + "/cost-centers", json={"name": "Centro sintético"}).json()
    return {
        "party_id": party["id"],
        "category_id": category["id"],
        "subcategory_id": sub["id"],
        "cost_center_id": center["id"],
        "movement_kind": "NORMAL",
    }


def test_history_period_bounds_use_source_scope_and_ignore_future_dates(statements):
    import base64
    import io
    from datetime import date, timedelta

    from openpyxl import load_workbook

    client, connection, base, _ = statements
    rows = imported(client, base)
    expected = sorted(r["posted_on"] for r in rows)
    response = client.get(base + "/transactions/periods")
    assert response.status_code == 200, response.text
    assert response.json() == {"first": expected[0], "last": expected[-1]}
    other = client.post("/organizations", json={"name": "Histórico vazio sintético"}).json()["id"]
    assert client.get(f"/organizations/{other}/transactions/periods").json() == {
        "first": None,
        "last": None,
    }
    account = rows[0]["account_id"]
    assert (
        client.get(base + "/transactions/periods", params={"account_id": account}).json()
        == response.json()
    )
    future = source(single=True, name="data-futura-sintetica.xlsx")
    workbook = load_workbook(io.BytesIO(base64.b64decode(future["content"])))
    workbook.active["A4"] = (date.today() + timedelta(days=30)).strftime("%d/%m/%Y")
    output = io.BytesIO()
    workbook.save(output)
    future["content"] = base64.b64encode(output.getvalue()).decode()
    payload = {"files": [future]}
    preview = client.post(base + "/statements/preview", json=payload).json()
    assert (
        client.post(
            base + "/statements/commit", json={**payload, "token": preview["token"]}
        ).status_code
        == 200
    )
    result = client.get(base + "/transactions/periods").json()
    assert result == response.json()


def test_identification_is_versioned_and_bank_movement_is_unchanged(statements):
    client, connection, base, _ = statements
    rows = imported(client, base)
    values = dimensions(client, base)
    endpoint = base + "/transactions/" + rows[0]["id"] + "/identification"
    assert client.put(endpoint, json=values).status_code == 200
    assert client.put(endpoint, json=values).status_code == 409
    assert (
        client.put(
            endpoint,
            json={**values, "expected_version": 1, "notes": "Revisão sintética"},
        ).status_code
        == 200
    )
    assert (
        connection.scalar(
            text("SELECT count(*) FROM transaction_identifications WHERE organization_id=:org"),
            {"org": base.split("/")[2]},
        )
        == 2
    )
    assert client.get(base + "/transactions?state=identified").json()["total"] == 1
    assert client.get(base + "/transactions").json()["total"] == 3
    stored = connection.execute(
        text("SELECT amount, raw_description FROM bank_transactions WHERE id=:id"),
        {"id": rows[0]["id"]},
    ).one()
    assert str(stored.amount) == rows[0]["amount"]
    assert stored.raw_description == rows[0]["raw_description"]


def test_identification_rejects_cross_organization_and_wrong_subcategory(statements):
    client, _, base, _ = statements
    rows = imported(client, base)
    values = dimensions(client, base)
    other = client.post("/organizations", json={"name": "Outra organização sintética"}).json()["id"]
    foreign = client.post(
        f"/organizations/{other}/parties",
        json={"display_name": "Outro", "type": "CUSTOMER"},
    ).json()
    endpoint = base + "/transactions/" + rows[0]["id"] + "/identification"
    assert client.put(endpoint, json={**values, "party_id": foreign["id"]}).status_code == 422
    assert client.get(f"/organizations/{other}/transactions").json()["total"] == 0
    assert (
        client.put(
            f"/organizations/{other}/transactions/" + rows[0]["id"] + "/identification",
            json=values,
        ).status_code
        == 404
    )


def test_generative_suggestions_need_confirmation_and_reject_unknown_ids(statements, monkeypatch):
    client, connection, base, _ = statements
    rows = imported(client, base)
    values = dimensions(client, base)
    monkeypatch.setenv("OPENAI_API_KEY", "synthetic-test-placeholder")

    def fake(context):
        assert context["confirmed_examples"] == []
        assert len(context["movements"]) == 4
        return [
            {
                "transaction_id": rows[0]["id"],
                **values,
                "reason": "Exemplo sintético",
                "confidence": "HIGH",
            },
            {
                "transaction_id": "00000000-0000-0000-0000-000000000000",
                **values,
                "reason": "Inválido",
                "confidence": "HIGH",
            },
        ], "test-model"

    monkeypatch.setattr(recognition, "generative_suggestions", fake)
    result = client.post(base + "/recognition/run", json={})
    assert result.status_code == 200, result.text
    assert result.json()["suggestions"] == 1
    assert (
        connection.scalar(
            text("SELECT count(*) FROM transaction_identifications WHERE organization_id=:org"),
            {"org": base.split("/")[2]},
        )
        == 0
    )
    suggestion = client.get(base + "/transactions?state=suggested").json()["rows"][0]
    assert (
        client.put(
            base + "/transactions/" + rows[0]["id"] + "/identification",
            json={**values, "suggestion_id": suggestion["suggestion_id"]},
        ).status_code
        == 200
    )
    assert (
        connection.scalar(
            text("SELECT method FROM transaction_identifications WHERE organization_id=:org"),
            {"org": base.split("/")[2]},
        )
        == "AI_CONFIRMED"
    )


@pytest.mark.parametrize("movement_kind", ["NORMAL", "INTERNAL_TRANSFER", "AUTOMATIC_PROCESS"])
@pytest.mark.parametrize("generative", [False, True])
def test_patterns_are_only_suggestions_even_with_consistent_confirmations(
    statements, monkeypatch, movement_kind, generative
):
    client, connection, base, _ = statements
    rows = imported(client, base)
    values = dimensions(
        client, base, "NEUTRAL" if movement_kind == "INTERNAL_TRANSFER" else "REVENUE"
    )
    values["movement_kind"] = movement_kind
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)
    credits = [row for row in rows if row["direction"] == "CREDIT"]
    for row in credits:
        assert (
            client.put(
                base + "/transactions/" + row["id"] + "/identification", json=values
            ).status_code
            == 200
        )
    # Outro arquivo com mais uma ocorrência, explicitamente confirmada como nova.
    next_source = source(single=True)
    next_source["decisions"] = {"4": "new"}
    preview = client.post(base + "/statements/preview", json={"files": [next_source]}).json()
    response = client.post(
        base + "/statements/commit",
        json={"files": [next_source], "token": preview["token"]},
    )
    assert response.status_code == 200, response.text
    if generative:
        monkeypatch.setenv("OPENAI_API_KEY", "synthetic-test-placeholder")
        monkeypatch.setattr(
            recognition, "generative_suggestions", lambda _context: ([], "synthetic")
        )
    before = client.get(base + "/transactions?state=identified").json()["total"]
    result = client.post(base + "/recognition/run", json={}).json()
    assert result["automatic"] == 0
    assert result["suggestions"] == 1
    assert client.get(base + "/transactions?state=identified").json()["total"] == before
    assert client.get(base + "/transactions?state=suggested").json()["total"] == 1
    repeated = client.post(base + "/recognition/run", json={}).json()
    assert repeated["automatic"] == repeated["suggestions"] == 0
    assert (
        connection.scalar(
            text(
                "SELECT count(*) FROM transaction_identifications WHERE method='PATTERN' AND organization_id=:org"
            ),
            {"org": base.split("/")[2]},
        )
        == 0
    )


def test_partial_ai_suggestion_does_not_bypass_required_identification(statements, monkeypatch):
    client, _, base, _ = statements
    rows = imported(client, base)
    values = dimensions(client, base)
    monkeypatch.setenv("OPENAI_API_KEY", "synthetic-test-placeholder")

    def fake(_context):
        return [
            {
                "transaction_id": rows[0]["id"],
                "party_id": values["party_id"],
                "category_id": None,
                "subcategory_id": None,
                "cost_center_id": None,
                "movement_kind": "NORMAL",
                "reason": "Somente a contraparte foi identificada.",
                "confidence": "MEDIUM",
            }
        ], "test-model"

    monkeypatch.setattr(recognition, "generative_suggestions", fake)
    response = client.post(base + "/recognition/run", json={})
    assert response.json()["suggestions"] == 1
    suggestion = client.get(base + "/transactions?state=suggested").json()["rows"][0]
    incomplete = {**suggestion["suggestion"], "suggestion_id": suggestion["suggestion_id"]}
    assert (
        client.put(
            base + "/transactions/" + rows[0]["id"] + "/identification", json=incomplete
        ).status_code
        == 422
    )


def test_pix_without_customer_or_group_is_partial_suggestion_only(statements, monkeypatch):
    client, _, base, _ = statements
    row = next(r for r in imported(client, base) if r["direction"] == "CREDIT")
    values = dimensions(client, base)
    assert (
        client.put(
            base + "/parties/" + values["party_id"],
            json={"display_name": "Outra contraparte sem correspondência", "type": "CUSTOMER"},
        ).status_code
        == 200
    )
    values["party_id"] = None
    monkeypatch.setenv("OPENAI_API_KEY", "synthetic-test-placeholder")
    monkeypatch.setattr(
        recognition,
        "generative_suggestions",
        lambda _context: (
            [
                {
                    **values,
                    "transaction_id": row["id"],
                    "confidence": "HIGH",
                    "reason": "Padrão sintético parcial",
                }
            ],
            "synthetic",
        ),
    )
    result = client.post(base + "/recognition/run", json={}).json()
    assert result["automatic"] == 0 and result["suggestions"] == 1
    suggestion = client.get(base + "/transactions?state=suggested").json()["rows"][0]
    assert suggestion["confidence"] == "HIGH"
    assert suggestion["suggestion"]["category_id"] == values["category_id"]
    assert suggestion["suggestion"]["subcategory_id"] == values["subcategory_id"]
    assert suggestion["suggestion"]["cost_center_id"] == values["cost_center_id"]
    assert suggestion["suggestion"]["party_id"] is None
    assert suggestion["suggestion"].get("customer_group_id") is None
    assert client.get(base + "/transactions?state=identified").json()["total"] == 0


def test_party_is_optional_and_complementary_description_is_preserved(statements):
    client, _, base, _ = statements
    row = imported(client, base)[0]
    values = dimensions(client, base)
    values["party_id"] = None
    values["notes"] = "Descrição complementar sintética."
    response = client.put(base + "/transactions/" + row["id"] + "/identification", json=values)
    assert response.status_code == 200, response.text
    result = client.get(base + "/transactions?state=identified").json()["rows"][0]
    assert result["party_id"] is None
    assert result["notes"] == values["notes"]
    assert result["raw_description"] == row["raw_description"]


def test_next_transaction_uses_full_filtered_display_order(statements):
    import base64

    client, connection, base, accounts = statements
    lines = [
        "AGENCIA;0001;CONTA;123456",
        ";;;;",
        "Data;Histórico;Documento;Valor (R$);Saldo (R$)",
    ] + [f"02/01/2026;SEQUENCIA {i:03d};{i:05d};100;{(i + 1) * 100}" for i in range(105)]
    payload = {
        "files": [
            {
                "file_name": "sequencia-sintetica.csv",
                "content": base64.b64encode("\n".join(lines).encode()).decode(),
            }
        ]
    }
    preview = client.post(base + "/statements/preview", json=payload)
    assert preview.status_code == 200, preview.text
    committed = client.post(
        base + "/statements/commit",
        json={
            **payload,
            "token": preview.json()["token"],
        },
    )
    assert committed.status_code == 200, committed.text
    original = connection.execute(
        text(
            "SELECT id, amount, posted_on, raw_description FROM bank_transactions WHERE account_id=:account ORDER BY id"
        ),
        {"account": accounts[0]},
    ).all()
    for field in ("date", "description", "amount", "account", "identification"):
        for order in ("asc", "desc"):
            params = {"state": "all", "sort_by": field, "sort_order": order}
            first = client.get(base + "/transactions", params=params).json()["rows"]
            second = client.get(base + "/transactions", params={**params, "page": 2}).json()["rows"]
            rows = first + second
            assert len(rows) == 105
            for index in (0, 37, 99, 100, 104):
                result = client.get(
                    base + "/transactions", params={**params, "after_id": rows[index]["id"]}
                )
                assert result.status_code == 200, result.text
                assert [r["id"] for r in result.json()["rows"]] == [
                    r["id"] for r in rows[index + 1 : index + 2]
                ]
                assert result.json()["total"] == 105
    params = {
        "state": "pending",
        "sort_by": "description",
        "sort_order": "asc",
        "direction": "CREDIT",
    }
    rows = client.get(base + "/transactions", params=params).json()["rows"]
    # An earlier skipped item stays pending, while an already identified item remains
    # a legitimate next row when the operator chooses all movements.
    assert (
        client.put(
            base + "/transactions/" + rows[2]["id"] + "/identification",
            json={
                "movement_kind": "AUTOMATIC_PROCESS",
                "expected_version": 0,
            },
        ).status_code
        == 200
    )
    following = client.get(
        base + "/transactions", params={**params, "after_id": rows[1]["id"]}
    ).json()
    assert following["rows"][0]["id"] == rows[3]["id"]
    all_following = client.get(
        base + "/transactions", params={**params, "state": "all", "after_id": rows[1]["id"]}
    ).json()
    assert all_following["rows"][0]["id"] == rows[2]["id"]
    assert all_following["rows"][0]["version"] == 1
    filtered = client.get(
        base + "/transactions",
        params={**params, "query": "SEQUENCIA 00", "after_id": rows[8]["id"]},
    ).json()
    assert filtered["rows"][0]["id"] == rows[9]["id"]
    assert (
        client.get(
            base + "/transactions",
            params={**params, "query": "SEQUENCIA 00", "after_id": rows[9]["id"]},
        ).json()["rows"]
        == []
    )
    assert (
        client.get(
            base + "/transactions",
            params={**params, "account_id": accounts[1], "after_id": rows[1]["id"]},
        ).json()["rows"]
        == []
    )
    assert (
        connection.execute(
            text(
                "SELECT id, amount, posted_on, raw_description FROM bank_transactions WHERE account_id=:account ORDER BY id"
            ),
            {"account": accounts[0]},
        ).all()
        == original
    )
