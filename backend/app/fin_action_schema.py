"""Typed model output for teachings; execution still requires server validation and confirmation."""

import json


def object_schema(properties):
    return {
        "type": "object",
        "additionalProperties": False,
        "required": list(properties),
        "properties": properties,
    }


def answer_schema():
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
    return object_schema(
        {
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
                            "kind": {
                                "type": "string",
                                "enum": ["CREATE_ENTRIES", "KNOWLEDGE_STATE"],
                            },
                            "payload_json": {"type": "string"},
                        }
                    ),
                ]
            },
        }
    )


def normalize_action(raw):
    if isinstance(raw, dict) and raw.get("kind") == "TEACH" and set(raw) == {"kind", "payload"}:
        return {"kind": "TEACH", "payload_json": json.dumps(raw["payload"], ensure_ascii=False)}
    return raw
