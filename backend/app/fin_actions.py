"""Propostas do chat: nomes resolvidos, prévias e comandos com confirmação."""

import hashlib
import json
from uuid import UUID, uuid4

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import text

from app.catalog import lock_organization
from app.fin_knowledge import Teaching, load_knowledge, normalized, validate_teaching
from app.planning import NewEntry, create_entries, occurrence_date, validate_fields

router = APIRouter(prefix="/organizations/{organization_id}/assistant/commands", tags=["Fin"])
DIMENSIONS = {
    "category": ("categories", "category_id"),
    "subcategory": ("subcategories", "subcategory_id"),
    "cost_center": ("cost_centers", "cost_center_id"),
    "party": ("parties", "party_id"),
    "customer_group": ("customer_groups", "customer_group_id"),
    "account": ("bank_accounts", "account_id"),
}


def action_catalogs(connection, org):
    result = {}
    for table in (
        "categories",
        "subcategories",
        "cost_centers",
        "parties",
        "customer_groups",
        "bank_accounts",
    ):
        if table == "subcategories":
            sql = "SELECT s.id,s.name,s.category_id,(s.active AND c.active) AS active FROM subcategories s JOIN categories c ON c.id=s.category_id WHERE c.organization_id=:org"
        else:
            name = (
                "display_name"
                if table == "parties"
                else "label"
                if table == "bank_accounts"
                else "name"
            )
            sql = (
                f"SELECT id,{name} AS name,active"
                + (",kind" if table == "categories" else "")
                + f" FROM {table} WHERE organization_id=:org"
            )
        result[table] = [dict(r) for r in connection.execute(text(sql), {"org": org}).mappings()]
    return result


def resolve_names(values, catalogs):
    if not isinstance(values, dict):
        raise ValueError("Informe os campos da proposta.")
    result = dict(values)
    if "excluded_parties" in result:
        excluded = result.pop("excluded_parties")
        if not isinstance(excluded, list) or len(excluded) > 20:
            raise ValueError("Informe uma lista com até 20 pagadores excluídos.")
        result["excluded_party_ids"] = [
            resolve_names({"party": name}, catalogs)["party_id"] for name in excluded
        ]
    for name, (table, field) in DIMENSIONS.items():
        if name not in result:
            continue
        value = result.pop(name)
        if value is None:
            result[field] = None
            continue
        if not isinstance(value, str) or not value.strip():
            raise ValueError("Informe o nome do cadastro.")
        options = [
            r
            for r in catalogs[table]
            if r.get("active", True) and normalized(r["name"]) == normalized(value)
        ]
        if table == "subcategories" and result.get("category_id"):
            options = [r for r in options if str(r["category_id"]) == str(result["category_id"])]
        if len(options) != 1:
            raise ValueError(
                "O cadastro '"
                + value
                + "' não está disponível ou é ambíguo. Informe a classificação ou o nome exato."
            )
        result[field] = str(options[0]["id"])
        if table == "subcategories" and not result.get("category_id"):
            result["category_id"] = str(options[0]["category_id"])
    return result


