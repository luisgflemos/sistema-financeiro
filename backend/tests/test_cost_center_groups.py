from decimal import Decimal
from uuid import uuid4

import pytest
from sqlalchemy import text
from test_statements import statements as statement_fixture  # noqa: F401
from test_transactions import dimensions, imported


@pytest.fixture
def statements(statement_fixture):  # noqa: F811
    return statement_fixture


def make_group(client, base, name, members=()):
    response = client.post(
        base + "/cost-center-groups", json={"name": name, "member_ids": list(members)}
    )
    assert response.status_code == 201, response.text
    return response.json()


def test_group_membership_is_scoped_unique_audited_and_reassignable(statements):
    client, conn, base, _ = statements
    a = client.post(base + "/cost-centers", json={"name": "Centro A"}).json()
    b = client.post(base + "/cost-centers", json={"name": "Centro B"}).json()
    g = make_group(client, base, "Campinas", [a["id"], b["id"]])
    assert g["code"].startswith("AGR-")
    assert set(g["member_ids"]) == {a["id"], b["id"]}
    assert client.get(base + "/cost-centers/" + a["id"]).json()["cost_center_group_id"] == g["id"]
    assert client.post(base + "/cost-center-groups", json={"name": "campinas"}).status_code == 422
    assert (
        client.post(
            base + "/cost-center-groups", json={"name": "Outro", "member_ids": [a["id"]]}
        ).status_code
        == 409
    )
    other = client.post("/organizations", json={"name": "Outra base"}).json()["id"]
    foreign = "/organizations/" + other
    assert client.get(foreign + "/cost-center-groups").json() == []
    assert (
        client.post(
            foreign + "/cost-center-groups", json={"name": "Inválido", "member_ids": [a["id"]]}
        ).status_code
        == 422
    )
    assert (
        client.put(
            foreign + "/cost-center-groups/" + g["id"], json={"name": "Inválido"}
        ).status_code
        == 404
    )
    r = client.put(
        base + "/cost-center-groups/" + g["id"], json={"name": "Campinas", "member_ids": [b["id"]]}
    )
    assert r.status_code == 200, r.text
    assert client.get(base + "/cost-centers/" + a["id"]).json()["cost_center_group_id"] is None
    make_group(client, base, "Franquia", [a["id"]])
    assert (
        conn.scalar(
            text(
                "SELECT count(*) FROM audit_events WHERE organization_id=:org AND entity_type='cost_center_groups'"
            ),
            {"org": base.split("/")[2]},
        )
        == 3
    )


def test_group_only_titles_recurring_filters_and_edit_validation(statements):
    client, _, base, _ = statements
    f = dimensions(client, base)
    center = f["cost_center_id"]
    g = make_group(client, base, "Campinas", [center])
    other = client.post(base + "/cost-centers", json={"name": "Franquia"}).json()
    fields = {k: v for k, v in f.items() if k != "movement_kind"}
    body = {
        **fields,
        "cost_center_id": None,
        "cost_center_group_id": g["id"],
        "description": "Previsto no agrupamento",
        "due_on": "2026-02-01",
        "direction": "CREDIT",
        "expected_amount": "123.45",
        "frequency": "MONTHLY",
        "occurrences": 3,
        "request_key": str(uuid4()),
    }
    r = client.post(base + "/planned-entries", json=body)
    assert r.status_code == 201, r.text
    result = client.get(base + "/planned-entries", params={"cost_center_group_id": g["id"]}).json()
    assert result["total"] == 3 and result["totals"]["receivable"] == "370.35"
    assert all(
        e["cost_center_id"] is None and e["cost_center_group_name"] == "Campinas"
        for e in result["rows"]
    )
    assert (
        client.get(base + "/planned-entries", params={"cost_center_id": center}).json()["total"]
        == 0
    )
    bad = {**body, "request_key": str(uuid4()), "cost_center_id": other["id"]}
    assert client.post(base + "/planned-entries", json=bad).status_code == 422
    good = {
        **body,
        "request_key": str(uuid4()),
        "cost_center_id": center,
        "frequency": "ONCE",
        "occurrences": 1,
    }
    assert client.post(base + "/planned-entries", json=good).status_code == 201
    assert (
        client.get(base + "/planned-entries", params={"cost_center_group_id": g["id"]}).json()[
            "total"
        ]
        == 4
    )
    e = result["rows"][0]
    edit = {k: v for k, v in body.items() if k not in ("request_key", "frequency", "occurrences")}
    response = client.post(
        base + "/planned-entries/" + e["id"] + "/edit-preview",
        json={
            **edit,
            "expected_version": e["version"],
            "scope": "following",
            "expected_amount": "130.00",
        },
    )
    assert response.status_code == 200, response.text
    response = client.put(
        base + "/planned-entries/" + e["id"],
        json={
            **edit,
            "expected_version": e["version"],
            "scope": "following",
            "expected_amount": "130.00",
            "expected_revision": response.json()["revision"],
        },
    )
    assert response.status_code == 200, response.text
    other_org = client.post("/organizations", json={"name": "Separada"}).json()["id"]
    assert (
        client.get(
            "/organizations/" + other_org + "/planned-entries",
            params={"cost_center_group_id": g["id"]},
        ).status_code
        == 422
    )


