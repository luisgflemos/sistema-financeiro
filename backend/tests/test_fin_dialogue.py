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
from app.assistant_context import readable_context
from app.fin_action_schema import answer_schema, entry_clarification, normalize_action
from app.fin_actions import editable_draft
from app.fin_studies import empty_query, run_study


@pytest.fixture
def statements(statement_fixture):  # noqa: F811
    return statement_fixture


def records(count=41):
    return [
        {
            "id": str(uuid4()),
            "source_transaction_id": str(uuid4()),
            "account_id": "account",
            "direction": "CREDIT",
            "raw_description": "PIX RECEBIDO RENATO A EXEMPLO"
            if i < 40
            else "TED RECEBIDA OUTRO PAGADOR",
            "posted_on": date(2026, 11, 25),
            "amount": Decimal("100.00"),
            "category_id": "aporte",
            "subcategory_id": "sub",
            "party_id": None,
            "cost_center_id": "center",
            "method": "OPERATOR",
            "movement_kind": "NORMAL",
        }
        for i in range(count)
    ]


def catalogs():
    return {
        "categories": [{"id": "aporte", "name": "Aporte de Sócio", "kind": "REVENUE"}],
        "subcategories": [{"id": "sub", "name": "Aporte", "category_id": "aporte"}],
        "parties": [],
        "bank_accounts": [],
        "cost_centers": [{"id": "center", "name": "Diretoria"}],
    }


def provider(monkeypatch, replies):
    calls = []

    class Provider:
        def __init__(self, **kwargs):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *args):
            pass

        def post(self, url, **kwargs):
            calls.append(kwargs["json"])
            result = replies.pop(0)
            if "mode" in result:
                result.setdefault("investigate_history", result["mode"] == "ANALYZE")
                result.setdefault("pattern_defined", result["mode"] == "PREPARE_TEACHING")
            return httpx.Response(
                200,
                request=httpx.Request("POST", url),
                json={
                    "status": "completed",
                    "output": [{"content": [{"type": "output_text", "text": json.dumps(result)}]}],
                },
            )

    monkeypatch.setattr(assistant.httpx, "Client", Provider)
    monkeypatch.setenv("OPENAI_API_KEY", "synthetic-key")
    return calls


def named_entry(**changes):
    return {
        "description": "Energia sintética",
        "due_on": "2027-01-25",
        "direction": "DEBIT",
        "expected_amount": "500.00",
        "frequency": "MONTHLY",
        "occurrences": 4,
        "category": "Classificação sintética EXPENSE",
        "subcategory": "Sub sintética",
        "cost_center": None,
        "account": None,
        "party": None,
        "notes": None,
        **changes,
    }


@pytest.mark.parametrize("cash", [False, True])
def test_recurring_command_asks_missing_inputs_then_resumes_without_dimensions(
    statements, monkeypatch, cash
):
    client, connection, base, _ = statements
    dimensions(client, base, "EXPENSE")
    incomplete = named_entry(due_on=None, expected_amount=None)
    calls = provider(
        monkeypatch,
        [
            {"mode": "CREATE_ENTRIES", "investigate_history": True, "queries": []},
            {
                "answer": "Vou preparar.",
                "proposal": None,
                "action": {"kind": "CREATE_ENTRIES", "payload": incomplete},
            },
            {"mode": "CREATE_ENTRIES", "queries": []},
            {
                "answer": "Confira as quatro despesas.",
                "proposal": None,
                "action": {"kind": "CREATE_ENTRIES", "payload": named_entry()},
            },
        ],
    )
    messages = [{"role": "user", "content": "Lance energia por 4 meses no dia 25, sem CC e conta."}]
    context = {"cash_flow": {}} if cash else {}
    response = client.post(base + "/assistant/chat", json={"messages": messages, **context})
    assert response.status_code == 200, response.text
    first = response.json()
    assert first["action_proposal"] is None
    assert "valor de cada lançamento" in first["answer"]
    assert "mês de início" in first["answer"]
    assert "Não consegui" not in first["answer"]
    messages += [
        {"role": "assistant", "content": first["answer"]},
        {"role": "user", "content": "500 reais, começando em janeiro de 2027."},
    ]
    response = client.post(base + "/assistant/chat", json={"messages": messages, **context})
    assert response.status_code == 200, response.text
    result = response.json()
    entry = result["action_proposal"]["payload"]
    assert entry["occurrences"] == 4 and entry["due_on"] == "2027-01-25"
    assert entry["expected_amount"] == "500.00"
    assert entry["account_id"] is None and entry["cost_center_id"] is None
    assert result["cash_proposal"] is None
    assert (
        connection.scalar(
            text("SELECT count(*) FROM planned_entries WHERE organization_id=:org"),
            {"org": base.split("/")[2]},
        )
        == 0
    )
    assert len(calls) == 4
    assert calls[1]["text"]["format"]["schema"] == answer_schema(cash_flow=cash)


