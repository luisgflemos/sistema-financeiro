import base64
from datetime import date, timedelta
from decimal import Decimal
from uuid import uuid4

import pytest
from sqlalchemy import text
from test_statements import statements as statement_fixture  # noqa: F401
from test_transactions import dimensions

from app.cash_forecast import distribute, learn, project


@pytest.fixture
def statements(statement_fixture):  # noqa: F811
    return statement_fixture


def historical(direction="DEBIT", amounts=None, weekdays=False):
    rows = []
    for index in range(6):
        day = date(2026, index + 1, 15)
        if weekdays:
            dates = [
                date(2026, index + 1, d)
                for d in range(1, 29)
                if date(2026, index + 1, d).weekday() < 5
            ]
        else:
            dates = [day]
        for due in dates:
            rows.append(
                {
                    "account_id": "a",
                    "direction": direction,
                    "category_id": "c",
                    "subcategory_id": "s",
                    "cost_center_id": "cc",
                    "posted_on": due,
                    "amount": Decimal(amounts[index] if amounts else "500.00"),
                    "method": "OPERATOR",
                    "movement_kind": "NORMAL",
                }
            )
    return rows


def test_projects_without_any_future_entries_and_keeps_exact_cents():
    rows = historical()
    patterns = learn(rows, date(2026, 7, 1), {"a": date(2026, 1, 1)})
    assert len(patterns) == 1 and patterns[0]["confidence"] == "high"
    budgets, items = project(patterns, rows, [], date(2026, 7, 1), date(2026, 8, 31), {})
    assert [(i["date"], i["amount"]) for i in items] == [
        (date(2026, 7, 15), Decimal(500)),
        (date(2026, 8, 15), Decimal(500)),
    ]
    assert all(b["target"] == Decimal(500) for b in budgets)
    days = [date(2026, 7, 1) + timedelta(days=i) for i in range(7)]
    parts = distribute(Decimal("100.01"), days, [Decimal(1)] * 7)
    assert sum(v for _, v in parts) == Decimal("100.01")
    assert all(v == v.quantize(Decimal(".01")) for _, v in parts)


def test_pending_neutral_stale_and_future_records_do_not_train():
    rows = historical()
    for changes in (
        {"method": None},
        {"movement_kind": "INTERNAL_TRANSFER"},
        {"movement_kind": "AUTOMATIC_PROCESS"},
        {"method": "PATTERN"},
    ):
        assert (
            learn([{**r, **changes} for r in rows], date(2026, 7, 1), {"a": date(2026, 1, 1)}) == []
        )
    assert learn(rows, date(2026, 11, 1), {"a": date(2026, 1, 1)}) == []
    assert (
        learn(
            [{**r, "posted_on": date(2027, 1, 1)} for r in rows],
            date(2026, 7, 1),
            {"a": date(2026, 1, 1)},
        )
        == []
    )


def test_registered_and_realized_cover_forecast_once_including_blank_account():
    rows = historical() + [
        {**historical()[0], "posted_on": date(2026, 7, 1), "amount": Decimal(100)}
    ]
    patterns = learn(rows, date(2026, 7, 1), {"a": date(2026, 1, 1)})
    entry = {
        "id": "e",
        "due_on": date(2026, 7, 15),
        "outstanding": "200.00",
        "direction": "DEBIT",
        "category_id": "c",
        "subcategory_id": "s",
        "account_id": None,
        "cost_center_id": None,
    }
    budgets, items = project(patterns, rows, [entry], date(2026, 7, 1), date(2026, 7, 31), {})
    assert budgets[0]["actual"] == 100 and budgets[0]["registered"] == 200
    assert sum(i["amount"] for i in items) == 200
    other = {
        **patterns[0],
        "key": "other",
        "dimensions": {**patterns[0]["dimensions"], "account_id": "b"},
    }
    budgets, _ = project([*patterns, other], rows, [entry], date(2026, 7, 1), date(2026, 7, 31), {})
    assert sum(b["registered"] for b in budgets) == 200


def test_weekday_timing_trend_seasonality_and_decisions_are_explained():
    rows = historical("CREDIT", weekdays=True)
    patterns = learn(rows, date(2026, 7, 1), {"a": date(2026, 1, 1)})
    budgets, items = project(patterns, rows, [], date(2026, 7, 1), date(2026, 7, 31), {})
    assert items and all(i["date"].weekday() < 5 for i in items)
    assert sum(i["amount"] for i in items) == budgets[0]["remaining"]
    key = patterns[0]["key"]
    _, excluded = project(
        patterns,
        rows,
        [],
        date(2026, 7, 1),
        date(2026, 7, 31),
        {(key, date(2026, 7, 1)): {"action": "EXCLUDE", "amount": None}},
    )
    assert not excluded
    _, changed = project(
        patterns,
        rows,
        [],
        date(2026, 7, 1),
        date(2026, 7, 31),
        {(key, date(2026, 7, 1)): {"action": "ADJUST", "amount": Decimal("123.45")}},
    )
    assert sum(i["amount"] for i in changed) == Decimal("123.45")
    growing = learn(
        historical(amounts=["100", "100", "100", "200", "200", "200"]),
        date(2026, 7, 1),
        {"a": date(2026, 1, 1)},
    )[0]
    assert Decimal(1) < growing["trend"] <= Decimal("1.15")
    seasonal = {
        **patterns[0],
        "annual": {7: [Decimal(200), Decimal(200)], 8: [Decimal(100), Decimal(100)]},
    }
    result, _ = project([seasonal], rows, [], date(2026, 7, 1), date(2026, 7, 31), {})
    assert result[0]["seasonal"] > 1


