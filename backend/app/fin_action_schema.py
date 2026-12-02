"""Typed model output for teachings; execution still requires server validation and confirmation."""

import json


def object_schema(properties):
    return {
        "type": "object",
        "additionalProperties": False,
        "required": list(properties),
        "properties": properties,
    }


def answer_schema(cash_flow=False):
    name = {"type": ["string", "null"]}
    terms = {"type": "array", "items": {"type": "string"}}
    criteria = object_schema(
        {
            "direction": {"type": "string", "enum": ["CREDIT", "DEBIT"]},
            **{k: name for k in ("category", "subcategory", "party", "account")},
            **{k: terms for k in ("description_any", "description_none", "excluded_parties")},
            **{k: name for k in ("amount_exact", "amount_min", "amount_max")},
            "integer_only": {"type": "boolean"},
            "amount_endings": {"type": "array", "items": {"type": "integer"}},
            "day": {"type": ["integer", "null"]},
            "day_tolerance": {"type": "integer"},
            "shift_weekends": {"type": "boolean"},
        }
    )
    teaching = object_schema(
        {
            "title": {"type": "string"},
            "explanation": {"type": "string"},
            "kind": {"type": "string", "enum": ["RULE", "PATTERN"]},
            "criteria": criteria,
            "suggestion": object_schema(
                {
                    k: name
                    for k in ("category", "subcategory", "cost_center", "party", "customer_group")
                }
            ),
            "replace_title": name,
        }
    )
    properties = {
        "answer": {"type": "string"},
        "action": {
            "anyOf": [
                {"type": "null"},
                object_schema(
                    {
                        "kind": {"type": "string", "enum": ["TEACH"]},
                        "payload": object_schema(
                            {"teachings": {"type": "array", "items": teaching}}
                        ),
                    }
                ),
                object_schema(
                    {
                        "kind": {"type": "string", "enum": ["KNOWLEDGE_STATE"]},
                        "payload_json": {"type": "string"},
                    }
                ),
                object_schema(
                    {
                        "kind": {"type": "string", "enum": ["CREATE_ENTRIES"]},
                        "payload": object_schema(
                            {
                                "estimated_value": {"type": "boolean"},
                                **{
                                    k: name
                                    for k in (
                                        "description",
                                        "due_on",
                                        "expected_amount",
                                        "category",
                                        "subcategory",
                                        "cost_center",
                                        "party",
                                        "account",
                                        "notes",
                                    )
                                },
                                "direction": {
                                    "type": ["string", "null"],
                                    "enum": ["CREDIT", "DEBIT", None],
                                },
                                "frequency": {
                                    "type": ["string", "null"],
                                    "enum": ["ONCE", "WEEKLY", "MONTHLY", "YEARLY", None],
                                },
                                "occurrences": {"type": ["integer", "null"]},
                            }
                        ),
                    }
                ),
            ]
        },
    }
    if cash_flow:
        properties["proposal"] = {
            "anyOf": [
                {"type": "null"},
                object_schema(
                    {
                        "refs": {"type": "array", "items": {"type": "string"}},
                        "from_on": {"type": "string"},
                        "until_on": {"type": "string"},
                        "operation": {
                            "type": "string",
                            "enum": ["EXCLUDE", "PERCENT", "AMOUNT", "FIXED", "RESET"],
                        },
                        "value": {"type": ["number", "null"]},
                        "reason": {"type": "string"},
                    }
                ),
            ]
        }
    return object_schema(properties)


def normalize_action(raw):
    if (
        isinstance(raw, dict)
        and raw.get("kind") in ("TEACH", "CREATE_ENTRIES")
        and set(raw) == {"kind", "payload"}
    ):
        return {"kind": raw["kind"], "payload_json": json.dumps(raw["payload"], ensure_ascii=False)}
    return raw


def entry_clarification(raw):
    """Missing command inputs are a conversation, never a failed financial proposal."""
    if not isinstance(raw, dict) or raw.get("kind") != "CREATE_ENTRIES":
        return None
    try:
        payload = json.loads(raw["payload_json"])
    except (KeyError, ValueError, TypeError):
        return None
    if not isinstance(payload, dict):
        return None
    labels = {
        "expected_amount": "o valor de cada lançamento",
        "due_on": "a data do primeiro vencimento (ou o mês de início)",
        "description": "a descrição",
        "direction": "se é receita ou despesa",
        "category": "a classificação",
        "subcategory": "a subclassificação",
        "frequency": "a frequência",
        "occurrences": "a quantidade de lançamentos",
    }
    missing = [label for field, label in labels.items() if payload.get(field) in (None, "")]
    if not missing:
        return None
    return (
        "Para preparar a prévia, falta informar "
        + "; ".join(missing)
        + ". Os demais dados do pedido serão mantidos."
    )