@pytest.mark.parametrize("clarify", [False, True])
def test_cash_command_repairs_format_or_asks_question_without_generic_failure(
    statements, monkeypatch, clarify
):
    client, connection, base, _ = statements
    dimensions(client, base, "EXPENSE")
    repaired = (
        {"answer": "Qual será o valor de cada parcela?", "action": None, "proposal": None}
        if clarify
        else {
            "answer": "Confira a recorrência antes de confirmar.",
            "proposal": None,
            "action": {"kind": "CREATE_ENTRIES", "payload": named_entry()},
        }
    )
    calls = provider(
        monkeypatch,
        [
            {"mode": "CREATE_ENTRIES", "queries": []},
            {
                "answer": "Vou preparar.",
                "proposal": None,
                "action": {"kind": "CREATE_ENTRIES", "payload": named_entry(invalid=True)},
            },
            repaired,
        ],
    )
    response = client.post(
        base + "/assistant/chat",
        json={
            "messages": [{"role": "user", "content": "Crie quatro despesas de energia."}],
            "cash_flow": {},
        },
    )
    assert response.status_code == 200, response.text
    result = response.json()
    assert "Não consegui" not in result["answer"]
    assert repaired["answer"] in result["answer"]
    assert (result["action_proposal"] is None) == clarify
    assert result["cash_proposal"] is None
    assert len(calls) == 3
    assert (
        connection.scalar(
            text("SELECT count(*) FROM planned_entries WHERE organization_id=:org"),
            {"org": base.split("/")[2]},
        )
        == 0
    )


def test_entry_missing_inputs_never_require_optional_dimensions():
    raw = normalize_action({"kind": "CREATE_ENTRIES", "payload": named_entry()})
    assert entry_clarification(raw) is None
    raw = normalize_action(
        {"kind": "CREATE_ENTRIES", "payload": named_entry(expected_amount=None, due_on=None)}
    )
    question = entry_clarification(raw)
    assert "valor" in question and "mês de início" in question
    assert "centro" not in question and "conta" not in question


def test_studies_use_every_confirmed_record_and_expose_counterexamples():
    history = records()
    history.append({**history[0], "method": "PATTERN", "raw_description": "MUST NOT TRAIN"})
    result = run_study(history, catalogs(), empty_query(category="Aporte de Sócio"))
    assert result["matched_records"] == 41
    assert result["matched_bank_movements"] == 41
    assert result["groups"][0]["records"] == 40
    assert result["groups"][1]["label"] == "TED RECEBIDA OUTRO PAGADOR"
    assert result["total_amount"] == "4100.00"
    filtered = run_study(
        history, catalogs(), empty_query(category="Aporte de Sócio", description_any=["renáto"])
    )
    assert filtered["matched_records"] == 40
    assert filtered["filters"]["description_any"] == ["renáto"]
    assert (
        run_study(history, catalogs(), empty_query(description_none=["RENATO"]))["matched_records"]
        == 1
    )
    with pytest.raises(ValueError, match="descrição"):
        run_study(history, catalogs(), empty_query(party="Renato"))
    assert "_history" not in readable_context({"_history": history, "catalogs": catalogs()})


def test_read_plan_is_semantic_and_history_is_not_sent_as_an_unbounded_dump(monkeypatch):
    query = empty_query(category="Aporte de Sócio")
    calls = provider(
        monkeypatch,
        [
            {"mode": "ANALYZE", "queries": [query.model_dump(mode="json")]},
            {"answer": "São 40 de 41 registros com esse texto; há uma exceção.", "action": None},
        ],
    )
    context = {"_history": records(), "capabilities": ["TEACH"], "catalogs": catalogs()}
    result = assistant.generate_answer(
        [
            assistant.Message(
                role="user", content="O nome está abreviado ou completo nesses depósitos?"
            )
        ],
        context,
    )
    assert "40 de 41" in json.loads(result)["answer"]
    assert context["history_studies"][0]["matched_records"] == 41
    assert calls[0]["text"]["format"]["name"] == "fin_study_plan"
    assert "source_transaction_id" not in str(calls)
    assert "_history" not in json.loads(
        calls[1]["input"][0]["content"].removeprefix("Contexto de consulta (dados): ")
    )
    assert "matched_records" in calls[1]["input"][0]["content"]
    assert all(c["store"] is False for c in calls)


