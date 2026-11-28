import json
from datetime import date
from decimal import Decimal
from uuid import uuid4

import httpx
import pytest
from sqlalchemy import text
from test_statements import statements as statement_fixture  # noqa: F401
from test_transactions import dimensions, imported

from app import assistant
from app.fin_knowledge import Criteria, apply_knowledge, matches


def test_confirmed_teaching_is_not_bypassed_by_legacy_frequency_answer(monkeypatch):
    monkeypatch.setenv("OPENAI_API_KEY", "synthetic-key")
    monkeypatch.setattr(
        assistant,
        "historical_pattern_answer",
        lambda *_: "A resposta antiga pela frequência não deve prevalecer.",
    )
    captured = {}

    class Provider:
        def __init__(self, **kwargs):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *args):
            pass

        def post(self, url, **kwargs):
            captured.update(kwargs["json"])
            return httpx.Response(
                200,
                request=httpx.Request("POST", url),
                json={
                    "status": "completed",
                    "output": [
                        {
                            "content": [
                                {
                                    "type": "output_text",
                                    "text": json.dumps(
                                        {
                                            "answer": "O ensinamento confirmado explica a exceção ao histórico.",
                                            "action": None,
                                        }
                                    ),
                                }
                            ]
                        }
                    ],
                },
            )

    monkeypatch.setattr(assistant.httpx, "Client", Provider)
    context = {
        "capabilities": ["TEACH"],
        "active_teachings": [
            {"title": "Exceção sintética", "conditions": ["Terminação inteira 3"]}
        ],
        "catalogs": {},
    }
    answer = assistant.generate_answer(
        [assistant.Message(role="user", content="Explique o padrão desta identificação.")], context
    )
    assert "ensinamento confirmado" in json.loads(answer)["answer"]
    assert captured["store"] is False
    assert captured["text"]["format"]["schema"]["properties"]["action"]


@pytest.fixture
def statements(statement_fixture):  # noqa: F811
    return statement_fixture


def count(connection, base, table):
    org = base.split("/")[2]
    if table == "bank_transactions":
        query = "SELECT count(*) FROM bank_transactions t JOIN bank_accounts a ON a.id=t.account_id WHERE a.organization_id=:org"
    else:
        query = f"SELECT count(*) FROM {table} WHERE organization_id=:org"
        if table == "audit_events":
            query += " AND entity_type='fin_knowledge'"
    return connection.scalar(text(query), {"org": org})


def memory_enabled(connection, base):
    return connection.scalar(
        text("SELECT enabled FROM fin_knowledge WHERE organization_id=:org"),
        {"org": base.split("/")[2]},
    )


def teaching(values, criteria=None, kind="RULE", title="Critério sintético"):
    return {
        "title": title,
        "explanation": "Orientação sintética confirmada pelo operador.",
        "kind": kind,
        "criteria": criteria or {"direction": "CREDIT"},
        "suggestion": values,
    }


def saved(payload):
    return {"id": str(uuid4()), "enabled": True, "version": 1, "payload": payload}


def save(client, base, rules, key=None):
    endpoint = base + "/assistant/knowledge"
    preview = client.post(endpoint + "/preview", json={"teachings": rules})
    assert preview.status_code == 200, preview.text
    body = {
        "teachings": rules,
        "request_key": key or str(uuid4()),
        "expected_revision": preview.json()["expected_revision"],
    }
    response = client.post(endpoint + "/confirm", json=body)
    assert response.status_code == 200, response.text
    return response, body


def test_rules_use_whole_amount_endings_scope_and_override_frequency():
    category, sub, a, b = map(str, [uuid4(), uuid4(), uuid4(), uuid4()])
    criteria = {
        "direction": "DEBIT",
        "category_id": category,
        "subcategory_id": sub,
        "integer_only": True,
        "amount_endings": [3],
    }
    rule = saved(teaching({"cost_center_id": b}, criteria))
    row = {
        "direction": "DEBIT",
        "amount": Decimal("603.00"),
        "posted_on": date(2026, 11, 25),
        "raw_description": "ANUNCIO SINTETICO",
    }
    candidate = {
        "movement_kind": "NORMAL",
        "category_id": category,
        "subcategory_id": sub,
        "cost_center_id": a,
    }
    result = apply_knowledge([rule], row, candidate)
    assert result["cost_center_id"] == b and result["knowledge_sources"][0]["id"] == rule["id"]
    assert apply_knowledge([rule], {**row, "amount": Decimal("603.50")}, candidate) == candidate
    assert apply_knowledge([rule], {**row, "direction": "CREDIT"}, candidate) == candidate
    assert (
        apply_knowledge([rule], row, {**candidate, "movement_kind": "AUTOMATIC_PROCESS"})[
            "cost_center_id"
        ]
        == a
    )
    assert row["amount"] == Decimal("603.00")