@pytest.fixture
def flow_data(statements):
    client, connection, base, accounts = statements
    dims = dimensions(client, base, "EXPENSE")
    csv = "AGENCIA;0001;CONTA;123456\n;;;;\nData;Histórico;Documento;Valor (R$);Saldo (R$)\n"
    for m in range(6, 0, -1):
        csv += f"15/{m:02d}/2026;AGUA SINTETICA;{m};-500;{10000 - m * 500}\n"
    files = [
        {"file_name": "agua-sintetica.csv", "content": base64.b64encode(csv.encode()).decode()}
    ]
    preview = client.post(base + "/statements/preview", json={"files": files})
    assert preview.status_code == 200, preview.text
    saved = client.post(
        base + "/statements/commit", json={"files": files, "token": preview.json()["token"]}
    )
    assert saved.status_code == 200, saved.text
    for row in client.get(base + "/transactions").json()["rows"]:
        assert (
            client.put(
                base + "/transactions/" + row["id"] + "/identification", json=dims
            ).status_code
            == 200
        )
    filters = {
        "as_of": "2026-07-01",
        "start": "2026-06-01",
        "end": "2026-08-31",
        "account_id": accounts[0],
    }
    return client, connection, base, accounts, dims, filters


def test_report_uses_bank_anchor_and_no_planned_rows_still_predicts(flow_data):
    client, _, base, accounts, _, filters = flow_data
    result = client.get(base + "/cash-flow", params=filters)
    assert result.status_code == 200, result.text
    data = result.json()
    assert data["anchor"] == "7000.00"
    assert data["totals"]["forecast_debit"] == "1000.00"
    assert data["closing"] == "6000.00"
    assert data["totals"]["realized_debit"] == "0.00"
    assert data["daily"][0]["date"] == "2026-07-01"
    assert data["history_scanned"] == 6 and data["training_records"] == 6
    future = client.get(base + "/cash-flow", params={**filters, "start": "2026-08-01"}).json()
    assert future["closing"] == data["closing"]
    center = data["catalogs"]["cost_centers"][0]["id"]
    assert (
        client.get(base + "/cash-flow", params={**filters, "cost_center_id": center}).json()[
            "anchor"
        ]
        is None
    )
    other = client.post("/organizations", json={"name": "Outra organização"}).json()["id"]
    assert client.get(f"/organizations/{other}/cash-flow", params=filters).status_code == 422
    assert (
        client.get(base + "/cash-flow", params={**filters, "as_of": "2099-01-01"}).status_code
        == 422
    )
    assert (
        client.get(base + "/cash-flow", params={**filters, "end": "2028-01-01"}).status_code == 422
    )
    consolidated = client.get(
        base + "/cash-flow", params={k: v for k, v in filters.items() if k != "account_id"}
    ).json()
    assert consolidated["known_accounts"] == 1 and consolidated["total_accounts"] == len(accounts)


def test_decisions_audit_idempotency_stale_and_reset(flow_data):
    client, connection, base, _, _, filters = flow_data
    p = client.get(base + "/cash-flow", params=filters).json()["patterns"][0]
    payload = {
        "filters": filters,
        "key": p["key"],
        "period": p["period"],
        "expected_revision": p["revision"],
        "action": "ADJUST",
        "amount": "600.00",
        "reason": "Revisão sintética do orçamento",
        "request_key": str(uuid4()),
    }
    result = client.post(base + "/cash-flow/decisions", json=payload)
    assert result.status_code == 201, result.text
    assert client.post(base + "/cash-flow/decisions", json=payload).json()["repeated"]
    assert (
        client.post(base + "/cash-flow/decisions", json={**payload, "amount": "700.00"}).status_code
        == 409
    )
    assert (
        client.post(
            base + "/cash-flow/decisions", json={**payload, "request_key": str(uuid4())}
        ).status_code
        == 409
    )
    report = client.get(base + "/cash-flow", params=filters).json()
    changed = report["patterns"][0]
    assert changed["target"] == "600.00" and changed["manual"]
    assert report["anchor"] == "7000.00"
    assert (
        client.post(
            base + "/cash-flow/decisions",
            json={
                **payload,
                "action": "RESET",
                "amount": None,
                "expected_revision": changed["revision"],
                "request_key": str(uuid4()),
            },
        ).status_code
        == 201
    )
    assert (
        client.get(base + "/cash-flow", params=filters).json()["patterns"][0]["target"] == "500.00"
    )
    assert (
        connection.scalar(
            text(
                "SELECT count(*) FROM audit_events WHERE entity_type='cash_projection_decisions' AND entity_id=:id"
            ),
            {"id": result.json()["id"]},
        )
        == 1
    )


def test_convert_recurring_and_recalculation_never_doubles_count(flow_data):
    client, _, base, _, _, filters = flow_data
    p = client.get(base + "/cash-flow", params=filters).json()["patterns"][0]
    payload = {
        "filters": filters,
        "key": p["key"],
        "period": p["period"],
        "expected_revision": p["revision"],
        "due_on": "2026-07-15",
        "amount": "500.00",
        "frequency": "MONTHLY",
        "occurrences": 2,
        "request_key": str(uuid4()),
    }
    created = client.post(base + "/cash-flow/convert", json=payload)
    assert created.status_code == 201, created.text
    assert created.json()["created"] == 2
    assert client.post(base + "/cash-flow/convert", json=payload).json()["repeated"]
    result = client.get(base + "/cash-flow", params=filters).json()
    assert result["totals"]["registered_debit"] == "1000.00"
    assert result["totals"]["forecast_debit"] == "0.00"
    assert result["closing"] == "6000.00"
    assert client.get(base + "/planned-entries").json()["total"] == 2


def test_overdue_is_not_silently_shifted_to_tomorrow(flow_data):
    client, _, base, accounts, dims, filters = flow_data
    entry = {k: v for k, v in dims.items() if k != "movement_kind"}
    made = client.post(
        base + "/planned-entries",
        json={
            **entry,
            "description": "Título atrasado sintético",
            "due_on": "2026-06-20",
            "direction": "DEBIT",
            "expected_amount": "100.00",
            "account_id": accounts[0],
            "request_key": str(uuid4()),
        },
    )
    assert made.status_code == 201, made.text
    result = client.get(base + "/cash-flow", params=filters).json()
    assert len(result["overdue"]) == 1
    assert result["totals"]["registered_debit"] == "0.00"
    assert result["closing"] == "6000.00"