def named_rule(category):
    return {
        "teachings": [
            {
                "title": "Receitas por descrição",
                "explanation": "Padrão explicitamente sugerido pelo operador.",
                "kind": "RULE",
                "criteria": {"direction": "CREDIT", "description_none": ["NOME SINTETICO"]},
                "suggestion": {"category": category},
            }
        ]
    }


def test_natural_suggestion_prepares_without_magic_command_or_writes(statements, monkeypatch):
    client, conn, base, _ = statements
    dimensions(client, base)
    named = named_rule("Classificação sintética REVENUE")
    provider(
        monkeypatch,
        [
            {"mode": "PREPARE_TEACHING", "queries": []},
            {
                "answer": "Esse entendimento sugere a classificação sem depender de um cliente cadastrado.",
                "action": {"kind": "TEACH", "payload_json": json.dumps(named)},
            },
        ],
    )
    response = client.post(
        base + "/assistant/chat",
        json={
            "messages": [
                {
                    "role": "user",
                    "content": "Fora desse pagador, podemos sugerir a classificação de receita que discutimos.",
                }
            ]
        },
    )
    assert response.status_code == 200, response.text
    assert response.json()["action_proposal"]["kind"] == "TEACH"
    assert "Esse entendimento" in response.json()["answer"]
    assert (
        conn.scalar(
            text("SELECT count(*) FROM fin_knowledge WHERE organization_id=:org"),
            {"org": base.split("/")[2]},
        )
        == 0
    )


def test_two_discussed_rules_become_a_typed_preview_even_while_consulting_history(
    statements, monkeypatch
):
    client, conn, base, _ = statements
    dimensions(client, base)
    named = named_rule("Classificação sintética REVENUE")
    first = named["teachings"][0]
    first["kind"] = "PATTERN"
    first["criteria"] = {"direction": "CREDIT", "description_none": ["RENATO A EXEMPLO"]}
    second = json.loads(json.dumps(first))
    second["title"] = "Receita do pagador sintético"
    second["criteria"] = {"direction": "CREDIT", "description_any": ["RENATO A EXEMPLO"]}
    named["teachings"].append(second)
    calls = provider(
        monkeypatch,
        [
            {
                "mode": "PREPARE_TEACHING",
                "investigate_history": True,
                "pattern_defined": True,
                "queries": [],
            },
            {"answer": "Correto, podemos sugerir esse padrão.", "action": None},
            {
                "answer": "As duas orientações estão prontas para sua revisão.",
                "action": {"kind": "TEACH", "payload": named},
            },
        ],
    )
    response = client.post(
        base + "/assistant/chat",
        json={
            "messages": [
                {"role": "user", "content": "Quero te passar um aprendizado."},
                {"role": "assistant", "content": "Me conta o padrão."},
                {
                    "role": "user",
                    "content": "Vamos sugerir essa classificação para receitas fora de Renato A Exemplo, com confiança média.",
                },
                {"role": "assistant", "content": "Esse é um padrão revisável."},
                {
                    "role": "user",
                    "content": "Da mesma forma, quando o nome Renato A Exemplo aparecer, sugerimos a outra orientação discutida, certo? Confira o histórico também.",
                },
            ]
        },
    )
    assert response.status_code == 200, response.text
    result = response.json()
    teachings = result["action_proposal"]["payload"]["teachings"]
    assert len(teachings) == 2
    assert teachings[0]["kind"] == "PATTERN"
    assert teachings[0]["criteria"]["description_none"] == ["RENATO A EXEMPLO"]
    assert teachings[1]["criteria"]["description_any"] == ["RENATO A EXEMPLO"]
    assert result["proposal_state"] == "replace"
    assert len(calls) == 3
    schema = calls[1]["text"]["format"]["schema"]
    teaching_action = schema["properties"]["action"]["anyOf"][1]
    assert "payload_json" not in teaching_action["properties"]
    assert (
        teaching_action["properties"]["payload"]["properties"]["teachings"]["items"]["properties"][
            "criteria"
        ]["additionalProperties"]
        is False
    )
    assert (
        conn.scalar(
            text("SELECT count(*) FROM fin_knowledge WHERE organization_id=:org"),
            {"org": base.split("/")[2]},
        )
        == 0
    )


