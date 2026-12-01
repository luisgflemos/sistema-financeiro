import base64
from uuid import uuid4

import pytest
from test_allocation_rules import save_rule, setup
from test_statements import statements as statement_fixture  # noqa: F401


@pytest.fixture
def statements(statement_fixture):  # noqa: F811
    return statement_fixture


def test_related_scopes_multiple_selection_conflicts_and_original_origin(statements):
    client, _, base, _, values, destinations, rule, period = setup(statements)
    category = client.post(
        base + "/categories", json={"name": "Outra classificação de origem", "kind": "EXPENSE"}
    ).json()["id"]
    sub = client.post(
        base + "/subcategories", json={"name": "Outra sub da origem", "category_id": category}
    ).json()["id"]
    extra_sub = client.post(
        base + "/subcategories",
        json={"name": "Sub adicional da origem", "category_id": values["category_id"]},
    ).json()["id"]
    outside_sub = client.post(
        base + "/subcategories",
        json={"name": "Sub só de outro centro", "category_id": values["category_id"]},
    ).json()["id"]
    outside_category = client.post(
        base + "/categories", json={"name": "Classificação de outro centro", "kind": "EXPENSE"}
    ).json()["id"]
    outside_child = client.post(
        base + "/subcategories",
        json={"name": "Sub de outro centro", "category_id": outside_category},
    ).json()["id"]
    csv = "AGENCIA;0001;CONTA;123456\n;;;;\nData;Histórico;Documento;Valor (R$);Saldo (R$)\n02/01/2026;SCOPE A;SA;-10;\n02/01/2026;SCOPE B;SB;-20;\n02/01/2026;SCOPE C;SC;-5;\n02/01/2026;SCOPE D;SD;-7;\n"
    file = dict(file_name="escopos-sinteticos.csv", content=base64.b64encode(csv.encode()).decode())
    preview = client.post(base + "/statements/preview", json={"files": [file]}).json()
    assert (
        client.post(
            base + "/statements/commit", json={"files": [file], "token": preview["token"]}
        ).status_code
        == 200
    )
    mapped = {
        "SCOPE A": (category, sub, values["cost_center_id"]),
        "SCOPE B": (values["category_id"], extra_sub, values["cost_center_id"]),
        "SCOPE C": (outside_category, outside_child, destinations[0]),
        "SCOPE D": (values["category_id"], outside_sub, destinations[0]),
    }
    for row in client.get(base + "/transactions").json()["rows"]:
        if row["raw_description"] in mapped:
            cat, child, center = mapped[row["raw_description"]]
            response = client.put(
                base + "/transactions/" + row["id"] + "/identification",
                json={"category_id": cat, "subcategory_id": child, "cost_center_id": center},
            )
            assert response.status_code == 200, response.text
    relations = client.get(base + "/allocation-rules").json()["catalogs"]["source_relations"]
    own = [r for r in relations if r["source_center_id"] == values["cost_center_id"]]
    assert {r["category_id"] for r in own} == {values["category_id"], category}
    assert outside_sub not in {r["subcategory_id"] for r in own}
    assert (
        client.post(
            base + "/allocation-rules", json={**rule, "category_id": outside_category}
        ).status_code
        == 422
    )
    assert (
        client.post(
            base + "/allocation-rules", json={**rule, "subcategory_id": outside_sub}
        ).status_code
        == 422
    )
    scopes = [
        {"category_id": values["category_id"], "subcategory_id": values["subcategory_id"]},
        {"category_id": category, "subcategory_id": None},
    ]
    saved = save_rule(client, base, {**rule, "scopes": scopes})
    preview = client.post(base + "/allocation-rules/preview", json=period).json()
    assert preview["count"] == 2 and preview["total"] == "-40.00"
    # A conflict in a secondary scope must be detected, not only the legacy first scope.
    duplicate = client.post(
        base + "/allocation-rules",
        json={**rule, "name": "Conflito secundário", "scopes": [scopes[1]]},
    )
    assert duplicate.status_code == 409, duplicate.text
    # Whole-classification and child scopes overlap in both directions.
    for conflict_scope in [
        {"category_id": values["category_id"]},
        {"category_id": category, "subcategory_id": sub},
    ]:
        conflict = client.post(
            base + "/allocation-rules",
            json={**rule, "name": "Conflito abrangente", "scopes": [conflict_scope]},
        )
        assert conflict.status_code == 409, conflict.text
        assert rule["name"] in conflict.json()["detail"]
    # A sibling still has its own independent criterion; inactive rules release their scope.
    sibling = save_rule(
        client,
        base,
        {
            **rule,
            "name": "Irma livre",
            "scopes": [{"category_id": values["category_id"], "subcategory_id": extra_sub}],
        },
    )
    save_rule(
        client,
        base,
        {
            **rule,
            "scopes": [{"category_id": values["category_id"], "subcategory_id": extra_sub}],
            "id": sibling["id"],
            "expected_version": sibling["version"],
            "active": False,
        },
    )

    command = {**period, "token": preview["token"], "request_key": str(uuid4())}
    applied = client.post(base + "/allocation-rules/apply", json=command)
    assert applied.status_code == 200, applied.text
    # Relations are taken before cost allocation, so the original origin remains selectable.
    after = client.get(base + "/allocation-rules").json()
    assert {
        r["subcategory_id"]
        for r in after["catalogs"]["source_relations"]
        if r["source_center_id"] == values["cost_center_id"]
    } == {values["subcategory_id"], extra_sub, sub}
    assert next(r for r in after["rules"] if r["id"] == saved["id"])["config"]["scopes"] == scopes
    save_rule(
        client,
        base,
        {
            **rule,
            "id": saved["id"],
            "expected_version": 1,
            "scopes": [{"category_id": values["category_id"]}, {"category_id": category}],
        },
    )
    full = client.post(
        base + "/allocation-rules/preview", json={**period, "replace_existing": True}
    ).json()
    assert full["count"] == 3 and full["total"] == "-60.00"
    # Every selected classification remains available as a Rateio child in the DRE.
    dre = client.post(
        base + "/dre/preview",
        json={
            "rows": [
                {
                    "id": "c",
                    "kind": "member",
                    "label": "Outra",
                    "dimension": "category",
                    "value": category,
                }
            ],
            "columns": [
                {"id": "y", "kind": "member", "label": "2026", "dimension": "year", "value": "2026"}
            ],
        },
    )
    assert dre.status_code == 200, dre.text
    assert dre.json()["rows"][0]["children"][-1]["is_rateio"]