def test_group_reports_include_members_and_group_only_cash_without_duplication(statements):
    client, conn, base, _ = statements
    rows = imported(client, base)
    f = dimensions(client, base)
    a = f["cost_center_id"]
    b = client.post(base + "/cost-centers", json={"name": "Centro fora"}).json()["id"]
    g = make_group(client, base, "Grupo A", [a])
    h = make_group(client, base, "Grupo B", [b])
    credits = [r for r in rows if r["direction"] == "CREDIT"]
    for i, row in enumerate(credits):
        response = client.put(
            base + "/transactions/" + row["id"] + "/identification",
            json={**f, "cost_center_id": a if i == 0 else b},
        )
        assert response.status_code == 200, response.text
    original = conn.execute(
        text("SELECT id,amount,raw_description FROM bank_transactions ORDER BY id")
    ).all()
    for group, count in ((g, 1), (h, 2)):
        result = client.get(
            base + "/transactions",
            params={"state": "identified", "cost_center_group_id": group["id"]},
        )
        assert result.status_code == 200, result.text
        assert result.json()["total"] == count
        report = client.get(
            base + "/financial-monitor", params={"cost_center_group_id": group["id"]}
        )
        assert report.status_code == 200, report.text
        amount = sum(
            (Decimal(v) for row in report.json()["rows"] for v in row["months"].values()),
            Decimal(0),
        )
        assert amount == Decimal("100.00") * count
        layout = {
            "rows": [
                {
                    "id": "r",
                    "kind": "member",
                    "label": "Receitas",
                    "dimension": "category",
                    "value": f["category_id"],
                }
            ],
            "columns": [],
            "filters": [],
            "cost_center_group_id": group["id"],
        }
        dre = client.post(base + "/dre/preview", json=layout)
        assert dre.status_code == 200, dre.text
        assert Decimal(dre.json()["values"]["r"]["all"]) == amount
    fields = {k: v for k, v in f.items() if k != "movement_kind"}
    title = {
        **fields,
        "cost_center_id": None,
        "cost_center_group_id": g["id"],
        "description": "Grupo sem CC",
        "due_on": "2026-02-10",
        "direction": "CREDIT",
        "expected_amount": "80.00",
        "request_key": str(uuid4()),
    }
    assert client.post(base + "/planned-entries", json=title).status_code == 201
    cash = client.get(
        base + "/cash-flow",
        params={
            "as_of": "2026-01-02",
            "start": "2026-01-02",
            "end": "2026-03-31",
            "cost_center_group_id": g["id"],
        },
    )
    assert cash.status_code == 200, cash.text
    assert cash.json()["totals"]["registered_credit"] == "80.00"
    assert any(e["cost_center_name"] == "Agrupamento: Grupo A" for e in cash.json()["open_entries"])
    assert cash.json()["anchor"] is None
    filtered = client.get(
        base + "/cash-flow",
        params={"as_of": "2026-01-02", "end": "2026-03-31", "cost_center_group_id": h["id"]},
    )
    assert filtered.status_code == 200, filtered.text
    assert filtered.json()["totals"]["registered_credit"] == "0.00"
    assert (
        conn.execute(
            text("SELECT id,amount,raw_description FROM bank_transactions ORDER BY id")
        ).all()
        == original
    )


def test_existing_titles_inherit_group_without_rewriting_original_title(statements):
    client, conn, base, _ = statements
    f = dimensions(client, base)
    body = {
        **{k: v for k, v in f.items() if k != "movement_kind"},
        "description": "Título anterior ao agrupamento",
        "due_on": "2026-12-20",
        "direction": "CREDIT",
        "expected_amount": "90.00",
        "request_key": str(uuid4()),
    }
    assert client.post(base + "/planned-entries", json=body).status_code == 201
    old = client.get(base + "/planned-entries").json()["rows"][0]
    g = make_group(client, base, "Agrupamento posterior", [f["cost_center_id"]])
    inherited = client.get(
        base + "/planned-entries", params={"cost_center_group_id": g["id"]}
    ).json()
    assert inherited["total"] == 1
    title = inherited["rows"][0]
    assert title["cost_center_group_id"] is None
    assert title["effective_group_id"] == g["id"] and title["cost_center_group_name"] == g["name"]
    assert title["version"] == old["version"] and title["due_on"] == old["due_on"]
    assert (
        conn.scalar(
            text("SELECT cost_center_group_id FROM planned_entries WHERE id=:id"), {"id": old["id"]}
        )
        is None
    )
    diary = client.post(
        base + "/planned-entries/" + old["id"] + "/collection-diary",
        json={
            "expected_on": "2026-12-24",
            "summary": "Data revista",
            "expected_version": old["version"],
            "request_key": str(uuid4()),
        },
    )
    assert diary.status_code == 201, diary.text
    result = client.get(base + "/planned-entries", params={"sort_by": "revised_on"}).json()
    assert (
        result["rows"][0]["revised_on"] == "2026-12-24"
        and result["rows"][0]["due_on"] == "2026-12-20"
    )
