"""Identificações gerenciais versionadas, separadas do registro bancário."""

import json
from datetime import datetime
from typing import Literal
from uuid import UUID
from zoneinfo import ZoneInfo

from fastapi import APIRouter, HTTPException, Query, Request
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import text

from app.catalog import lock_organization
from app.filter_selection import choices
from app.filter_selection import ids as selected_ids
from app.statements import actor
from app.suggestion_memory import MEMORY_IS_CURRENT

router = APIRouter(prefix="/organizations/{organization_id}/transactions", tags=["Transações"])
IDENT_FIELDS = (
    "party_id",
    "category_id",
    "subcategory_id",
    "cost_center_id",
    "movement_kind",
    "customer_group_id",
)
LATEST = """
    LEFT JOIN LATERAL (
        SELECT * FROM transaction_identifications i
        WHERE i.transaction_id = t.id ORDER BY version DESC LIMIT 1
    ) i ON true
"""
MANAGERIAL = """ LEFT JOIN managerial_identifications i ON i.transaction_id=t.id """
ACTIVE_PLANNED_LINK = """EXISTS (
    SELECT 1 FROM entry_settlements l JOIN planned_entries e ON e.id=l.entry_id
    WHERE l.transaction_id=t.id AND e.organization_id=:org
    AND NOT EXISTS(SELECT 1 FROM settlement_reversals r WHERE r.settlement_id=l.id)
)"""


class Identification(BaseModel):
    model_config = ConfigDict(extra="forbid")
    party_id: UUID | None = None
    customer_group_id: UUID | None = None
    category_id: UUID | None = None
    subcategory_id: UUID | None = None
    cost_center_id: UUID | None = None
    movement_kind: Literal["NORMAL", "AUTOMATIC_PROCESS", "INTERNAL_TRANSFER"] = "NORMAL"
    notes: str | None = Field(default=None, max_length=4000)
    expected_version: int = Field(default=0, ge=0)
    suggestion_id: UUID | None = None


def transaction(connection, organization_id, transaction_id):
    result = (
        connection.execute(
            text(
                """
        SELECT t.*, i.version, i.party_id, i.category_id, i.subcategory_id,
            i.cost_center_id, i.movement_kind, i.notes, i.method, i.customer_group_id
        FROM active_bank_transactions t JOIN bank_accounts a ON a.id = t.account_id
    """
                + LATEST
                + """
        WHERE t.id = :id AND a.organization_id = :org
    """
            ),
            {"id": transaction_id, "org": organization_id},
        )
        .mappings()
        .one_or_none()
    )
    if result is None:
        raise HTTPException(404, "Movimento não encontrado.")
    return dict(result)


def normalize_identification(payload):
    if payload.movement_kind == "AUTOMATIC_PROCESS":
        return payload.model_copy(
            update={key: None for key in (*IDENT_FIELDS[:4], "customer_group_id")}
        )
    return payload


def validate_identification(
    connection, organization_id, payload, require_complete=True, direction=None
):
    payload = normalize_identification(payload)
    values = payload.model_dump()
    if payload.customer_group_id:
        if payload.party_id:
            raise HTTPException(
                422,
                "Identifique o cliente específico ou apenas o grupo, sem escolher uma loja arbitrária.",
            )
        if direction != "CREDIT" or payload.movement_kind != "NORMAL":
            raise HTTPException(422, "Grupo de clientes é usado apenas em receitas normais.")
        if not connection.scalar(
            text("SELECT 1 FROM customer_groups WHERE id=:id AND organization_id=:org AND active"),
            {"id": payload.customer_group_id, "org": organization_id},
        ):
            raise HTTPException(422, "Selecione um grupo ativo desta organização.")
    if (
        require_complete
        and payload.movement_kind == "NORMAL"
        and any(not values[key] for key in ("category_id", "subcategory_id", "cost_center_id"))
    ):
        raise HTTPException(
            422,
            "Informe classificação, subclassificação e centro de custos.",
        )
    checks = (
        ("party_id", "parties"),
        ("category_id", "categories"),
        ("cost_center_id", "cost_centers"),
    )
    for field, table in checks:
        if values[field] and not connection.scalar(
            text(f"SELECT 1 FROM {table} WHERE id = :id AND organization_id = :org AND active"),
            {"id": values[field], "org": organization_id},
        ):
            raise HTTPException(422, "Selecione cadastros ativos desta organização.")
    if values["category_id"]:
        expected_kind = (
            "NEUTRAL"
            if payload.movement_kind == "INTERNAL_TRANSFER"
            else "REVENUE"
            if direction == "CREDIT"
            else "EXPENSE"
            if direction == "DEBIT"
            else None
        )
        if (
            expected_kind
            and connection.scalar(
                text("SELECT kind FROM categories WHERE id=:id"),
                {"id": values["category_id"]},
            )
            != expected_kind
        ):
            label = {
                "NEUTRAL": "neutra",
                "REVENUE": "de receita",
                "EXPENSE": "de despesa",
            }[expected_kind]
            raise HTTPException(
                422, "Selecione uma classificação " + label + " para este tratamento."
            )
    if values["subcategory_id"] and not connection.scalar(
        text("""
        SELECT 1 FROM subcategories s JOIN categories c ON c.id = s.category_id
        WHERE s.id = :id AND s.category_id = :category AND c.organization_id = :org
            AND s.active AND c.active
    """),
        {
            "id": values["subcategory_id"],
            "category": values["category_id"],
            "org": organization_id,
        },
    ):
        raise HTTPException(422, "A subclassificação não pertence à classificação escolhida.")
    return values