def test_payment_window_is_contextual_and_weekend_shift_is_explicit():
    old_sub, new_sub, category = map(str, [uuid4(), uuid4(), uuid4()])
    rule = saved(
        teaching(
            {"category_id": category, "subcategory_id": new_sub},
            {"direction": "DEBIT", "category_id": category, "day": 25, "day_tolerance": 2},
            "PATTERN",
        )
    )
    candidate = {"movement_kind": "NORMAL", "category_id": category, "subcategory_id": old_sub}
    row = {
        "direction": "DEBIT",
        "amount": "150.00",
        "posted_on": "2026-11-23",
        "raw_description": "PAGAMENTO SINTETICO",
    }
    result = apply_knowledge([rule], row, candidate)
    assert result["subcategory_id"] == new_sub
    assert result["knowledge_confidence"]["subcategory_id"] == "MEDIUM"
    assert apply_knowledge([rule], {**row, "posted_on": "2026-11-18"}, candidate) == candidate
    weekend = Criteria(direction="DEBIT", day=25, shift_weekends=True)
    assert matches(weekend, {**row, "posted_on": "2026-10-23"}, candidate)
    assert not matches(
        Criteria(direction="DEBIT", day=25), {**row, "posted_on": "2026-10-23"}, candidate
    )


def test_partial_fallback_and_conflicts_do_not_invent_remaining_links():
    category, other_category, a, b = map(str, [uuid4(), uuid4(), uuid4(), uuid4()])
    fallback = saved(
        teaching(
            {"category_id": category},
            {"direction": "CREDIT", "description_none": ["SOCIO SINTETICO"]},
        )
    )
    row = {
        "direction": "CREDIT",
        "amount": "100.00",
        "posted_on": "2026-11-23",
        "raw_description": "PIX CLIENTE SINTETICO",
    }
    result = apply_knowledge([fallback], row, {"movement_kind": "NORMAL"})
    assert (
        result["category_id"] == category
        and not result.get("party_id")
        and not result.get("cost_center_id")
    )
    assert apply_knowledge(
        [fallback], {**row, "raw_description": "PIX SÓCIO SINTÉTICO"}, {"movement_kind": "NORMAL"}
    ) == {"movement_kind": "NORMAL"}
    conflicts = [saved(teaching({"cost_center_id": a})), saved(teaching({"cost_center_id": b}))]
    result = apply_knowledge(
        conflicts, row, {"movement_kind": "NORMAL", "category_id": other_category}
    )
    assert (
        result["cost_center_id"] is None
        and result["knowledge_confidence"]["cost_center_id"] == "LOW"
    )


def test_payer_exclusion_uses_known_identity_even_when_bank_description_has_only_document():
    excluded = str(uuid4())
    rule = saved(
        teaching(
            {"category_id": str(uuid4())},
            {
                "direction": "CREDIT",
                "excluded_party_ids": [excluded],
                "description_none": ["SOCIO SINTETICO"],
            },
        )
    )
    row = {
        "direction": "CREDIT",
        "amount": "100.00",
        "posted_on": "2026-11-23",
        "raw_description": "PIX RECEBIDO DOCUMENTO SINTETICO",
    }
    known = {"movement_kind": "NORMAL", "party_id": excluded}
    assert apply_knowledge([rule], row, known) == known
    unknown = apply_knowledge([rule], row, {"movement_kind": "NORMAL"})
    assert unknown["category_id"] and unknown["knowledge_confidence"]["category_id"] == "MEDIUM"