def test_fin_receives_calculated_cash_flow_not_invented_predictions(flow_data, monkeypatch):
    from app import assistant

    client, _, base, _, _, filters = flow_data
    captured = {}

    def answer(messages, context):
        captured.update(context)
        return "Projeção sintética sustentada no histórico."

    monkeypatch.setattr(assistant, "generate_answer", answer)
    response = client.post(
        base + "/assistant/chat",
        json={
            "messages": [{"role": "user", "content": "Explique o fluxo"}],
            "screen": "Fluxo de Caixa",
            "cash_flow": filters,
        },
    )
    assert response.status_code == 200, response.text
    flow = captured["cash_flow"]
    assert flow["history_scanned"] == 6
    assert flow["totals"]["forecast_debit"] == Decimal("1000.00")
    assert flow["patterns"][0]["subcategory_name"] == "Sub sintética"
    assert "category_id" not in flow["patterns"][0]
    assert flow["focus_totals"]["forecast_debit"] == "1000.00"
    narrowed = client.post(
        base + "/assistant/chat",
        json={
            "messages": [{"role": "user", "content": "Explique só receitas"}],
            "screen": "Fluxo de Caixa",
            "cash_flow": {**filters, "focus_direction": "CREDIT"},
        },
    )
    assert narrowed.status_code == 200, narrowed.text
    assert captured["cash_flow"]["patterns"] == []
    assert captured["cash_flow"]["focus_totals"]["forecast_debit"] == "0.00"


def test_unassigned_commitment_covers_only_consolidated_forecast(flow_data):
    client, _, base, _, dims, filters = flow_data
    fields = {k: v for k, v in dims.items() if k != "movement_kind"}
    created = client.post(
        base + "/planned-entries",
        json={
            **fields,
            "description": "Compromisso sem conta",
            "due_on": "2026-07-15",
            "direction": "DEBIT",
            "expected_amount": "500.00",
            "request_key": str(uuid4()),
        },
    )
    assert created.status_code == 201, created.text
    per_account = client.get(base + "/cash-flow", params=filters).json()
    assert per_account["totals"]["registered_debit"] == "0.00"
    assert per_account["totals"]["forecast_debit"] == "1000.00"
    all_accounts = client.get(
        base + "/cash-flow", params={k: v for k, v in filters.items() if k != "account_id"}
    ).json()
    assert all_accounts["totals"]["registered_debit"] == "500.00"
    assert all_accounts["totals"]["forecast_debit"] == "500.00"
    assert all_accounts["closing"] == "6000.00"


def test_neutral_realized_moves_bank_balance_without_becoming_expense(flow_data):
    client, _, base, _, _, filters = flow_data
    rows = client.get(base + "/transactions", params={"state": "all"}).json()["rows"]
    june = next(r for r in rows if r["posted_on"] == "2026-06-15")
    updated = client.put(
        base + "/transactions/" + june["id"] + "/identification",
        json={"movement_kind": "INTERNAL_TRANSFER", "expected_version": 1},
    )
    assert updated.status_code == 200, updated.text
    result = client.get(base + "/cash-flow", params=filters).json()
    assert result["anchor"] == "7000.00"
    assert result["totals"]["realized_debit"] == "0.00"
    assert "neutral_net" not in result["totals"]
    assert not any(i.get("neutral") for i in result["items"])
    assert next(r for r in result["daily"] if r["date"] == "2026-07-01")["balance"] == "7000.00"
    assert result["training_records"] == 5


def test_scenarios_change_only_estimates_and_keep_decisions_isolated(flow_data):
    client, _, base, _, _, filters = flow_data
    baseline = client.get(base + "/cash-flow", params=filters).json()
    conservative = client.get(
        base + "/cash-flow", params={**filters, "scenario": "conservative"}
    ).json()
    optimistic = client.get(
        base + "/cash-flow", params={**filters, "scenario": "optimistic"}
    ).json()
    assert conservative["totals"]["forecast_debit"] == "1000.00"
    assert optimistic["totals"]["forecast_debit"] == "1000.00"
    assert baseline["anchor"] == conservative["anchor"] == optimistic["anchor"] == "7000.00"
    p = baseline["patterns"][0]
    saved = client.post(
        base + "/cash-flow/decisions",
        json={
            "filters": filters,
            "key": p["key"],
            "period": p["period"],
            "expected_revision": p["revision"],
            "action": "ADJUST",
            "amount": "700.00",
            "reason": "Cenário base sintético",
            "request_key": str(uuid4()),
        },
    )
    assert saved.status_code == 201, saved.text
    assert (
        client.get(base + "/cash-flow", params={**filters, "scenario": "conservative"}).json()[
            "patterns"
        ][0]["target"]
        == "500.00"
    )