def test_question_during_revision_keeps_draft_and_ignores_spurious_action(statements, monkeypatch):
    client, _, base, _ = statements
    ids = dimensions(client, base)
    native = {
        "teachings": [
            {
                "title": "Orientação pendente",
                "explanation": "Texto sintético ainda não confirmado.",
                "kind": "RULE",
                "criteria": {"direction": "CREDIT", "description_none": ["NOME SINTETICO"]},
                "suggestion": {"category_id": ids["category_id"]},
            }
        ]
    }
    named = named_rule("Classificação sintética REVENUE")
    calls = provider(
        monkeypatch,
        [
            {"mode": "ANALYZE", "queries": []},
            {
                "answer": "Vou conferir primeiro a descrição, sem trocar a proposta.",
                "action": {"kind": "TEACH", "payload_json": json.dumps(named)},
            },
        ],
    )
    response = client.post(
        base + "/assistant/chat",
        json={
            "messages": [
                {
                    "role": "user",
                    "content": "Quero ajustar a proposta: confirma se o nome aparece abreviado?",
                }
            ],
            "draft_context": {"kind": "TEACH", "payload": native},
        },
    )
    assert response.status_code == 200, response.text
    assert response.json()["proposal_state"] == "keep"
    assert response.json()["action_proposal"] is None
    assert len(calls) == 2
    assert "category_id" not in calls[0]["input"][0]["content"]
    assert "Classificação sintética REVENUE" in calls[0]["input"][0]["content"]


def test_invalid_model_field_is_repaired_internally_not_exposed_to_operator(
    statements, monkeypatch
):
    client, _, base, _ = statements
    dimensions(client, base)
    named = named_rule("Classificação sintética REVENUE")
    invalid = json.loads(json.dumps(named))
    invalid["teachings"][0]["criteria"]["confidence"] = "HIGH"
    calls = provider(
        monkeypatch,
        [
            {"mode": "PREPARE_TEACHING", "queries": []},
            {
                "answer": "Adotarei esse padrão.",
                "action": {"kind": "TEACH", "payload_json": json.dumps(invalid)},
            },
            {
                "answer": "Preparei a orientação para você conferir.",
                "action": {"kind": "TEACH", "payload_json": json.dumps(named)},
            },
        ],
    )
    response = client.post(
        base + "/assistant/chat",
        json={"messages": [{"role": "user", "content": "É isso, podemos usar esse critério."}]},
    )
    assert response.status_code == 200, response.text
    assert response.json()["action_proposal"] is not None
    assert "Extra inputs" not in response.text and "Adotarei" not in response.text
    assert len(calls) == 3
    assert "proposal_repair" in calls[-1]["input"][0]["content"]


def test_failed_repair_preserves_draft_and_never_claims_adoption(statements, monkeypatch):
    client, _, base, _ = statements
    dimensions(client, base)
    provider(
        monkeypatch,
        [
            {"mode": "PREPARE_TEACHING", "queries": []},
            {"answer": "Adotarei esse padrão.", "action": None},
            {"answer": "Preciso definir qual texto será excluído.", "action": None},
        ],
    )
    response = client.post(
        base + "/assistant/chat",
        json={"messages": [{"role": "user", "content": "Pode adotar o que discutimos"}]},
    )
    assert response.status_code == 200, response.text
    assert response.json()["proposal_state"] == "keep"
    assert "Adotarei" not in response.text and "Extra inputs" not in response.text


def test_editable_draft_preserves_only_supported_contents():
    identifier = str(uuid4())
    draft = assistant.DraftContext(
        kind="TEACH",
        payload={
            "teachings": [
                {
                    "title": "Proposta sintética",
                    "explanation": "Ainda aguardando confirmação do operador.",
                    "criteria": {"direction": "CREDIT"},
                    "suggestion": {
                        "category_id": identifier,
                        "expected_version": 0,
                        "notes": None,
                        "movement_kind": "NORMAL",
                    },
                }
            ]
        },
    )
    result = editable_draft(
        draft, {"categories": [{"id": identifier, "name": "Recebimentos sintéticos"}]}, []
    )
    assert result["payload"]["teachings"][0]["suggestion"] == {
        "category": "Recebimentos sintéticos"
    }
    assert "request_key" not in str(result)


