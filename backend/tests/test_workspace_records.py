from uuid import uuid4

import pytest
from test_planning import new_plan
from test_statements import statements as statement_fixture  # noqa: F401
from test_transactions import imported


@pytest.fixture
def statements(statement_fixture):  # noqa: F811
    return statement_fixture


def test_record_tabs_fetch_current_versions_with_organization_scope(statements):
    client, _, base, _ = statements
    movements = imported(client, base)
    target = movements[0]
    response = client.get(
        base + "/transactions", params={"state": "all", "transaction_id": target["id"]}
    )
    assert response.status_code == 200, response.text
    assert response.json()["total"] == 1
    assert response.json()["rows"][0]["id"] == target["id"]
    assert response.json()["rows"][0]["version"] == target["version"]
    plans, _ = new_plan(client, base, description="Consulta isolada por aba")
    plan = plans[0]
    response = client.get(
        base + "/planned-entries", params={"entry_id": plan["id"], "state": "all"}
    )
    assert response.status_code == 200, response.text
    assert (
        response.json()["total"] == 1 and response.json()["rows"][0]["version"] == plan["version"]
    )
    foreign = client.post("/organizations", json={"name": "Outra organização de abas"}).json()["id"]
    other = "/organizations/" + foreign
    assert (
        client.get(
            other + "/transactions", params={"state": "all", "transaction_id": target["id"]}
        ).json()["total"]
        == 0
    )
    assert (
        client.get(other + "/planned-entries", params={"entry_id": plan["id"]}).json()["total"] == 0
    )
    assert (
        client.get(
            base + "/transactions", params={"state": "all", "transaction_id": str(uuid4())}
        ).json()["rows"]
        == []
    )
    assert (
        client.get(base + "/planned-entries", params={"entry_id": str(uuid4())}).json()["rows"]
        == []
    )