def test_cash_date_preparation_preserves_due_and_covers_projection(flow_data):
    client, connection, base, accounts, dims, filters = flow_data
    body = {k: v for k, v in dims.items() if k != "movement_kind"}
    for direction in ("CREDIT", "DEBIT"):
        # Revenue needs its own matching category.
        fields = body
        if direction == "CREDIT":
            cat = client.post(
                base + "/categories", json={"name": "Receita sintética", "kind": "REVENUE"}
            ).json()
            sub = client.post(
                base + "/subcategories",
                json={"name": "Receita sintética", "category_id": cat["id"]},
            ).json()
            fields = {**body, "category_id": cat["id"], "subcategory_id": sub["id"]}
        created = client.post(
            base + "/planned-entries",
            json={
                **fields,
                "description": "Aberto sintético " + direction,
                "due_on": "2026-06-20",
                "direction": direction,
                "expected_amount": "100.00",
                "account_id": accounts[0],
                "request_key": str(uuid4()),
            },
        )
        assert created.status_code == 201, created.text
    before = client.get(base + "/cash-flow", params=filters).json()
    assert before["incomplete"] and len(before["overdue"]) == 2
    payload = {
        "filters": filters,
        "rows": [
            {"id": i["id"], "revision": i["revision"], "expected_on": "2026-07-10"}
            for i in before["overdue"]
        ],
        "reason": "Programação sintética em lote",
        "request_key": str(uuid4()),
    }
    saved = client.post(base + "/cash-flow/dates", json=payload)
    assert saved.status_code == 201, saved.text
    assert client.post(base + "/cash-flow/dates", json=payload).json()["repeated"]
    after = client.get(base + "/cash-flow", params=filters).json()
    assert not after["overdue"]
    assert after["totals"]["registered_credit"] == "100.00"
    assert after["totals"]["registered_debit"] == "100.00"
    # An old overdue debt is additional to this month's habitual expenses.
    assert after["totals"]["forecast_debit"] == "1000.00"
    assert after["closing"] == "6000.00"
    assert all(
        i["due_on"] == "2026-06-20" and i["date"] == "2026-07-10" for i in after["open_entries"]
    )
    assert (
        connection.scalar(
            text(
                "SELECT count(*) FROM audit_events WHERE entity_type='cash_entry_dates' AND organization_id=:org"
            ),
            {"org": base.split("/")[-1]},
        )
        == 2
    )
    stale = {**payload, "request_key": str(uuid4())}
    assert client.post(base + "/cash-flow/dates", json=stale).status_code == 409
    altered = {**payload, "reason": "Outro motivo"}
    assert client.post(base + "/cash-flow/dates", json=altered).status_code == 409
    # Reprogramming does not change the original planned due dates.
    assert all(
        i["due_on"] == "2026-06-20" for i in client.get(base + "/planned-entries").json()["rows"]
    )
    assert after["monthly"][0]["minimum"] is not None
    assert after["monthly"][0]["minimum_on"]
    planned = client.get(base + "/planned-entries").json()["rows"][0]
    diary_path = base + "/planned-entries/" + planned["id"] + "/collection-diary"
    diary = client.get(diary_path).json()
    assert diary["rows"][0]["title"] == "Revisão de Fluxo de Caixa"
    assert diary["entry"]["follow_up_count"] == 1
    assert (
        client.post(
            diary_path,
            json={
                "expected_on": "2026-07-08",
                "summary": "Nova programação após contato.",
                "expected_version": planned["version"],
                "request_key": str(uuid4()),
            },
        ).status_code
        == 201
    )
    revised = client.get(base + "/cash-flow", params=filters).json()
    latest = next(r for r in revised["open_entries"] if r["id"] == planned["id"])
    assert latest["date"] == "2026-07-08" and latest["due_on"] == "2026-06-20"


def test_cash_dates_validate_batch_atomically_and_reappear_when_expired(flow_data):
    client, _, base, accounts, dims, filters = flow_data
    fields = {k: v for k, v in dims.items() if k != "movement_kind"}
    for n in range(2):
        assert (
            client.post(
                base + "/planned-entries",
                json={
                    **fields,
                    "description": f"Título sintético {n}",
                    "due_on": "2026-06-20",
                    "direction": "DEBIT",
                    "expected_amount": "100.00",
                    "account_id": accounts[0],
                    "request_key": str(uuid4()),
                },
            ).status_code
            == 201
        )
    before = client.get(base + "/cash-flow", params=filters).json()
    rows = [
        {"id": i["id"], "revision": i["revision"], "expected_on": "2026-07-10"}
        for i in before["overdue"]
    ]
    payload = {
        "filters": filters,
        "rows": rows,
        "reason": "Teste sintético",
        "request_key": str(uuid4()),
    }
    invalid = {**payload, "rows": [rows[0], {**rows[1], "expected_on": "2026-06-30"}]}
    assert client.post(base + "/cash-flow/dates", json=invalid).status_code == 422
    assert len(client.get(base + "/cash-flow", params=filters).json()["overdue"]) == 2
    foreign = {**payload, "rows": [{**rows[0], "id": str(uuid4())}]}
    assert client.post(base + "/cash-flow/dates", json=foreign).status_code == 409
    assert client.post(base + "/cash-flow/dates", json=payload).status_code == 201
    later = client.get(base + "/cash-flow", params={**filters, "as_of": "2026-07-11"}).json()
    assert len(later["overdue"]) == 2 and later["incomplete"]


def test_rescheduling_keeps_original_budget_coverage_not_new_month():
    rows = historical()
    patterns = learn(rows, date(2026, 7, 1), {"a": date(2026, 1, 1)})
    entry = {
        "id": "e",
        "due_on": date(2026, 8, 5),
        "original_due_on": date(2026, 7, 15),
        "outstanding": "500.00",
        "direction": "DEBIT",
        "category_id": "c",
        "subcategory_id": "s",
        "account_id": "a",
        "cost_center_id": "cc",
    }
    budgets, items = project(patterns, rows, [entry], date(2026, 7, 1), date(2026, 8, 31), {})
    assert budgets[0]["registered"] == 500 and budgets[1]["registered"] == 0
    assert [(i["date"], i["amount"]) for i in items] == [(date(2026, 8, 15), Decimal(500))]
    # June's old debt moved to July does not suppress the new July water bill.
    old = {**entry, "due_on": date(2026, 7, 5), "original_due_on": date(2026, 6, 15)}
    _, items = project(patterns, rows, [old], date(2026, 7, 1), date(2026, 8, 31), {})
    assert sum(i["amount"] for i in items) == 1000