def save_identification(
    connection, organization_id, record, payload, method="OPERATOR", apply_allocation=True
):
    payload = normalize_identification(payload)
    values = validate_identification(
        connection, organization_id, payload, direction=record["direction"]
    )
    version = record.get("version") or 0
    if version != payload.expected_version:
        raise HTTPException(
            409, "O movimento foi identificado por outro operador. Atualize a lista."
        )
    if payload.suggestion_id:
        suggestion = connection.execute(
            text("""
            SELECT payload FROM transaction_suggestions
            WHERE id = :id AND transaction_id = :tx AND organization_id = :org
        """),
            {"id": payload.suggestion_id, "tx": record["id"], "org": organization_id},
        ).scalar()
        if not suggestion:
            raise HTTPException(422, "Sugestão inválida.")
        if all(
            str(suggestion.get(key) or "") == str(values.get(key) or "") for key in IDENT_FIELDS
        ):
            method = "AI_CONFIRMED"
    actor_id = actor(connection)
    current = connection.scalar(
        text("""
        INSERT INTO transaction_identifications(
            transaction_id, organization_id, version, party_id, category_id, subcategory_id,
            cost_center_id, movement_kind, notes, method, actor_id, customer_group_id
        ) VALUES (:tx, :org, :version, :party_id, :category_id, :subcategory_id,
            :cost_center_id, :movement_kind, :notes, :method, :actor, :customer_group_id) RETURNING id
    """),
        {
            **{key: values[key] for key in (*IDENT_FIELDS, "notes")},
            "tx": record["id"],
            "org": organization_id,
            "version": version + 1,
            "method": method,
            "actor": actor_id,
        },
    )
    connection.execute(
        text("""
        INSERT INTO audit_events(organization_id, actor_id, entity_type, entity_id, action, new_json)
        VALUES (:org, :actor, 'transaction_identifications', :id, 'identify', CAST(:data AS jsonb))
    """),
        {
            "org": organization_id,
            "actor": actor_id,
            "id": current,
            "data": json.dumps(
                {
                    "transaction_id": str(record["id"]),
                    "version": version + 1,
                    "method": method,
                }
            ),
        },
    )
    pending = []
    if apply_allocation:
        from app.allocation_rules import apply_for_transaction

        pending = apply_for_transaction(connection, organization_id, record["id"])
    return {"version": version + 1, "allocation_pending": pending}


@router.put("/{transaction_id}/identification")
def identify(
    organization_id: UUID,
    transaction_id: UUID,
    payload: Identification,
    request: Request,
):
    with request.app.state.database.begin() as connection:
        lock_organization(connection, organization_id)
        record = transaction(connection, organization_id, transaction_id)
        from app.planning import ACTIVE_LINK

        if connection.execute(
            text(ACTIVE_LINK), {"org": organization_id, "tx": transaction_id}
        ).first():
            raise HTTPException(
                409,
                "Desvincule o lançamento antes de alterar a identificação diretamente.",
            )
        from app.receipt_distribution import current_distribution

        if current_distribution(connection, organization_id, transaction_id):
            raise HTTPException(409, "Revise este movimento pela distribuição de recebimentos.")
        return save_identification(connection, organization_id, record, payload)