def proposal(connection, org, raw, catalogs):
    if not isinstance(raw, dict) or set(raw) != {"kind", "payload_json"}:
        raise ValueError("Proposta inválida.")
    payload = json.loads(raw["payload_json"])
    if raw["kind"] == "KNOWLEDGE_STATE":
        if (
            not isinstance(payload, dict)
            or set(payload) != {"title", "enabled"}
            or type(payload["enabled"]) is not bool
        ):
            raise ValueError("Informe o título e se deseja ativar ou desativar o ensinamento.")
        records = [
            r
            for r in load_knowledge(connection, org, False)
            if normalized(r["payload"]["title"]) == normalized(payload["title"])
            and r["enabled"] != payload["enabled"]
        ]
        if len(records) != 1:
            raise ValueError(
                "Informe o título exato de um único ensinamento que precisa mudar de estado."
            )
        return {
            "kind": "KNOWLEDGE_STATE",
            "title": "Revisar mudança de ensinamento",
            "request_key": str(uuid4()),
            "payload": {
                "id": str(records[0]["id"]),
                "enabled": payload["enabled"],
                "expected_version": records[0]["version"],
            },
        }
    if raw["kind"] == "TEACH":
        if (
            not isinstance(payload, dict)
            or set(payload) != {"teachings"}
            or not isinstance(payload["teachings"], list)
            or not 1 <= len(payload["teachings"]) <= 10
        ):
            raise ValueError("Informe de um a dez ensinamentos.")
        teachings = []
        for item in payload["teachings"]:
            if not isinstance(item, dict):
                raise ValueError("Ensinamento inválido.")
            item = dict(item)
            title = item.pop("replace_title", None)
            if title:
                existing = [
                    r
                    for r in load_knowledge(connection, org)
                    if normalized(r["payload"]["title"]) == normalized(title)
                ]
                if len(existing) != 1:
                    raise ValueError("Informe o título exato do ensinamento a revisar.")
                item["replaces_id"] = str(existing[0]["id"])
                item["expected_version"] = existing[0]["version"]
            item["criteria"] = resolve_names(item["criteria"], catalogs)
            item["suggestion"] = resolve_names(item["suggestion"], catalogs)
            teaching = Teaching.model_validate(item)
            validate_teaching(connection, org, teaching)
            teachings.append(teaching.model_dump(mode="json"))
        return {
            "kind": "TEACH",
            "payload": {"teachings": teachings},
            "request_key": str(uuid4()),
            "title": "Guardar ensinamento"
            if len(teachings) == 1
            else f"Guardar {len(teachings)} ensinamentos",
        }
    if raw["kind"] == "CREATE_ENTRIES":
        entry = NewEntry.model_validate(
            {**resolve_names(payload, catalogs), "request_key": str(uuid4())}
        )
        entries_preview(connection, org, entry)
        return {
            "kind": "CREATE_ENTRIES",
            "payload": entry.model_dump(mode="json"),
            "request_key": str(entry.request_key),
            "title": "Revisar lançamentos",
        }
    raise ValueError("Este comando ainda não está disponível. Nenhuma alteração foi aplicada.")


def readable_teaching(teaching, catalogs):
    names = {str(r["id"]): r["name"] for rows in catalogs.values() for r in rows}
    criteria = teaching.criteria
    conditions = ["Receitas" if criteria.direction == "CREDIT" else "Despesas"]
    labels = {
        "account_id": "Conta",
        "category_id": "Classificação",
        "subcategory_id": "Subclassificação",
        "party_id": "Cliente/Fornecedor",
    }
    for field, label in labels.items():
        if getattr(criteria, field):
            conditions.append(
                label + ": " + names.get(str(getattr(criteria, field)), "Cadastro indisponível")
            )
    if criteria.description_any:
        conditions.append(
            "Descrição contém algum destes termos: " + ", ".join(criteria.description_any)
        )
    if criteria.description_none:
        conditions.append("Descrição não contém: " + ", ".join(criteria.description_none))
    if criteria.excluded_party_ids:
        conditions.append(
            "Cliente/Fornecedor não é: "
            + ", ".join(
                names.get(str(p), "Cadastro indisponível") for p in criteria.excluded_party_ids
            )
        )
    for field, label in (
        ("amount_exact", "Valor exato"),
        ("amount_min", "Valor mínimo"),
        ("amount_max", "Valor máximo"),
    ):
        if getattr(criteria, field) is not None:
            conditions.append(label + ": R$ " + f"{getattr(criteria, field):.2f}".replace(".", ","))
    if criteria.integer_only:
        conditions.append("Somente valores sem centavos")
    if criteria.amount_endings:
        conditions.append(
            "Último dígito dos reais: " + ", ".join(map(str, criteria.amount_endings))
        )
    if criteria.day:
        conditions.append(
            f"Dia de referência: {criteria.day}; tolerância de {criteria.day_tolerance} dia(s)"
        )
    if criteria.shift_weekends:
        conditions.append(
            "Considera sexta/segunda quando a referência cai no fim de semana. Feriados devem ser cobertos pela tolerância informada."
        )
    suggested = {}
    for field in (
        "category_id",
        "subcategory_id",
        "cost_center_id",
        "party_id",
        "customer_group_id",
    ):
        value = getattr(teaching.suggestion, field)
        if value:
            suggested[field] = names.get(str(value), "Cadastro indisponível")
    return {
        "title": teaching.title,
        "kind": teaching.kind,
        "explanation": teaching.explanation,
        "conditions": conditions,
        "suggested": suggested,
    }