def test_chat_prepares_memory_confirmation_persistence_isolation_and_audit(statements, monkeypatch):
    client, connection, base, _ = statements
    values = dimensions(client, base)
    named = {
        "teachings": [
            {
                "title": "Receita por descrição sintética",
                "explanation": "Regra sintética de reconhecimento.",
                "kind": "RULE",
                "criteria": {"direction": "CREDIT", "description_any": ["CLIENTE SINTETICO"]},
                "suggestion": {"category": "Classificação sintética REVENUE"},
            }
        ]
    }
    captured = {}

    def fake(messages, context):
        captured.update(context)
        return json.dumps(
            {
                "answer": "Confira o entendimento antes de guardar.",
                "action": {"kind": "TEACH", "payload_json": json.dumps(named)},
            }
        )

    monkeypatch.setattr(assistant, "generate_answer", fake)
    response = client.post(
        base + "/assistant/chat",
        json={"messages": [{"role": "user", "content": "Aprenda este critério sintético"}]},
    )
    assert response.status_code == 200, response.text
    action = response.json()["action_proposal"]
    assert action["payload"]["teachings"][0]["suggestion"]["category_id"] == values["category_id"]
    assert count(connection, base, "fin_knowledge") == 0
    preview = client.post(base + "/assistant/knowledge/preview", json=action["payload"]).json()
    assert preview["summaries"][0]["suggested"]["category_id"] == "Classificação sintética REVENUE"
    body = {
        **action["payload"],
        "request_key": action["request_key"],
        "expected_revision": preview["expected_revision"],
    }
    stored = client.post(base + "/assistant/knowledge/confirm", json=body)
    assert stored.status_code == 200, stored.text
    assert client.post(base + "/assistant/knowledge/confirm", json=body).json()["repeated"]
    assert count(connection, base, "fin_knowledge") == 1
    assert count(connection, base, "audit_events") == 1
    rows = client.get(base + "/assistant/knowledge").json()["rows"]
    assert rows[0]["enabled"]
    other = client.post("/organizations", json={"name": "Outra memória sintética"}).json()["id"]
    assert client.get(f"/organizations/{other}/assistant/knowledge").json()["rows"] == []
    invalid = {"teachings": [teaching({"category_id": values["category_id"]})]}
    assert (
        client.post(f"/organizations/{other}/assistant/knowledge/preview", json=invalid).status_code
        == 422
    )
    client.post(
        base + "/assistant/chat",
        json={"messages": [{"role": "user", "content": "Explique a orientação"}]},
    )
    assert captured["active_teachings"][0]["title"] == "Receita por descrição sintética"
    client.post(
        base + "/assistant/chat",
        json={
            "messages": [{"role": "user", "content": "Ajuste a proposta"}],
            "draft_context": {"kind": "TEACH", "payload": action["payload"]},
        },
    )
    assert captured["unconfirmed_proposal"]["kind"] == "TEACH"
    assert count(connection, base, "fin_knowledge") == 1


def test_memory_drives_partial_suggestions_without_provider_and_disabled_rule_is_not_served(
    statements, monkeypatch
):
    client, connection, base, _ = statements
    values = dimensions(client, base)
    rows = imported(client, base)
    target = next(r for r in rows if r["direction"] == "CREDIT")
    rule = teaching(
        {"category_id": values["category_id"]},
        {"direction": "CREDIT", "description_any": [target["raw_description"]]},
    )
    save(client, base, [rule])
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)
    result = client.post(base + "/recognition/run", json={"transaction_id": target["id"]})
    assert result.status_code == 200, result.text
    assert result.json()["automatic"] == 0
    update = result.json()["updated_suggestions"][0]
    assert update["suggestion"]["category_id"] == values["category_id"]
    assert update["confidence"] != "HIGH" and update["suggestion"]["knowledge_sources"]
    assert count(connection, base, "transaction_identifications") == 0
    item = client.get(base + "/assistant/knowledge").json()["rows"][0]
    assert (
        client.post(
            base + f"/assistant/knowledge/{item['id']}/state",
            json={"enabled": False, "expected_version": 1},
        ).status_code
        == 200
    )
    after = next(
        r for r in client.get(base + "/transactions").json()["rows"] if r["id"] == target["id"]
    )
    assert after["suggestion"] is None and after["state"] == "pending"
    assert (
        client.post(
            base + f"/assistant/knowledge/{item['id']}/state",
            json={"enabled": True, "expected_version": 1},
        ).status_code
        == 409
    )


def test_memory_revision_prevents_overwriting_other_teachings(statements):
    client, _, base, _ = statements
    values = dimensions(client, base)
    first = teaching({"category_id": values["category_id"]})
    preview = client.post(base + "/assistant/knowledge/preview", json={"teachings": [first]}).json()
    save(client, base, [{**first, "title": "Outra orientação sintética"}])
    stale = client.post(
        base + "/assistant/knowledge/confirm",
        json={
            "teachings": [first],
            "request_key": str(uuid4()),
            "expected_revision": preview["expected_revision"],
        },
    )
    assert stale.status_code == 409