def test_fixed_expenses_ignore_trend_seasonality_and_scenarios():
    rows = historical(amounts=["300", "600", "1500", "800", "1200", "900"])
    patterns = learn(rows, date(2026, 7, 1), {"a": date(2026, 1, 1)}, {"s": "Consultoria"})
    assert patterns[0]["nature"] == "fixed" and patterns[0]["fixed_base"] == 900
    patterns[0]["annual"] = {7: [Decimal(100), Decimal(100)], 8: [Decimal(5000), Decimal(5000)]}
    for scenario in ("base", "conservative", "optimistic"):
        budgets, _ = project(patterns, rows, [], date(2026, 7, 1), date(2026, 8, 31), {}, scenario)
        assert all(
            b["target"] == 900 and b["seasonal"] == 1 and b["scenario_factor"] == 1 for b in budgets
        )
    variable = [{**patterns[0], "nature": "variable"}]
    budgets, _ = project(
        variable, rows, [], date(2026, 7, 1), date(2026, 8, 31), {}, "conservative"
    )
    assert all(b["seasonal"] == 1 for b in budgets)
    assert budgets[0]["scenario_factor"] > 1


def test_projection_interventions_keep_original_cut_dates_and_restore():
    from app.cash_policy import revised_projection

    rows = historical()
    patterns = learn(rows, date(2026, 7, 1), {"a": date(2026, 1, 1)})
    rule = {
        "keys": [patterns[0]["key"]],
        "from_on": "2026-07-02",
        "until_on": "2026-08-31",
        "operation": "PERCENT",
        "value": "-10",
        "reason": "Redução sintética",
    }
    cut = {**rule, "from_on": "2026-08-01", "operation": "EXCLUDE", "value": None}
    budgets, items = revised_projection(
        patterns, rows, [], date(2026, 7, 1), date(2026, 8, 31), {}, "base", [rule, cut]
    )
    assert sum(i["amount"] for i in items) == 450
    assert sum(i["original_amount"] for i in items) == 1000
    assert any(i["excluded_by_user"] and i["amount"] == 0 for i in items)
    assert budgets[1]["excluded"] and budgets[1]["original_projected"] == 500
    reset = {**cut, "operation": "RESET"}
    _, items = revised_projection(
        patterns, rows, [], date(2026, 7, 1), date(2026, 8, 31), {}, "base", [rule, cut, reset]
    )
    assert sum(i["amount"] for i in items) == 950
    assert next(i for i in items if i["date"].month == 8)["manual"] is False


def test_manual_monthly_budget_subtracts_full_registered_commitment():
    from app.cash_policy import revised_projection

    rows = historical()
    patterns = learn(rows, date(2026, 7, 1), {"a": date(2026, 1, 1)})
    entry = {
        "id": "e",
        "due_on": date(2026, 7, 15),
        "outstanding": "800.00",
        "direction": "DEBIT",
        "category_id": "c",
        "subcategory_id": "s",
        "account_id": "a",
        "cost_center_id": "cc",
    }
    rule = {
        "keys": [patterns[0]["key"]],
        "from_on": "2026-07-02",
        "until_on": "2026-07-31",
        "operation": "AMOUNT",
        "value": "1000.00",
        "reason": "Orçamento sintético",
    }
    budgets, items = revised_projection(
        patterns, rows, [entry], date(2026, 7, 1), date(2026, 7, 31), {}, "base", [rule]
    )
    assert budgets[0]["registered"] == 800
    assert sum(i["amount"] for i in items) == 200


def test_projection_rule_preview_confirm_audit_idempotency_and_restore(flow_data):
    client, connection, base, _, _, filters = flow_data
    before = client.get(base + "/cash-flow", params=filters).json()
    rule = {
        "keys": [before["patterns"][0]["key"]],
        "from_on": "2026-07-02",
        "until_on": "2026-07-31",
        "operation": "EXCLUDE",
        "value": None,
        "reason": "Sem ocorrência neste período",
    }
    preview = client.post(
        base + "/cash-flow/rules/preview", json={"filters": filters, "rule": rule}
    )
    assert preview.status_code == 200, preview.text
    assert preview.json()["before_debit"] == "1000.00" and preview.json()["after_debit"] == "500.00"
    assert (
        client.get(base + "/cash-flow", params=filters).json()["totals"]["forecast_debit"]
        == "1000.00"
    )
    commit = {
        "filters": filters,
        "rule": rule,
        "expected_revision": preview.json()["revision"],
        "request_key": str(uuid4()),
    }
    tampered = {
        **commit,
        "rule": {**rule, "operation": "AMOUNT", "value": "999.00"},
        "request_key": str(uuid4()),
    }
    assert client.post(base + "/cash-flow/rules", json=tampered).status_code == 409
    saved = client.post(base + "/cash-flow/rules", json=commit)
    assert saved.status_code == 201, saved.text
    assert client.post(base + "/cash-flow/rules", json=commit).json()["repeated"]
    assert (
        client.post(
            base + "/cash-flow/rules", json={**commit, "request_key": str(uuid4())}
        ).status_code
        == 409
    )
    after = client.get(base + "/cash-flow", params=filters).json()
    assert after["closing"] == "6500.00" and any(i.get("excluded_by_user") for i in after["items"])
    assert (
        client.get(base + "/cash-flow", params={**filters, "scenario": "conservative"}).json()[
            "totals"
        ]["forecast_debit"]
        == "1000.00"
    )
    assert (
        connection.scalar(
            text(
                "SELECT count(*) FROM audit_events WHERE organization_id=:org AND entity_type='cash_projection_rules'"
            ),
            {"org": base.split("/")[-1]},
        )
        == 1
    )
    reset = {**rule, "operation": "RESET", "reason": "Retomar original"}
    preview = client.post(
        base + "/cash-flow/rules/preview", json={"filters": filters, "rule": reset}
    ).json()
    assert (
        client.post(
            base + "/cash-flow/rules",
            json={
                **commit,
                "rule": reset,
                "expected_revision": preview["revision"],
                "request_key": str(uuid4()),
            },
        ).status_code
        == 201
    )
    assert (
        client.get(base + "/cash-flow", params=filters).json()["totals"]["forecast_debit"]
        == "1000.00"
    )


