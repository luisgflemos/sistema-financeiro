from uuid import uuid4

import pytest
from fastapi import HTTPException
from sqlalchemy import text
from test_statements import statements as statement_fixture  # noqa: F401
from test_transactions import dimensions, imported

from app.dre import Layout, matrix


@pytest.fixture
def statements(statement_fixture):  # noqa: F811
    return statement_fixture


def source():
    return {
        "start": "2026-01-01",
        "end": "2026-02-28",
        "pending": {"count": 0, "amount": "0.00"},
        "rows": [
            {
                "category_id": "revenue",
                "subcategory_id": "sales",
                "cost_center_id": "a",
                "months": {"2026-01-01": "100.01", "2026-02-01": "80.00"},
            },
            {
                "category_id": "revenue",
                "subcategory_id": "sales",
                "cost_center_id": "b",
                "months": {"2026-01-01": "49.99"},
            },
            {
                "category_id": "tax",
                "subcategory_id": "levy",
                "cost_center_id": "a",
                "months": {"2026-01-01": "-10.00"},
            },
            {
                "category_id": "payroll",
                "subcategory_id": "salary",
                "cost_center_id": "a",
                "months": {"2026-01-01": "-20.00"},
            },
        ],
        "catalogs": {
            "categories": [
                {"id": "revenue", "name": "Receita", "kind": "REVENUE"},
                {"id": "tax", "name": "Impostos", "kind": "EXPENSE"},
                {"id": "payroll", "name": "Pessoal", "kind": "EXPENSE"},
            ],
            "subcategories": [
                {"id": "sales", "name": "Vendas", "category_id": "revenue"},
                {"id": "levy", "name": "Tributos", "category_id": "tax"},
                {"id": "salary", "name": "Salários", "category_id": "payroll"},
            ],
            "cost_centers": [{"id": "a", "name": "Loja A"}, {"id": "b", "name": "Loja B"}],
        },
    }


def member(identifier, dimension, value):
    return {
        "id": identifier,
        "kind": "member",
        "label": identifier,
        "dimension": dimension,
        "value": value,
    }


def test_custom_totals_on_both_axes_and_user_selected_percentage_base():
    layout = Layout.model_validate(
        {
            "rows": [
                member("r", "category", "revenue"),
                member("t", "category", "tax"),
                {"id": "net", "kind": "total", "label": "Receita Líquida", "refs": ["r", "t"]},
                member("p", "category", "payroll"),
                {"id": "margin", "kind": "total", "label": "Margem", "refs": ["net", "p"]},
            ],
            "columns": [
                member("a", "center", "a"),
                member("b", "center", "b"),
                {"id": "stores", "kind": "total", "label": "Lojas Operação", "refs": ["a", "b"]},
                {
                    "id": "pct",
                    "kind": "percent",
                    "label": "% da receita líquida",
                    "column_ref": "stores",
                    "base_ref": "net",
                },
            ],
        }
    )
    report = matrix(source(), layout)
    assert report["values"]["net"]["stores"] == "220.00"
    assert report["values"]["margin"]["stores"] == "200.00"
    assert report["values"]["net"]["pct"] == "100.00"
    assert report["values"]["p"]["pct"] == "-9.09"
    assert report["rows"][0]["children"][0]["label"] == "Vendas"
    assert report["rows"][2]["components"] == ["r", "t"]


def test_overlap_is_counted_once_and_invalid_dependencies_and_percentages_are_rejected():
    rows = [
        member("r", "category", "revenue"),
        {"id": "net", "kind": "total", "label": "Total", "refs": ["r", "r/subcategory:sales"]},
    ]
    report = matrix(source(), Layout.model_validate({"rows": rows}))
    assert report["values"]["net"]["all"] == "230.00" and report["warnings"]
    for refs in (["later"], ["net"], ["r", "r"]):
        with pytest.raises(HTTPException):
            matrix(source(), Layout.model_validate({"rows": [rows[0], {**rows[1], "refs": refs}]}))
    with pytest.raises(HTTPException):
        matrix(
            source(),
            Layout.model_validate(
                {
                    "columns": [
                        {
                            "id": "pct",
                            "kind": "percent",
                            "label": "%",
                            "column_ref": "all",
                            "base_ref": "r",
                        }
                    ]
                }
            ),
        )


def test_period_hierarchy_filters_and_zero_percentage_base():
    report = matrix(
        source(),
        Layout.model_validate(
            {
                "rows": [
                    member("p", "category", "payroll"),
                    {"id": "base", "kind": "total", "label": "Base", "refs": ["p"]},
                ],
                "columns": [
                    {"id": "years", "kind": "field", "label": "Ano", "dimension": "year"},
                    {
                        "id": "pct",
                        "kind": "percent",
                        "label": "%",
                        "column_ref": "years:2026",
                        "base_ref": "base",
                    },
                ],
                "filters": [{"dimension": "center", "values": ["b"]}],
            }
        ),
    )
    assert report["values"]["p"]["pct"] is None
    assert report["columns"][0]["children"][0]["label"] == "jan/2026"
    with pytest.raises(HTTPException):
        matrix(source(), Layout.model_validate({"rows": [member("bad", "center", "foreign")]}))