@router.get("/periods")
def transaction_periods(organization_id: UUID, request: Request, account_id: str | None = None):
    """Unfiltered source history bounds, independent of pagination and identification."""
    with request.app.state.database.connect() as connection:
        if not connection.scalar(
            text("SELECT 1 FROM organizations WHERE id=:org"), {"org": organization_id}
        ):
            raise HTTPException(404, "Organização não encontrada.")
        return dict(
            connection.execute(
                text("""SELECT min(t.posted_on) AS first, max(t.posted_on) AS last
                FROM active_bank_transactions t JOIN bank_accounts a ON a.id=t.account_id
                WHERE a.organization_id=:org AND t.posted_on<=:today
                AND (CAST(:account AS uuid[]) IS NULL OR a.id=ANY(CAST(:account AS uuid[])))"""),
                {
                    "org": organization_id,
                    "account": selected_ids(account_id),
                    "today": datetime.now(ZoneInfo("America/Sao_Paulo")).date(),
                },
            )
            .mappings()
            .one()
        )


@router.get("")
def list_transactions(
    organization_id: UUID,
    request: Request,
    transaction_id: UUID | None = None,
    account_id: str | None = None,
    statement_id: str | None = None,
    category_id: str | None = None,
    subcategory_id: str | None = None,
    party_id: str | None = None,
    cost_center_id: str | None = None,
    cost_center_group_id: str | None = None,
    state: str = "pending",
    query: str = Query(default="", max_length=200),
    start: str | None = None,
    end: str | None = None,
    direction: Literal["CREDIT", "DEBIT"] | None = None,
    page: int = Query(default=1, ge=1),
    sort_by: Literal[
        "date", "account", "description", "amount", "identification", "category", "subcategory"
    ] = "date",
    sort_order: Literal["asc", "desc"] = "desc",
    selection_only: bool = False,
    after_id: UUID | None = None,
):
    from datetime import date

    try:
        start_date = date.fromisoformat(start) if start else None
        end_date = date.fromisoformat(end) if end else None
    except ValueError as error:
        raise HTTPException(422, "Data inválida.") from error
    if start_date and end_date and end_date < start_date:
        raise HTTPException(422, "O fim do período deve ser igual ou posterior ao início.")
    params = {
        "org": organization_id,
        "transaction_id": transaction_id,
        "account": selected_ids(account_id),
        "statement": selected_ids(statement_id),
        "category": selected_ids(category_id),
        "subcategory": selected_ids(subcategory_id),
        "party": selected_ids(party_id),
        "cost_center": selected_ids(cost_center_id),
        "center_group": selected_ids(cost_center_group_id),
        "query": "%" + query.strip() + "%",
        "start": start_date,
        "end": end_date,
        "direction": direction,
        "offset": (page - 1) * 100,
    }
    conditions = """
        WHERE a.organization_id = :org
        AND (CAST(:transaction_id AS uuid) IS NULL OR t.id=:transaction_id)
        AND (CAST(:account AS uuid[]) IS NULL OR a.id=ANY(CAST(:account AS uuid[])))
        AND (CAST(:statement AS uuid[]) IS NULL OR t.import_file_id=ANY(CAST(:statement AS uuid[])))
        AND (CAST(:category AS uuid[]) IS NULL OR EXISTS(SELECT 1 FROM managerial_identifications mi WHERE mi.transaction_id=t.id AND mi.category_id=ANY(CAST(:category AS uuid[]))))
        AND (CAST(:subcategory AS uuid[]) IS NULL OR EXISTS(SELECT 1 FROM managerial_identifications mi WHERE mi.transaction_id=t.id AND mi.subcategory_id=ANY(CAST(:subcategory AS uuid[]))))
        AND (CAST(:party AS uuid[]) IS NULL OR EXISTS(SELECT 1 FROM managerial_identifications mi WHERE mi.transaction_id=t.id AND mi.party_id=ANY(CAST(:party AS uuid[]))))
        AND (CAST(:cost_center AS uuid[]) IS NULL
            OR EXISTS(SELECT 1 FROM managerial_identifications mi WHERE mi.transaction_id=t.id AND mi.cost_center_id=ANY(CAST(:cost_center AS uuid[])))
            OR EXISTS(SELECT 1 FROM base_managerial_identifications bi WHERE bi.transaction_id=t.id AND bi.cost_center_id=ANY(CAST(:cost_center AS uuid[]))))
        AND (CAST(:start AS date) IS NULL OR t.posted_on >= :start)
        AND (CAST(:end AS date) IS NULL OR t.posted_on <= :end)
        AND (CAST(:direction AS text) IS NULL OR t.direction = :direction)
        AND (t.raw_description ILIKE :query OR COALESCE(t.raw_counterparty, '') ILIKE :query)
    """
    states = choices(state, {"all", "pending", "identified", "suggested", "linked"})
    if "all" not in states:
        state_sql = {
            "pending": "(i.id IS NULL OR i.method='UNDONE') AND t.editable",
            "identified": "(i.id IS NOT NULL AND i.method<>'UNDONE')",
            "linked": "(i.id IS NOT NULL AND i.method<>'UNDONE') AND " + ACTIVE_PLANNED_LINK,
            "suggested": "(i.id IS NULL OR i.method='UNDONE') AND s.id IS NOT NULL",
        }
        conditions += " AND (" + " OR ".join("(" + state_sql[item] + ")" for item in states) + ")"
    source_table = "(SELECT b.*, TRUE AS editable FROM active_bank_transactions b)"
    if statement_id:
        # Visão do arquivo: uma representação por linha, ligada ao movimento canônico quando conhecido.
        source_table = """
            (SELECT COALESCE(b.id, r.id) AS id, f.bank_account_id AS account_id,
                r.import_file_id, r.source_row,
                CAST(r.original_data->>'posted_on' AS date) AS posted_on,
                r.original_data->>'direction' AS direction,
                CAST(r.original_data->>'amount' AS numeric) AS amount,
                'BRL'::text AS currency, r.original_data->>'description' AS raw_description,
                NULL::text AS raw_counterparty,
                jsonb_build_object(
                    'data', r.original_data->>'posted_on',
                    'historico', r.original_data->>'description',
                    'documento', r.original_data->>'document',
                    'saldo', r.original_data->>'balance'
                ) AS raw_payload,
                r.transaction_id IS NOT NULL AS editable
            FROM statement_rows r JOIN import_files f ON f.id=r.import_file_id
            LEFT JOIN active_bank_transactions b ON b.id=r.transaction_id
            WHERE r.import_file_id=ANY(CAST(:statement AS uuid[])) AND NOT EXISTS (
                SELECT 1 FROM transaction_exclusions x WHERE x.transaction_id=r.transaction_id
            ))
        """
    joins = (
        f"""
        FROM {source_table} t JOIN bank_accounts a ON a.id = t.account_id
    """
        + LATEST
        + """
        LEFT JOIN LATERAL (
            SELECT * FROM (SELECT * FROM transaction_suggestions s WHERE s.transaction_id = t.id
            ORDER BY created_at DESC, id LIMIT 1) s WHERE
        """
        + MEMORY_IS_CURRENT
        + """
        ) s ON (i.method IS DISTINCT FROM 'UNDONE' OR s.created_at>i.created_at)
    """
    )
    # Identificadores e expressões vêm exclusivamente desta lista interna.
    # O valor é ordenado com sinal, tal como aparece no extrato.
    sort_columns = {
        "date": "t.posted_on",
        "account": "lower(a.label)",
        "description": "lower(t.raw_description)",
        "category": "(SELECT lower(c.name) FROM categories c WHERE c.id=i.category_id)",
        "subcategory": "(SELECT lower(c.name) FROM subcategories c WHERE c.id=i.subcategory_id)",
        "amount": "CASE WHEN t.direction='DEBIT' THEN -t.amount ELSE t.amount END",
        "identification": f"""CASE WHEN NOT t.editable THEN 'Já existente'
            WHEN (i.id IS NOT NULL AND i.method<>'UNDONE') AND {ACTIVE_PLANNED_LINK} THEN 'Vinculado'
            WHEN (i.id IS NOT NULL AND i.method<>'UNDONE') THEN CASE i.movement_kind
                WHEN 'AUTOMATIC_PROCESS' THEN 'Processos Automáticos'
                WHEN 'INTERNAL_TRANSFER' THEN 'Transferência própria'
                ELSE CASE WHEN i.method='PATTERN' THEN 'Automático' ELSE 'Identificado' END END
            WHEN s.id IS NOT NULL THEN 'Sugestão da IA' ELSE 'Pendente' END""",
    }
    ordering = (
        " ORDER BY "
        + sort_columns[sort_by]
        + " "
        + sort_order.upper()
        + ", t.posted_on DESC, lower(a.label), t.import_file_id, t.source_row, t.id"
    )
    pagination = " LIMIT 100 OFFSET :offset"
    with request.app.state.database.connect() as connection:
        if not connection.scalar(
            text("SELECT 1 FROM organizations WHERE id = :org"),
            {"org": organization_id},
        ):
            raise HTTPException(404, "Organização não encontrada.")
        if params["center_group"]:
            if connection.scalar(
                text(
                    "SELECT count(*) FROM cost_center_groups WHERE organization_id=:org AND id=ANY(CAST(:center_group AS uuid[]))"
                ),
                params,
            ) != len(params["center_group"]):
                raise HTTPException(422, "Selecione agrupamentos desta organização.")
            conditions += """ AND (EXISTS(SELECT 1 FROM managerial_identifications gi JOIN cost_centers gc ON gc.id=gi.cost_center_id WHERE gi.transaction_id=t.id AND gc.cost_center_group_id=ANY(CAST(:center_group AS uuid[])))
                OR EXISTS(SELECT 1 FROM base_managerial_identifications gi JOIN cost_centers gc ON gc.id=gi.cost_center_id WHERE gi.transaction_id=t.id AND gc.cost_center_group_id=ANY(CAST(:center_group AS uuid[]))))"""
        count = connection.scalar(text("SELECT count(*) " + joins + conditions), params)
        if selection_only:
            ids = (
                connection.execute(
                    text("SELECT DISTINCT t.id " + joins + conditions + " AND t.editable"),
                    params,
                )
                .scalars()
                .all()
            )
            return {"ids": ids, "total": len(ids)}
        if after_id is not None:
            # Resolve the successor before saving can remove/reorder the current row.
            # Use the same complete filtered order, including its stable tie breakers.
            params["after_id"] = after_id
            successor = (
                connection.execute(
                    text(
                        "WITH ordered AS (SELECT t.id, t.editable, row_number() OVER ("
                        + ordering
                        + ") AS position "
                        + joins
                        + conditions
                        + """ ) SELECT id, position FROM ordered
                        WHERE editable AND position > (
                            SELECT min(position) FROM ordered WHERE id=:after_id
                        ) ORDER BY position LIMIT 1"""
                    ),
                    params,
                )
                .mappings()
                .first()
            )
            if successor is None:
                return {"total": count, "page": page, "rows": []}
            params["following_id"] = successor["id"]
            conditions += " AND t.id=:following_id"
            pagination = " LIMIT 1"
            removed_current = 1 if state in ("pending", "suggested") else 0
            page = max(1, (successor["position"] - 1 - removed_current) // 100 + 1)
        rows = connection.execute(
            text(
                """
            SELECT t.id, t.account_id, t.import_file_id, t.source_row, t.editable,
                (SELECT f.file_name FROM import_files f WHERE f.id=t.import_file_id) AS file_name,
                a.label AS account_label, t.posted_on, t.direction,
                t.amount, t.currency, t.raw_description, t.raw_payload,
                COALESCE(i.version, 0) AS version, i.party_id, i.category_id, i.subcategory_id,
                i.cost_center_id, i.movement_kind, i.notes, i.method, i.customer_group_id,
                CASE WHEN NOT t.editable THEN 'duplicate' WHEN (i.id IS NOT NULL AND i.method<>'UNDONE') THEN 'identified'
                    WHEN s.id IS NOT NULL THEN 'suggested' ELSE 'pending' END AS state,
                (SELECT count(DISTINCT mi.rateio_application_id) FROM managerial_identifications mi WHERE mi.transaction_id=t.id AND mi.rateio_application_id IS NOT NULL) AS rateio_count,
                s.id AS suggestion_id, s.payload AS suggestion, s.reason, s.confidence,
                (SELECT count(*) FROM receipt_allocations ra JOIN receipt_distributions rd ON rd.id=ra.distribution_id WHERE rd.identification_id=i.id) AS allocation_count,
                (SELECT e.description FROM entry_settlements l JOIN planned_entries e ON e.id=l.entry_id
                    WHERE l.transaction_id=t.id AND NOT EXISTS(
                        SELECT 1 FROM settlement_reversals r WHERE r.settlement_id=l.id
                    ) ORDER BY l.created_at DESC LIMIT 1) AS planning_description,
                (SELECT c.name FROM categories c WHERE c.id = i.category_id) AS category_name,
                (SELECT c.name FROM subcategories c WHERE c.id = i.subcategory_id) AS subcategory_name,
                (SELECT c.name FROM cost_centers c WHERE c.id = i.cost_center_id) AS cost_center_name,
                (SELECT p.display_name FROM parties p WHERE p.id = i.party_id) AS party_name,
                (SELECT g.name FROM customer_groups g WHERE g.id = i.customer_group_id) AS customer_group_name
        """
                + joins
                + conditions
                + ordering
                + pagination
            ),
            params,
        ).mappings()
        return {
            "total": count,
            "page": page,
            "rows": [{**dict(row), "amount": f"{row['amount']:.2f}"} for row in rows],
        }