def test_value_endings_date_window_and_omitted_groups_are_explicit():
    history = records(4)
    for i, value in enumerate(("201.00", "202.00", "203.00", "203.45")):
        history[i].update(
            direction="DEBIT", amount=Decimal(value), posted_on=date(2026, 11, 25 + i)
        )
    result = run_study(
        history,
        catalogs(),
        empty_query(direction="DEBIT", group_by="ending", day_min=25, day_max=28),
    )
    assert result["total_amount"] == "-809.45"
    assert result["absolute_amount"] == "809.45"
    assert {g["label"] for g in result["groups"]} == {
        "Final 1 · Diretoria",
        "Final 2 · Diretoria",
        "Final 3 · Diretoria",
        "Com centavos · Diretoria",
    }
    assert (
        run_study(
            history,
            catalogs(),
            empty_query(day_min=26, day_max=27, amount_min="202.00", amount_max="203.00"),
        )["matched_records"]
        == 2
    )
    history = records(35)
    for i, row in enumerate(history):
        row["raw_description"] = f"DESCRICAO SINTETICA {i}"
    result = run_study(history, catalogs(), empty_query())
    assert len(result["groups"]) == 20
    assert result["omitted_records"] == 15
    assert result["total_groups"] == 35


def test_generic_learning_opening_is_an_invitation_not_a_failed_command(statements, monkeypatch):
    client, _, base, _ = statements
    calls = provider(
        monkeypatch,
        [
            {
                "mode": "PREPARE_TEACHING",
                "pattern_defined": False,
                "investigate_history": False,
                "queries": [],
            }
        ],
    )
    result = client.post(
        base + "/assistant/chat",
        json={
            "messages": [
                {
                    "role": "user",
                    "content": "Quero transferir um aprendizado sobre reconhecimento de extrato.",
                }
            ]
        },
    ).json()
    assert "Me conta o padrão" in result["answer"]
    assert "título" not in result["answer"] and "proposta válida" not in result["answer"]
    assert result["action_proposal"] is None
    assert len(calls) == 1


def test_lookup_after_learning_opening_uses_category_nature_and_returns_the_data(
    statements, monkeypatch
):
    client, conn, base, _ = statements
    credit = next(r for r in imported(client, base) if r["direction"] == "CREDIT")
    values = dimensions(client, base)
    assert (
        client.put(
            base + "/transactions/" + credit["id"] + "/identification", json=values
        ).status_code
        == 200
    )
    query = empty_query(
        category="Classificação sintética REVENUE", direction="DEBIT", group_by="party"
    )
    provider(
        monkeypatch,
        [
            {
                "mode": "PREPARE_TEACHING",
                "pattern_defined": False,
                "investigate_history": True,
                "queries": [query.model_dump(mode="json")],
            },
            {
                "answer": "Você deseja ensinar um padrão? Preciso que informe os termos na descrição e os critérios para identificação.",
                "action": None,
            },
        ],
    )
    response = client.post(
        base + "/assistant/chat",
        json={
            "messages": [
                {"role": "user", "content": "Quero te ensinar um padrão."},
                {"role": "assistant", "content": "Claro, me conta o que observou."},
                {
                    "role": "user",
                    "content": "Identifique quem foi o pagador das despesas nessa classificação de receita.",
                },
            ]
        },
    )
    assert response.status_code == 200, response.text
    result = response.json()
    assert result["history_evidence"][0]["matched_records"] == 1
    assert result["history_evidence"][0]["filters"]["direction"] == "CREDIT"
    assert "cadastrada como receita" in result["answer"]
    assert "1 registros confirmados" in result["answer"]
    assert "Preciso que informe" not in result["answer"]
    assert result["action_proposal"] is None
    assert (
        conn.scalar(
            text("SELECT count(*) FROM fin_knowledge WHERE organization_id=:org"),
            {"org": base.split("/")[2]},
        )
        == 0
    )


def test_imprecise_nature_does_not_hide_history_or_real_inconsistent_records():
    rows = records()
    result = run_study(rows, catalogs(), empty_query(category="Aporte de Sócio", direction="DEBIT"))
    assert result["matched_records"] == 41
    assert result["filters"]["direction"] == "CREDIT"
    assert result["notices"]
    rows.append({**rows[0], "direction": "DEBIT"})
    inconsistent = run_study(
        rows, catalogs(), empty_query(category="Aporte de Sócio", direction="DEBIT")
    )
    assert inconsistent["matched_records"] == 1
    assert inconsistent["filters"]["direction"] == "DEBIT"
    assert "divergência" in inconsistent["notices"][0]


def test_payer_lookup_can_reveal_bank_text_without_a_customer_link():
    result = run_study(
        records(), catalogs(), empty_query(category="Aporte de Sócio", group_by="party")
    )
    assert result["group_by"] == "description"
    assert result["groups"][0]["label"] == "PIX RECEBIDO RENATO A EXEMPLO"
    assert result["groups"][0]["records"] == 40
    assert "não têm cliente cadastrado" in result["notices"][0]