def test_projection_rules_validate_org_dates_percent_and_stale_data(flow_data):
    client, _, base, accounts, dims, filters = flow_data
    before = client.get(base + "/cash-flow", params=filters).json()
    rule = {
        "keys": [before["patterns"][0]["key"]],
        "from_on": "2026-07-02",
        "until_on": "2026-08-31",
        "operation": "PERCENT",
        "value": "-10",
        "reason": "Revisão sintética",
    }
    for change in ({"keys": ["x" * 64]}, {"from_on": "2026-06-30"}, {"value": "-101"}):
        assert (
            client.post(
                base + "/cash-flow/rules/preview",
                json={"filters": filters, "rule": {**rule, **change}},
            ).status_code
            == 422
        )
    preview = client.post(
        base + "/cash-flow/rules/preview", json={"filters": filters, "rule": rule}
    ).json()
    fields = {k: v for k, v in dims.items() if k != "movement_kind"}
    assert (
        client.post(
            base + "/planned-entries",
            json={
                **fields,
                "description": "Novo compromisso sintético",
                "due_on": "2026-07-10",
                "direction": "DEBIT",
                "expected_amount": "100.00",
                "account_id": accounts[0],
                "request_key": str(uuid4()),
            },
        ).status_code
        == 201
    )
    assert (
        client.post(
            base + "/cash-flow/rules",
            json={
                "filters": filters,
                "rule": rule,
                "expected_revision": preview["revision"],
                "request_key": str(uuid4()),
            },
        ).status_code
        == 409
    )


def test_fin_proposes_validated_projection_rule_without_writing(flow_data, monkeypatch):
    import json

    from app import assistant

    client, _, base, _, _, filters = flow_data

    def answer(messages, context):
        assert context["projection_groups"][0]["ref"] == "G1"
        return json.dumps(
            {
                "answer": "Preparei uma proposta para revisão.",
                "proposal": {
                    "refs": ["G1"],
                    "from_on": "2026-07-02",
                    "until_on": "2026-08-31",
                    "operation": "PERCENT",
                    "value": "-10",
                    "reason": "Redução solicitada pelo usuário",
                },
            }
        )

    monkeypatch.setattr(assistant, "generate_answer", answer)
    response = client.post(
        base + "/assistant/chat",
        json={
            "messages": [{"role": "user", "content": "Reduza a projeção em 10%"}],
            "screen": "Fluxo de Caixa",
            "cash_flow": filters,
        },
    )
    assert response.status_code == 200, response.text
    assert response.json()["cash_proposal"]["operation"] == "PERCENT"
    assert client.get(base + "/cash-flow", params=filters).json()["rules"] == []
    monkeypatch.setattr(
        assistant,
        "generate_answer",
        lambda *args: json.dumps({"answer": "Proposta", "proposal": {"refs": ["G999"]}}),
    )
    invalid = client.post(
        base + "/assistant/chat",
        json={
            "messages": [{"role": "user", "content": "Retire uma projeção"}],
            "cash_flow": filters,
        },
    )
    assert invalid.status_code == 200 and invalid.json()["cash_proposal"] is None


def test_total_rule_covers_registered_once_and_distributes_cents_across_groups():
    from app.cash_policy import revised_projection

    rows = historical()
    patterns = learn(rows, date(2026, 7, 1), {"a": date(2026, 1, 1)})
    patterns.append(
        {
            **patterns[0],
            "key": "other",
            "dimensions": {**patterns[0]["dimensions"], "account_id": "b"},
        }
    )
    entry = {
        "id": "e",
        "due_on": date(2026, 7, 15),
        "outstanding": "800.00",
        "direction": "DEBIT",
        "category_id": "c",
        "subcategory_id": "s",
        "account_id": None,
        "cost_center_id": None,
    }
    rule = {
        "keys": [p["key"] for p in patterns],
        "from_on": "2026-07-02",
        "until_on": "2026-07-31",
        "operation": "AMOUNT",
        "value": "1000.01",
        "distribution": "total",
        "reason": "Orçamento total sintético",
    }
    budgets, items = revised_projection(
        patterns, rows, [entry], date(2026, 7, 1), date(2026, 7, 31), {}, "base", [rule]
    )
    assert sum(b["registered"] for b in budgets) == Decimal("800")
    assert sum(i["amount"] for i in items) == Decimal("200.01")
    percent = {**rule, "operation": "PERCENT", "value": "-33.33"}
    _, items = revised_projection(
        patterns, rows, [], date(2026, 7, 1), date(2026, 7, 31), {}, "base", [percent]
    )
    assert sum(i["amount"] for i in items) == Decimal("666.70")