def entries_preview(connection, org, payload):
    if payload.frequency == "ONCE" and payload.occurrences != 1:
        raise HTTPException(422, "Lançamento único deve ter uma ocorrência.")
    validate_fields(connection, org, payload)
    try:
        dates = [
            occurrence_date(payload.due_on, payload.frequency, i)
            for i in range(payload.occurrences)
        ]
    except (ValueError, OverflowError) as error:
        raise HTTPException(422, "Confira as datas da recorrência.") from error
    duplicates = [
        dict(r)
        for r in connection.execute(
            text("""
        SELECT id,version,due_on,description,expected_amount FROM planned_entries
        WHERE organization_id=:org AND deleted_at IS NULL AND NOT cancelled
        AND due_on = ANY(CAST(:dates AS date[])) AND direction=:direction
        AND category_id=:category AND subcategory_id=:sub
        AND cost_center_id IS NOT DISTINCT FROM CAST(:center AS uuid)
        AND expected_amount=:amount ORDER BY due_on,id
    """),
            {
                "org": org,
                "dates": dates,
                "direction": payload.direction,
                "category": payload.category_id,
                "sub": payload.subcategory_id,
                "center": payload.cost_center_id,
                "amount": payload.expected_amount,
            },
        ).mappings()
    ]
    signature = hashlib.sha256(
        (payload.model_dump_json() + json.dumps(duplicates, default=str, sort_keys=True)).encode()
    ).hexdigest()
    labels = {
        str(r["id"]): r["name"] for rows in action_catalogs(connection, org).values() for r in rows
    }
    return {
        "dates": dates,
        "count": len(dates),
        "total": f"{payload.expected_amount * len(dates):.2f}",
        "duplicates": duplicates,
        "expected_revision": signature,
        "entry": payload.model_dump(mode="json"),
        "labels": {
            field: labels.get(str(getattr(payload, field)))
            for field in (
                "category_id",
                "subcategory_id",
                "cost_center_id",
                "party_id",
                "account_id",
            )
        },
    }


class ConfirmEntries(BaseModel):
    model_config = ConfigDict(extra="forbid")
    entry: NewEntry
    expected_revision: str = Field(min_length=64, max_length=64)
    confirm_duplicates: bool = False


@router.post("/entries/preview")
def preview_entries(organization_id: UUID, payload: NewEntry, request: Request):
    with request.app.state.database.connect() as connection:
        lock_organization(connection, organization_id)
        return entries_preview(connection, organization_id, payload)


@router.post("/entries/confirm")
def confirm_entries(organization_id: UUID, payload: ConfirmEntries, request: Request):
    with request.app.state.database.begin() as connection:
        lock_organization(connection, organization_id)
        prior = connection.scalar(
            text("SELECT 1 FROM planned_series WHERE organization_id=:org AND request_key=:key"),
            {"org": organization_id, "key": payload.entry.request_key},
        )
        if prior:
            return create_entries(connection, organization_id, payload.entry)
        preview = entries_preview(connection, organization_id, payload.entry)
        if preview["expected_revision"] != payload.expected_revision:
            raise HTTPException(409, "Os lançamentos mudaram. Confira a prévia novamente.")
        if preview["duplicates"] and not payload.confirm_duplicates:
            raise HTTPException(422, "Confira os lançamentos semelhantes antes de confirmar.")
        return create_entries(connection, organization_id, payload.entry)