def test_saved_models_are_scoped_versioned_idempotent_and_do_not_change_bank_data(statements):
    client, connection, base, _ = statements
    transactions = imported(client, base)
    fields = dimensions(client, base, kind="REVENUE")
    credit = next(r for r in transactions if r["direction"] == "CREDIT")
    saved = client.put(
        base + "/transactions/" + credit["id"] + "/identification",
        json={**fields, "expected_version": credit["version"]},
    )
    assert saved.status_code == 200, saved.text
    config = {"rows": [member("revenue", "category", fields["category_id"])], "columns": []}
    result = client.post(base + "/dre/preview", json=config)
    assert result.status_code == 200, result.text
    assert result.json()["values"]["revenue"]["all"] == "100.00"
    payload = {"name": "DRE sintética", "config": config, "request_key": str(uuid4())}
    created = client.post(base + "/dre/models", json=payload)
    assert created.status_code == 200, created.text
    model = created.json()
    assert client.post(base + "/dre/models", json=payload).json()["id"] == model["id"]
    assert (
        client.post(base + "/dre/models", json={**payload, "name": "Outro nome"}).status_code == 409
    )
    updated = {
        **payload,
        "id": model["id"],
        "expected_version": 1,
        "name": "Revisada",
        "request_key": str(uuid4()),
    }
    assert client.post(base + "/dre/models", json=updated).json()["version"] == 2
    assert (
        client.post(base + "/dre/models", json={**updated, "request_key": str(uuid4())}).status_code
        == 409
    )
    other = client.post("/organizations", json={"name": "Outra DRE sintética"}).json()["id"]
    assert client.get("/organizations/" + other + "/dre/models").json() == []
    assert client.post("/organizations/" + other + "/dre/preview", json=config).status_code == 422
    assert (
        connection.scalar(
            text("SELECT count(*) FROM transaction_identifications WHERE transaction_id=:id"),
            {"id": credit["id"]},
        )
        == 1
    )


def test_year_month_is_one_dimension_without_mixing_years():
    data = source()
    data["rows"][0]["months"]["2027-01-01"] = "30.00"
    result = matrix(
        data,
        Layout.model_validate(
            {
                "columns": [
                    {"id": "periods", "kind": "field", "label": "Ano/Mês", "dimension": "month"}
                ],
            }
        ),
    )
    assert [column["label"] for column in result["columns"]] == ["jan/2026", "fev/2026", "jan/2027"]
    assert all(not column["children"] for column in result["columns"])
    assert result["values"]["all"]["periods:2026-01"] == "120.00"
    assert result["values"]["all"]["periods:2027-01"] == "30.00"


def test_category_children_cover_unclassified_values_and_totals_count_once():
    data = source()
    data["rows"].append(
        {
            "category_id": "revenue",
            "subcategory_id": None,
            "cost_center_id": "a",
            "months": {"2026-01-01": "20.00"},
        }
    )
    config = {
        "rows": [
            member("revenue", "category", "revenue"),
            {
                "id": "whole",
                "kind": "total",
                "label": "Inteiro",
                "refs": ["revenue", "revenue/subcategory:sales"],
            },
            {
                "id": "partial",
                "kind": "total",
                "label": "Parte",
                "refs": ["revenue/subcategory:sales"],
            },
            {
                "id": "unclassified",
                "kind": "total",
                "label": "Sem sub",
                "refs": ["revenue/subcategory:"],
            },
        ]
    }
    result = matrix(data, Layout.model_validate(config))
    assert result["values"]["whole"]["all"] == "250.00"
    assert result["values"]["partial"]["all"] == "230.00"
    assert result["values"]["unclassified"]["all"] == "20.00"
    assert any(node["label"] == "Sem subclassificação" for node in result["rows"][0]["children"])


def test_row_nature_uses_category_metadata_and_does_not_style_totals():
    data = source()
    data["rows"][0]["months"] = {"2026-01-01": "-10.00"}
    data["rows"][3]["months"] = {"2026-01-01": "0.00"}
    result = matrix(
        data,
        Layout.model_validate(
            {
                "rows": [
                    member("r", "category", "revenue"),
                    member("e", "category", "payroll"),
                    {"id": "t", "kind": "total", "label": "Total", "refs": ["r", "e"]},
                ]
            }
        ),
    )
    assert result["rows"][0]["nature"] == "REVENUE"
    assert result["rows"][0]["children"][0]["nature"] == "REVENUE"
    assert result["rows"][1]["nature"] == "EXPENSE"
    assert result["rows"][1]["children"][0]["nature"] == "EXPENSE"
    assert "nature" not in result["rows"][2]