def test_synthetic_conversion_keeps_dimensions_open_and_covers_only_consolidated(flow_data):
    client, connection, base, accounts, dims, filters = flow_data
    # A second historical cost center shares the same classification/subclassification.
    second = client.post(base + "/cost-centers", json={"name": "Segunda unidade sintética"}).json()[
        "id"
    ]
    connection.execute(
        text("""INSERT INTO bank_transactions(account_id,import_file_id,source_row,posted_on,raw_description,raw_payload,currency,amount,direction,fingerprint)
        SELECT t.account_id,t.import_file_id,t.source_row+100,t.posted_on,t.raw_description || ' SEGUNDA',t.raw_payload,t.currency,t.amount,t.direction,t.fingerprint || 'B'
        FROM bank_transactions t JOIN bank_accounts a ON a.id=t.account_id WHERE a.organization_id=:org"""),
        {"org": base.split("/")[-1]},
    )
    # Identify copies through the public API; originals remain untouched.
    for row in client.get(base + "/transactions").json()["rows"]:
        if row["raw_description"].endswith(" SEGUNDA"):
            result = client.put(
                base + "/transactions/" + row["id"] + "/identification",
                json={**dims, "cost_center_id": second},
            )
            assert result.status_code == 200, result.text
    scope = {k: v for k, v in filters.items() if k != "account_id"}
    data = client.get(base + "/cash-flow", params=scope).json()
    analytic = [p for p in data["patterns"] if p["period"] == "2026-07-01"]
    synthetic = next(p for p in data["synthetic_patterns"] if p["period"] == "2026-07-01")
    assert len(analytic) == synthetic["member_count"] == 2
    assert Decimal(synthetic["projected"]) == sum(Decimal(p["projected"]) for p in analytic)
    assert synthetic["account_id"] is None and synthetic["cost_center_id"] is None
    payload = {
        "filters": scope,
        "key": synthetic["key"],
        "period": synthetic["period"],
        "expected_revision": synthetic["revision"],
        "due_on": "2026-07-15",
        "amount": "1000",
        "frequency": "MONTHLY",
        "occurrences": 2,
        "request_key": str(uuid4()),
    }
    saved = client.post(base + "/cash-flow/convert", json=payload)
    assert saved.status_code == 201, saved.text
    assert client.post(base + "/cash-flow/convert", json=payload).json()["repeated"]
    after = client.get(base + "/cash-flow", params=scope).json()
    assert after["totals"]["forecast_debit"] == "0.00"
    assert after["totals"]["registered_debit"] == "2000.00"
    planned = client.get(base + "/planned-entries").json()["rows"]
    assert len(planned) == 2 and all(
        p["account_id"] is None and p["cost_center_id"] is None for p in planned
    )
    stale = client.post(base + "/cash-flow/convert", json={**payload, "request_key": str(uuid4())})
    assert stale.status_code == 409
    per_account = client.get(base + "/cash-flow", params=filters).json()
    assert per_account["totals"]["forecast_debit"] == "2000.00"


def test_date_pending_is_explicit_without_changing_forecast_or_registered(flow_data):
    client, _, base, _, _, filters = flow_data
    result = client.get(
        base + "/cash-flow", params={**filters, "as_of": "2026-07-20", "start": "2026-07-20"}
    )
    assert result.status_code == 200, result.text
    data = result.json()
    july = next(p for p in data["patterns"] if p["period"] == "2026-07-01")
    august = next(p for p in data["patterns"] if p["period"] == "2026-08-01")
    assert july["date_pending"] == "500.00" and july["projected"] == "0.00"
    assert august["date_pending"] == "0.00" and august["projected"] == "500.00"
    summary = next(p for p in data["synthetic_patterns"] if p["period"] == "2026-07-01")
    assert summary["date_pending"] == july["date_pending"]
    assert data["totals"]["forecast_debit"] == "500.00"
    assert data["totals"]["registered_debit"] == "0.00"


@pytest.mark.parametrize(
    "as_of,expected",
    [("2026-06-15", "2026-09-30"), ("2026-11-28", "2027-02-28"), ("2023-11-30", "2024-02-29")],
)
def test_default_horizon_current_month_plus_three_complete_months(flow_data, as_of, expected):
    client, _, base, _, _, _ = flow_data
    result = client.get(base + "/cash-flow", params={"as_of": as_of})
    assert result.status_code == 200, result.text
    assert result.json()["end"] == expected
    explicit = client.get(base + "/cash-flow", params={"as_of": "2026-06-15", "end": "2026-08-20"})
    assert explicit.status_code == 200 and explicit.json()["end"] == "2026-08-20"


def test_schedule_pending_keeps_amounts_distinct_on_same_day_and_restore():
    from app.cash_policy import revised_projection

    rows = historical()
    patterns = learn(rows, date(2026, 7, 20), {"a": date(2026, 1, 1)})
    key = patterns[0]["key"]
    schedule = {
        "operation": "SCHEDULE",
        "keys": [key],
        "targets": [{"key": key, "period": "2026-07-01"}],
        "scheduled_on": "2026-08-15",
        "from_on": "2026-08-15",
        "until_on": "2026-08-15",
        "reason": "Data única sintética",
    }
    budgets, items = revised_projection(
        patterns, rows, [], date(2026, 7, 20), date(2026, 8, 31), {}, "base", [schedule]
    )
    assert len(items) == 2 and all(i["date"] == date(2026, 8, 15) for i in items)
    assert sum(i["amount"] for i in items) == Decimal("1000.00")
    july = next(b for b in budgets if b["period"] == date(2026, 7, 1))
    assert (
        july["date_pending"] == 0 and july["manual"] and july["scheduled_on"] == date(2026, 8, 15)
    )
    # Date survives a month boundary while it remains in the future.
    budgets, items = revised_projection(
        patterns, rows, [], date(2026, 8, 1), date(2026, 8, 31), {}, "base", [schedule]
    )
    assert sum(i["amount"] for i in items) == Decimal("1000.00")
    reset = {**schedule, "operation": "RESET", "scheduled_on": None}
    budgets, items = revised_projection(
        patterns, rows, [], date(2026, 7, 20), date(2026, 8, 31), {}, "base", [schedule, reset]
    )
    assert sum(i["amount"] for i in items) == Decimal("500.00")
    assert next(b for b in budgets if b["period"] == date(2026, 7, 1))["date_pending"] == Decimal(
        "500.00"
    )
    adjusted = {**schedule, "operation": "AMOUNT", "scheduled_on": None, "value": "600"}
    budgets, items = revised_projection(
        patterns, rows, [], date(2026, 7, 20), date(2026, 8, 31), {}, "base", [schedule, adjusted]
    )
    assert sum(i["amount"] for i in items) == Decimal("1100.00")


