from decimal import Decimal

from test_dre import member, source

from app.dre import Layout, matrix


def test_direct_and_allocated_subclasses_close_totals_and_hide_zero_in_displayed_centers():
    data = source()
    data["catalogs"]["subcategories"] += [
        {"id": "empty", "name": "Sem movimento", "category_id": "payroll"},
        {"id": "only_b", "name": "Somente outra loja", "category_id": "payroll"},
    ]
    data["rows"] += [
        {
            "category_id": "payroll",
            "subcategory_id": "salary",
            "cost_center_id": "a",
            "is_rateio": True,
            "months": {"2026-01-01": "-7.50"},
        },
        {
            "category_id": "payroll",
            "subcategory_id": "salary",
            "cost_center_id": "b",
            "is_rateio": True,
            "months": {"2026-01-01": "-2.50"},
        },
        {
            "category_id": "payroll",
            "subcategory_id": "only_b",
            "cost_center_id": "b",
            "months": {"2026-01-01": "-40.00"},
        },
    ]
    group = "p/subcategory:rateio:payroll"
    leaf = group + "/subcategory:salary"
    config = {
        "rows": [
            member("p", "category", "payroll"),
            {"id": "total", "kind": "total", "label": "Total", "refs": ["p", group, leaf]},
        ],
        "columns": [
            member("a", "center", "a"),
            {
                "id": "pct",
                "kind": "percent",
                "label": "Percentual",
                "column_ref": "a",
                "base_ref": "total",
            },
        ],
    }
    report = matrix(data, Layout.model_validate(config))
    direct, allocated = report["rows"][0]["children"]
    assert direct["allocation_group"] == "direct" and allocated["allocation_group"] == "rateio"
    assert [n["label"] for n in direct["children"]] == ["Salários"]
    assert [n["label"] for n in allocated["children"]] == ["Salários"]
    assert allocated["children"][0]["is_rateio"]
    assert direct["children"][0]["id"] == "p/subcategory:salary"
    assert report["values"][leaf]["a"] == "-7.50"
    assert report["values"][direct["id"]]["a"] == "-20.00"
    assert (
        sum(Decimal(report["values"][n["id"]]["a"]) for n in [direct, allocated])
        == Decimal(report["values"]["p"]["a"])
        == Decimal("-27.50")
    )
    assert report["values"]["total"]["a"] == "-27.50"
    assert report["values"][allocated["id"]]["pct"] == "27.27"
    assert report["warnings"]  # Parent, group and leaf never duplicate the same fact.
    assert any(
        n["label"] == "Sem movimento"
        for n in report["component_rows"][0]["children"][0]["children"]
    )
    # Historical saved references still evaluate even when the displayed recorte has no amount.
    empty = matrix(
        data,
        Layout.model_validate(
            {**config, "filters": [{"dimension": "month", "values": ["2026-02"]}]}
        ),
    )
    assert empty["rows"][0]["children"] == []
    assert empty["values"]["total"]["a"] == "0.00"


def test_each_displayed_column_counts_for_zero_visibility_and_subclass_filter_is_preserved():
    data = source()
    data["rows"].append(
        {
            "category_id": "payroll",
            "subcategory_id": "salary",
            "cost_center_id": "b",
            "is_rateio": True,
            "months": {"2026-01-01": "-12.00"},
        }
    )
    config = {
        "rows": [member("p", "category", "payroll")],
        "columns": [member("a", "center", "a"), member("b", "center", "b")],
        "filters": [{"dimension": "subcategory", "values": ["salary"]}],
    }
    report = matrix(data, Layout.model_validate(config))
    direct, allocated = report["rows"][0]["children"]
    assert report["values"][direct["id"]]["a"] == "-20.00"
    assert report["values"][allocated["id"]]["a"] == "0.00"
    assert report["values"][allocated["id"]]["b"] == "-12.00"
    assert allocated["children"][0]["label"] == "Salários"