def editable_draft(draft, catalogs, knowledge):
    """Keep transport/default model fields out of the model's editable teaching format."""
    if not draft:
        return None
    result = {"kind": draft.kind, "payload": json.loads(json.dumps(draft.payload))}
    names = {str(r["id"]): r["name"] for rows in catalogs.values() for r in rows}
    keys = {field: name for name, (_, field) in DIMENSIONS.items()}

    def named(values):
        return {
            keys.get(k, k): names.get(str(v), v) if k in keys and v else v
            for k, v in values.items()
        }

    if draft.kind == "TEACH":
        teachings = []
        for item in draft.payload.get("teachings", []):
            try:
                teaching = Teaching.model_validate(item)
            except ValueError as error:
                raise HTTPException(
                    422,
                    "A proposta anterior está incompleta. Reabra sua revisão ou descreva o ajuste desejado.",
                ) from error
            criteria = teaching.criteria.model_dump(mode="json", exclude_none=True)
            excluded = criteria.pop("excluded_party_ids", [])
            if excluded:
                criteria["excluded_parties"] = [
                    names.get(str(p), "Cadastro indisponível") for p in excluded
                ]
            suggestion = teaching.suggestion.model_dump(
                mode="json",
                include={
                    "party_id",
                    "category_id",
                    "subcategory_id",
                    "cost_center_id",
                    "customer_group_id",
                },
                exclude_none=True,
            )
            replacement = next(
                (
                    r["payload"]["title"]
                    for r in knowledge
                    if str(r["id"]) == str(teaching.replaces_id)
                ),
                None,
            )
            teachings.append(
                {
                    "title": teaching.title,
                    "explanation": teaching.explanation,
                    "kind": teaching.kind,
                    "criteria": named(criteria),
                    "suggestion": named(suggestion),
                    "replace_title": replacement,
                }
            )
        result["payload"] = {"teachings": teachings}
    elif draft.kind == "CREATE_ENTRIES":
        result["payload"] = named({k: v for k, v in draft.payload.items() if k != "request_key"})
    elif draft.kind == "KNOWLEDGE_STATE":
        existing = next(
            (r for r in knowledge if str(r["id"]) == str(draft.payload.get("id"))), None
        )
        result["payload"] = {
            "title": existing["payload"]["title"] if existing else "Ensinamento indisponível",
            "enabled": draft.payload.get("enabled"),
        }
    return result