def test_excluding_undated_estimate_removes_only_that_pending_amount():
    from app.cash_policy import revised_projection

    rows = historical()
    patterns = learn(rows, date(2026, 7, 20), {"a": date(2026, 1, 1)})
    rule = {
        "operation": "EXCLUDE",
        "keys": [patterns[0]["key"]],
        "from_on": "2026-07-21",
        "until_on": "2026-07-31",
        "reason": "Desconsiderar previsão sintética",
    }
    budgets, items = revised_projection(
        patterns, rows, [], date(2026, 7, 20), date(2026, 8, 31), {}, "base", [rule]
    )
    july = next(b for b in budgets if b["period"] == date(2026, 7, 1))
    assert july["date_pending"] == 0 and july["excluded_by_user"]
    assert sum(i["amount"] for i in items) == Decimal("500.00")


def test_schedule_preview_commit_no_entries_idempotency_and_stale_validation(flow_data):
    client, _, base, accounts, dims, _ = flow_data
    filters = {"as_of": "2026-07-20", "end": "2026-08-31", "account_id": accounts[0]}
    fields = {k: v for k, v in dims.items() if k != "movement_kind"}
    assert (
        client.post(
            base + "/planned-entries",
            json={
                **fields,
                "description": "Compromisso preservado",
                "due_on": "2026-07-25",
                "direction": "DEBIT",
                "expected_amount": "100",
                "account_id": accounts[0],
                "request_key": str(uuid4()),
            },
        ).status_code
        == 201
    )
    before = client.get(base + "/cash-flow", params=filters).json()
    july = next(p for p in before["patterns"] if p["period"] == "2026-07-01")
    assert july["date_pending"] == "400.00"
    rule = {
        "operation": "SCHEDULE",
        "keys": [july["key"]],
        "targets": [{"key": july["key"], "period": july["period"]}],
        "scheduled_on": "2026-08-15",
        "from_on": "2026-08-15",
        "until_on": "2026-08-15",
        "reason": "Programação de teste",
    }
    preview = client.post(
        base + "/cash-flow/rules/preview", json={"filters": filters, "rule": rule}
    )
    assert preview.status_code == 200, preview.text
    impact = preview.json()
    assert impact["scheduled_count"] == 1 and impact["scheduled_debit"] == "400.00"
    assert impact["before_debit"] == "500.00" and impact["after_debit"] == "900.00"
    assert (
        client.get(base + "/cash-flow", params=filters).json()["totals"]["forecast_debit"]
        == "500.00"
    )
    payload = {
        "filters": filters,
        "rule": rule,
        "expected_revision": impact["revision"],
        "request_key": str(uuid4()),
    }
    commit = client.post(base + "/cash-flow/rules", json=payload)
    assert commit.status_code == 201, commit.text
    assert client.post(base + "/cash-flow/rules", json=payload).json()["repeated"]
    assert client.get(base + "/planned-entries").json()["total"] == 1
    after = client.get(base + "/cash-flow", params=filters).json()
    assert (
        after["totals"]["forecast_debit"] == "900.00"
        and after["totals"]["registered_debit"] == "100.00"
    )
    assert (
        next(p for p in after["patterns"] if p["period"] == july["period"])["date_pending"]
        == "0.00"
    )
    assert (
        client.post(
            base + "/cash-flow/rules", json={**payload, "request_key": str(uuid4())}
        ).status_code
        == 409
    )
    invalid = {**rule, "targets": [{"key": july["key"], "period": "2026-08-01"}]}
    assert (
        client.post(
            base + "/cash-flow/rules/preview", json={"filters": filters, "rule": invalid}
        ).status_code
        == 409
    )


def test_projection_history_preserves_values_and_organization_scope(flow_data):
    from app.history_context import load_history, load_projection_history

    client, connection, base, _, _, _ = flow_data
    org = base.split("/")[2]
    complete = load_history(connection, org)
    projected = load_projection_history(connection, org)
    fields = sorted(set(projected[0]) - {"amount", "record_count"})
    expected = {}
    for row in complete:
        key = tuple(row[field] for field in fields)
        amount, count = expected.get(key, (Decimal(0), 0))
        expected[key] = (amount + row["amount"], count + 1)
    assert {
        tuple(row[field] for field in fields): (row["amount"], row["record_count"])
        for row in projected
    } == expected
    other = client.post("/organizations", json={"name": "Projeção isolada sintética"}).json()["id"]
    assert load_projection_history(connection, other) == []


def test_compacted_daily_history_keeps_frequency_median_and_projection():
    raw, compacted = [], []
    dims = dict(
        account_id="a",
        direction="DEBIT",
        category_id="c",
        subcategory_id="s",
        cost_center_id="cc",
        method="OPERATOR",
        movement_kind="NORMAL",
    )
    for m in range(1, 7):
        raw.extend(
            [{**dims, "posted_on": date(2026, m, 5), "amount": Decimal("1.00")} for _ in range(10)]
        )
        raw.append({**dims, "posted_on": date(2026, m, 25), "amount": Decimal("1000.00")})
        compacted.extend(
            [
                {
                    **dims,
                    "posted_on": date(2026, m, 5),
                    "amount": Decimal("10.00"),
                    "record_count": 10,
                },
                {
                    **dims,
                    "posted_on": date(2026, m, 25),
                    "amount": Decimal("1000.00"),
                    "record_count": 1,
                },
            ]
        )
    as_of = date(2026, 7, 1)
    original = learn(raw, as_of, {"a": date(2026, 1, 1)})
    optimized = learn(compacted, as_of, {"a": date(2026, 1, 1)})
    assert optimized == original
    assert optimized[0]["frequent"] is True
    assert optimized[0]["typical_day"] == 5
    assert optimized[0]["base"] == Decimal("1010.00")
    assert project(optimized, compacted, [], as_of, date(2026, 9, 30), {}) == project(
        original, raw, [], as_of, date(2026, 9, 30), {}
    )