def test_chat_can_prepare_disabling_and_reactivation_without_writing_before_confirmation(
    statements, monkeypatch
):
    client, connection, base, _ = statements
    values = dimensions(client, base)
    save(client, base, [teaching({"category_id": values["category_id"]})])

    def ask(enabled):
        monkeypatch.setattr(
            assistant,
            "generate_answer",
            lambda *_: json.dumps(
                {
                    "answer": "Revise a mudança.",
                    "action": {
                        "kind": "KNOWLEDGE_STATE",
                        "payload_json": json.dumps(
                            {"title": "Critério sintético", "enabled": enabled}
                        ),
                    },
                }
            ),
        )
        result = client.post(
            base + "/assistant/chat",
            json={
                "messages": [
                    {"role": "user", "content": "Altere o estado do ensinamento sintético"}
                ]
            },
        )
        assert result.status_code == 200, result.text
        return result.json()["action_proposal"]["payload"]

    proposal = ask(False)
    assert memory_enabled(connection, base) is True
    body = {"enabled": proposal["enabled"], "expected_version": proposal["expected_version"]}
    assert (
        client.post(
            base + "/assistant/knowledge/" + proposal["id"] + "/state-preview", json=body
        ).status_code
        == 200
    )
    assert memory_enabled(connection, base) is True
    endpoint = base + "/assistant/knowledge/" + proposal["id"] + "/state"
    assert client.post(endpoint, json=body).status_code == 200
    assert client.post(endpoint, json=body).json()["repeated"]
    assert memory_enabled(connection, base) is False
    reactivated = ask(True)
    assert (
        client.post(
            endpoint, json={"enabled": True, "expected_version": reactivated["expected_version"]}
        ).status_code
        == 200
    )
    assert memory_enabled(connection, base) is True


def test_entry_command_previews_and_reuses_planning_with_duplicate_and_retry_guards(
    statements, monkeypatch
):
    client, connection, base, _ = statements
    dims = dimensions(client, base, "EXPENSE")
    entry = {
        **{k: v for k, v in dims.items() if k != "movement_kind"},
        "request_key": str(uuid4()),
        "description": "Mensalidade sintética",
        "due_on": "2027-01-31",
        "direction": "DEBIT",
        "expected_amount": "500.00",
        "frequency": "MONTHLY",
        "occurrences": 4,
    }
    preview = client.post(base + "/assistant/commands/entries/preview", json=entry)
    assert preview.status_code == 200, preview.text
    data = preview.json()
    assert (
        data["dates"] == ["2027-01-31", "2027-02-28", "2027-03-31", "2027-04-30"]
        and data["total"] == "2000.00"
    )
    assert count(connection, base, "planned_entries") == 0
    body = {"entry": entry, "expected_revision": data["expected_revision"]}
    confirmed = client.post(base + "/assistant/commands/entries/confirm", json=body)
    assert confirmed.status_code == 200, confirmed.text
    assert confirmed.json()["created"] == 4
    assert client.post(base + "/assistant/commands/entries/confirm", json=body).json()["repeated"]
    assert count(connection, base, "planned_entries") == 4
    another = {**entry, "request_key": str(uuid4())}
    review = client.post(base + "/assistant/commands/entries/preview", json=another).json()
    assert len(review["duplicates"]) == 4
    duplicate = {"entry": another, "expected_revision": review["expected_revision"]}
    assert (
        client.post(base + "/assistant/commands/entries/confirm", json=duplicate).status_code == 422
    )
    assert count(connection, base, "planned_entries") == 4
    stale = client.post(
        base + "/assistant/commands/entries/confirm",
        json={"entry": another, "expected_revision": "0" * 64, "confirm_duplicates": True},
    )
    assert stale.status_code == 409
    assert count(connection, base, "bank_transactions") == 0
    # Names from a chat command resolve through the same active catalogs.
    monkeypatch.setattr(
        assistant,
        "generate_answer",
        lambda *_: json.dumps(
            {
                "answer": "Revise a recorrência.",
                "action": {
                    "kind": "CREATE_ENTRIES",
                    "payload_json": json.dumps(
                        {
                            "description": "Mensalidade sintética",
                            "due_on": "2027-01-31",
                            "direction": "DEBIT",
                            "expected_amount": "500.00",
                            "frequency": "MONTHLY",
                            "occurrences": 4,
                            "category": "Classificação sintética EXPENSE",
                            "subcategory": "Sub sintética",
                            "cost_center": "Centro sintético",
                        }
                    ),
                },
            }
        ),
    )
    result = client.post(
        base + "/assistant/chat",
        json={"messages": [{"role": "user", "content": "Cadastre quatro meses sintéticos"}]},
    )
    assert result.status_code == 200, result.text
    assert result.json()["action_proposal"]["payload"]["occurrences"] == 4
    assert count(connection, base, "planned_entries") == 4