ACTION_INSTRUCTIONS = """
Você pode PREPARAR propostas, nunca executar nem afirmar que salvou. Uma sugestão clara sobre como o negócio funciona já permite preparar uma prévia, sem comando especial. Perguntas investigativas têm action null, preservando a proposta em discussão.
Retorne JSON com answer e action. action é null, {"kind":"TEACH","payload":{"teachings":[...]}} ou {"kind":"CREATE_ENTRIES","payload":{...}} ou {"kind":"KNOWLEDGE_STATE","payload_json":"JSON serializado"}.
KNOWLEDGE_STATE permite ativar/desativar um ensinamento: {"title":"título exato","enabled":false}. Só proponha quando o usuário pedir claramente essa mudança.
TEACH: usuário orienta um critério definido no diálogo. Use o objeto payload estruturado (não uma string JSON), que contém {"teachings":[
{"title":"título curto","explanation":"o que foi ensinado e seu escopo","kind":"RULE|PATTERN",
"criteria":{"direction":"CREDIT|DEBIT","category":"nome opcional","subcategory":"nome opcional","party":"nome opcional","account":"nome opcional",
"description_any":["termos literais alternativos"],"description_none":["exclusões literais"],"excluded_parties":["nomes exatos de pagadores excluídos, quando conhecidos"],"amount_exact":null,"amount_min":null,"amount_max":null,
"integer_only":false,"amount_endings":[],"day":null,"day_tolerance":0,"shift_weekends":false},
"suggestion":{"category":"nome opcional","subcategory":"nome opcional","cost_center":"nome opcional","party":"nome opcional","customer_group":"nome opcional"},
"replace_title":null}]}.
Use somente nomes exatos e ativos do catálogo; não invente IDs/cadastros. Ensinamentos são específicos desta organização.
Critérios são combinados por E; description_any é OU entre termos literais. Sem termos, o critério vale para qualquer descrição do escopo.
Não transforme "somente acontece com X" em "todo X é isso". Explique/consulte exceções. Nome não encontrado pode ser condição literal na descrição, sem criar cliente.
Exclusão de pagador cadastrado deve usar excluded_parties, combinada com description_none para o nome no extrato quando necessário. Sem pagador reconhecido, ainda pode haver sugestão parcial para revisão; não obrigue identificar cliente primeiro.
RULE é regra explícita ("final 3 significa ..."); PATTERN é tendência ("normalmente perto do dia 25"), com tolerância perguntada se indefinida.
Quando a orientação já estiver definida, devolva a action TEACH na mesma resposta. Não diga "preparei" sem action. Não espere o usuário pedir para gravar. Se duas orientações ainda não confirmadas foram discutidas, inclua as duas em teachings. Não descarte a primeira ao discutir a segunda. Para confiabilidade média use kind PATTERN, sem adicionar campo confidence; para regra inequívoca use RULE. Campos opcionais sem valor são null ou listas vazias.
Todas as sugestões permanecem pendentes. Regra confirmada pode prevalecer sobre frequência; tendência é média e requer revisão.
Valor com terminação é o último dígito da parte em reais; só inclua integer_only quando o usuário confirmar ausência de centavos.
Datas: day=dia do mês e day_tolerance=janela em dias corridos; shift_weekends permite sexta/segunda para referência em fim de semana.
Não prometa calendário de feriados: explique que deve estar coberto na janela. Não invente tolerância ou data.
payment_patterns contém distribuições calculadas de dias e valores sobre todo o histórico confirmado do escopo, incluindo terminações inteiras por centro de custos.
Pode propor uma janela a partir dessas contagens se explicar que é proposta para validação; não confunda ocorrência com causalidade.
Limite cada regra à classificação/subclassificação explicitamente discutida e ao sentido crédito/débito.
Uma regra pode sugerir um único campo; não exija que todos sejam conhecidos. Várias terminações com saídas diferentes pedem regras separadas na mesma proposta.
CREATE_ENTRIES: usuário pediu criar receita/despesa prevista, única ou recorrente. Use payload estruturado, sem string JSON:
{"description":"...","due_on":"AAAA-MM-DD","direction":"CREDIT|DEBIT","expected_amount":"500.00",
"frequency":"ONCE|WEEKLY|MONTHLY|YEARLY","occurrences":12,"category":"nome","subcategory":"nome",
"cost_center":"nome ou null","party":null,"account":null,"notes":null}.
"estimated_value" é uma flag booleana: true somente quando o operador disser que o valor é aproximado, estimado ou uma provisão; por padrão false. Recorrência sozinha não significa valor estimado. Preserve essa flag nas revisões do pedido.
Pergunte somente os dados que faltam. Não invente valor, data inicial, quantidade, classificações ou centro.
Quando faltar dado obrigatório, use action null e faça uma pergunta curta pelos dados ausentes, retomando os demais dados do diálogo. Dia 25 define o dia mensal, mas sozinho não define o mês de início; não escolha um mês por conta própria.
Exemplo: "Conta de Luz por 4 meses, dia 25, Despesas Estruturais > Conta de Luz, sem CC e conta bancária" pede apenas valor e mês inicial. Não peça centro de custos, conta ou cliente: são opcionais e "sem CC" é uma decisão válida. Ao receber "500 reais, começando em dezembro", retome todo o pedido e prepare as quatro ocorrências sem fazer o operador repetir.
Não use o grupo aberto no Fluxo de Caixa como classificação de um novo lançamento explicitamente diferente. Um pedido de criar obrigação não é uma alteração da estimativa do fluxo.
today é a data atual do sistema; use-a para interpretar datas relativas que o usuário definir claramente.
unconfirmed_proposal é a proposta anterior em revisão, ainda não gravada. Use-a para entender pedidos como "troque o valor" ou "aumente a janela"; devolva a proposta completa corrigida para nova confirmação. Se o usuário apenas pedir para conferir um dado, responda primeiro com a consulta, sem forçar reconstrução do ensinamento. Não pergunte 'quer que eu prepare?' quando a orientação e a intenção de ensinar já estão claras.
Classificações podem ser resolvidas por nomes citados ou padrão inequívoco do histórico disponível, sempre mostrando a proposta. Se houver ambiguidade, pergunte.
Conta e cliente são opcionais. Não confunda previsão com movimento bancário realizado.
Retorne no máximo uma action por resposta. Não prepare comando financeiro para uma pergunta meramente conceitual.
Se tratar de várias ações distintas, faça em sequência; não invente comandos de excluir/baixar/atualizar em massa.
active_teachings contém ensinamentos confirmados: use-os ao explicar e analisar, distinguindo regra de tendência e citando os títulos.
Para revisar um ensinamento existente, use replace_title exato e formule a versão completa; o operador vai revisar e confirmar.
Perguntas consultivas e dicas usam os fatos de historical_analysis e cash_flow. Não finja consultas que o contexto não contém.
Quando cash_flow_read_only for true, use o fluxo apenas para análise e dicas; proposal deve ser null. Para revisar a projeção, oriente abrir Gerencial → Fluxo de Caixa.
"""
