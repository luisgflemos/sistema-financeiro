"""Histórico gerencial realizado, sem previsões e sem mutações."""

from datetime import date, datetime, timedelta
from decimal import Decimal
from typing import Literal
from uuid import UUID
from zoneinfo import ZoneInfo

from fastapi import APIRouter, HTTPException, Query, Request
from sqlalchemy import text

from app.cash_forecast import add_month
from app.filter_selection import ids, values

router = APIRouter(prefix="/organizations/{organization_id}/financial-monitor", tags=["Gerencial"])
ZERO = Decimal("0.00")
RAW_BASE = """ FROM active_bank_transactions t
    JOIN bank_accounts a ON a.id=t.account_id
"""
# Keep latest recognition and distribution lookup tied to the selected transaction.
# OFFSET 0 prevents PostgreSQL from flattening this into a history-wide nested loop.
BASE = (
    RAW_BASE
    + """ JOIN import_files f ON f.id=t.import_file_id
    LEFT JOIN LATERAL (
        SELECT mi.* FROM managerial_identifications mi
        WHERE mi.transaction_id=t.id OFFSET 0
    ) i ON true
"""
)
IDENTIFIED = "i.method IS NOT NULL AND i.movement_kind='NORMAL' AND i.category_id IS NOT NULL AND i.subcategory_id IS NOT NULL"


def scope(
    connection,
    org,
    start,
    end,
    account_id,
    category_id,
    subcategory_id,
    cost_center_id,
    cost_center_group_id=None,
):
    if not connection.scalar(text("SELECT 1 FROM organizations WHERE id=:org"), {"org": org}):
        raise HTTPException(404, "Organização não encontrada.")
    names = {}
    for table, column in (("categories", "name"), ("cost_centers", "name")):
        names[table] = [
            dict(r)
            for r in connection.execute(
                text(
                    f"SELECT id,{column} AS name,active{',cost_center_group_id' if table == 'cost_centers' else ''} FROM {table} WHERE organization_id=:org ORDER BY {column}"
                ),
                {"org": org},
            ).mappings()
        ]
    names["cost_center_groups"] = [
        dict(r)
        for r in connection.execute(
            text(
                "SELECT id,name,active FROM cost_center_groups WHERE organization_id=:org ORDER BY name"
            ),
            {"org": org},
        ).mappings()
    ]
    names["subcategories"] = [
        dict(r)
        for r in connection.execute(
            text(
                "SELECT s.id,s.name,s.active,s.category_id FROM subcategories s JOIN categories c ON c.id=s.category_id WHERE c.organization_id=:org ORDER BY s.name"
            ),
            {"org": org},
        ).mappings()
    ]
    names["bank_accounts"] = [
        dict(r)
        for r in connection.execute(
            text(
                "SELECT id,label AS name,active FROM bank_accounts WHERE organization_id=:org AND currency='BRL' ORDER BY label"
            ),
            {"org": org},
        ).mappings()
    ]
    for value, table in (
        (account_id, "bank_accounts"),
        (category_id, "categories"),
        (subcategory_id, "subcategories"),
        (cost_center_id, "cost_centers"),
        (cost_center_group_id, "cost_center_groups"),
    ):
        if value and not set(values(value)).issubset({str(r["id"]) for r in names[table]}):
            raise HTTPException(422, "Selecione filtros desta organização.")
    if (
        category_id
        and subcategory_id
        and not set(values(subcategory_id)).issubset(
            {
                str(r["id"])
                for r in names["subcategories"]
                if str(r["category_id"]) in values(category_id)
            }
        )
    ):
        raise HTTPException(422, "A subclassificação deve pertencer às classificações escolhidas.")
    today = datetime.now(ZoneInfo("America/Sao_Paulo")).date()
    params = {
        "org": org,
        "today": today,
        "account": ids(account_id),
        "category": ids(category_id),
        "sub": ids(subcategory_id),
        "center": ids(cost_center_id),
        "center_group": ids(cost_center_group_id),
    }
    account_where = " a.organization_id=:org AND t.currency='BRL' AND t.posted_on<=:today"
    if account_id:
        account_where += " AND t.account_id=ANY(CAST(:account AS uuid[]))"
    bounds = (
        connection.execute(
            text(
                "SELECT min(t.posted_on) AS first, max(t.posted_on) AS last"
                + RAW_BASE
                + " WHERE"
                + account_where
            ),
            params,
        )
        .mappings()
        .one()
    )
    start = start or bounds["first"] or today.replace(day=1)
    end = end or bounds["last"] or today
    if start > end or end > today:
        raise HTTPException(422, "Escolha um período histórico válido, até a data de hoje.")
    if (end.year - start.year) * 12 + end.month - start.month > 239:
        raise HTTPException(422, "Consulte até 20 anos por vez.")
    params.update(start=start, end=end)
    base_where = account_where + " AND t.posted_on BETWEEN :start AND :end"
    where = base_where
    for value, clause in (
        (category_id, "i.category_id=ANY(CAST(:category AS uuid[]))"),
        (subcategory_id, "i.subcategory_id=ANY(CAST(:sub AS uuid[]))"),
        (cost_center_id, "i.cost_center_id=ANY(CAST(:center AS uuid[]))"),
    ):
        if value:
            where += " AND " + clause
    if cost_center_group_id:
        where += " AND EXISTS(SELECT 1 FROM cost_centers gc WHERE gc.id=i.cost_center_id AND gc.organization_id=:org AND gc.cost_center_group_id=ANY(CAST(:center_group AS uuid[])))"
    return names, params, base_where, where, bounds


@router.get("")
def get_report(
    organization_id: UUID,
    request: Request,
    start: date | None = None,
    end: date | None = None,
    account_id: str | None = None,
    category_id: str | None = None,
    subcategory_id: str | None = None,
    cost_center_id: str | None = None,
    cost_center_group_id: str | None = None,
    direction: Literal["CREDIT", "DEBIT"] | None = None,
):
    with request.app.state.database.connect() as connection:
        if not connection.in_transaction():
            connection.execution_options(isolation_level="REPEATABLE READ")
        with connection.begin_nested() if connection.in_transaction() else connection.begin():
            return report(
                connection,
                organization_id,
                start,
                end,
                account_id,
                category_id,
                subcategory_id,
                cost_center_id,
                direction,
                cost_center_group_id,
            )


def report(
    connection,
    organization_id,
    start,
    end,
    account_id,
    category_id,
    subcategory_id,
    cost_center_id,
    direction,
    cost_center_group_id=None,
):
    names, params, base_where, where, bounds = scope(
        connection,
        organization_id,
        start,
        end,
        account_id,
        category_id,
        subcategory_id,
        cost_center_id,
        cost_center_group_id,
    )
    if direction:
        where += " AND t.direction=:direction"
        params["direction"] = direction
    rows = (
        connection.execute(
            text(
                """SELECT date_trunc('month',t.posted_on)::date AS month,
        t.direction,i.category_id,i.subcategory_id,i.cost_center_id,
        (i.rateio_application_id IS NOT NULL) AS is_rateio,
        sum(COALESCE(i.allocated_amount,t.amount)) AS amount,count(*) AS count
        """
                + BASE
                + " WHERE "
                + where
                + " AND "
                + IDENTIFIED
                + " GROUP BY 1,2,3,4,5,6 ORDER BY 2,3,4,5,6,1"
            ),
            params,
        )
        .mappings()
        .all()
    )
    pending = (
        connection.execute(
            text(
                "SELECT count(*) AS count,coalesce(sum(COALESCE(i.allocated_amount,t.amount)),0) AS amount"
                + BASE
                + " WHERE "
                + base_where
                + " AND (i.method IS NULL OR (i.movement_kind='NORMAL' AND (i.category_id IS NULL OR i.subcategory_id IS NULL)))"
            ),
            params,
        )
        .mappings()
        .one()
    )
    groups = {}
    credits, debits = ZERO, ZERO
    for row in rows:
        key = (
            row["direction"],
            str(row["category_id"]),
            str(row["subcategory_id"]),
            str(row["cost_center_id"] or ""),
            row["is_rateio"],
        )
        group = groups.setdefault(
            key,
            {
                "direction": row["direction"],
                "category_id": row["category_id"],
                "subcategory_id": row["subcategory_id"],
                "cost_center_id": row["cost_center_id"],
                "is_rateio": row["is_rateio"],
                "months": {},
                "count": 0,
            },
        )
        amount = row["amount"] * (-1 if row["direction"] == "DEBIT" else 1)
        group["months"][str(row["month"])] = f"{amount:.2f}"
        group["count"] += row["count"]
        if row["direction"] == "CREDIT":
            credits += row["amount"]
        else:
            debits -= row["amount"]
    months = []
    day = params["start"].replace(day=1)
    while day <= params["end"]:
        last = add_month(day, 1) - timedelta(days=1)
        months.append(
            {
                "date": day,
                "partial": params["start"] > day
                or params["end"] < last
                or not bounds["last"]
                or bounds["last"] < last,
            }
        )
        day = add_month(day, 1)
    return {
        "start": params["start"],
        "end": params["end"],
        "last_imported": bounds["last"],
        "months": months,
        "rows": list(groups.values()),
        "catalogs": names,
        "count": sum(r["count"] for r in rows),
        "totals": {
            "credit": f"{credits:.2f}",
            "debit": f"{debits:.2f}",
            "net": f"{credits + debits:.2f}",
        },
        "pending": {"count": pending["count"], "amount": f"{pending['amount']:.2f}"},
    }


def period_history(connection, organization_id, account_id=None):
    _, params, base_where, _, _ = scope(
        connection, organization_id, None, None, account_id, None, None, None
    )
    rows = (
        connection.execute(
            text(
                "SELECT date_trunc('month',t.posted_on)::date AS month,min(t.posted_on) AS first,max(t.posted_on) AS last,count(*) AS count"
                + BASE
                + " WHERE "
                + base_where
                + " AND "
                + IDENTIFIED
                + " GROUP BY 1 ORDER BY 1"
            ),
            params,
        )
        .mappings()
        .all()
    )
    return {
        "months": [dict(r) for r in rows],
        "first": rows[0]["first"] if rows else None,
        "last": rows[-1]["last"] if rows else None,
    }


@router.get("/periods")
def get_periods(organization_id: UUID, request: Request, account_id: str | None = None):
    with request.app.state.database.connect() as connection:
        return period_history(connection, organization_id, account_id)


def equivalent_periods(start: date, end: date, previous_start: date, previous_end: date):
    if start > end or previous_start > previous_end:
        return False

    def full_months(a, b):
        if a.day != 1 or (b + timedelta(days=1)).day != 1:
            return None
        return (b.year - a.year) * 12 + b.month - a.month + 1

    months, previous_months = full_months(start, end), full_months(previous_start, previous_end)
    calendar_years = (
        (start.month, start.day) == (previous_start.month, previous_start.day)
        and (end.month, end.day) == (previous_end.month, previous_end.day)
        and start.year - previous_start.year == end.year - previous_end.year
    )
    return (
        (months is not None and months == previous_months)
        or calendar_years
        or (end - start).days == (previous_end - previous_start).days
    )


@router.get("/comparison")
def compare_periods(
    organization_id: UUID,
    request: Request,
    start: date,
    end: date,
    previous_start: date,
    previous_end: date,
    account_id: str | None = None,
    category_id: str | None = None,
    subcategory_id: str | None = None,
    cost_center_id: str | None = None,
    cost_center_group_id: str | None = None,
    direction: Literal["CREDIT", "DEBIT"] | None = None,
):
    if not equivalent_periods(start, end, previous_start, previous_end):
        raise HTTPException(
            422,
            "Escolha a mesma quantidade de meses completos, o mesmo intervalo de calendário em outro ano ou a mesma quantidade de dias.",
        )
    if previous_end >= start:
        raise HTTPException(
            422, "O período de comparação deve terminar antes do período analisado."
        )
    with request.app.state.database.connect() as connection:
        if not connection.in_transaction():
            connection.execution_options(isolation_level="REPEATABLE READ")
        with connection.begin_nested() if connection.in_transaction() else connection.begin():
            available = period_history(connection, organization_id, account_id)
            if not available["first"] or previous_start < available["first"].replace(day=1):
                raise HTTPException(
                    422, "Escolha períodos existentes no histórico da conta selecionada."
                )
            last_month = add_month(available["last"].replace(day=1), 1) - timedelta(days=1)
            if end > last_month:
                raise HTTPException(422, "O período atual está fora do histórico disponível.")
            previous = report(
                connection,
                organization_id,
                previous_start,
                previous_end,
                account_id,
                category_id,
                subcategory_id,
                cost_center_id,
                direction,
                cost_center_group_id,
            )
            current = report(
                connection,
                organization_id,
                start,
                end,
                account_id,
                category_id,
                subcategory_id,
                cost_center_id,
                direction,
                cost_center_group_id,
            )
            return {"previous": previous, "current": current}


@router.get("/details")
def get_details(
    organization_id: UUID,
    request: Request,
    start: date,
    end: date,
    account_id: str | None = None,
    category_id: str | None = None,
    subcategory_id: str | None = None,
    cost_center_id: str | None = None,
    cost_center_group_id: str | None = None,
    direction: Literal["CREDIT", "DEBIT"] | None = None,
    search: str = Query(default="", max_length=200),
    unassigned_center: bool = False,
    page: int = Query(default=1, ge=1),
):
    with request.app.state.database.connect() as connection:
        if not connection.in_transaction():
            connection.execution_options(isolation_level="REPEATABLE READ")
        with connection.begin_nested() if connection.in_transaction() else connection.begin():
            _, params, _, where, _ = scope(
                connection,
                organization_id,
                start,
                end,
                account_id,
                category_id,
                subcategory_id,
                cost_center_id,
                cost_center_group_id,
            )
            where += " AND " + IDENTIFIED
            if direction:
                where += " AND t.direction=:direction"
                params["direction"] = direction
            detail_base = BASE
            if search:
                import unicodedata

                value = "".join(
                    c for c in unicodedata.normalize("NFD", search) if not unicodedata.combining(c)
                ).lower()
                params["search"] = (
                    "%" + value.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"
                )
                detail_base += " JOIN categories c ON c.id=i.category_id JOIN subcategories s ON s.id=i.subcategory_id LEFT JOIN cost_centers cc ON cc.id=i.cost_center_id"
                where += " AND lower(translate(concat_ws(' ',c.name,s.name,coalesce(cc.name,'Sem centro de custos')),'ÁÀÂÃÄÉÈÊËÍÌÎÏÓÒÔÕÖÚÙÛÜÇáàâãäéèêëíìîïóòôõöúùûüç','AAAAAEEEEIIIIOOOOOUUUUCaaaaaeeeeiiiiooooouuuuc')) LIKE :search"
            if unassigned_center:
                where += " AND i.cost_center_id IS NULL"
            total = (
                connection.execute(
                    text(
                        "SELECT count(*) AS count,coalesce(sum(CASE WHEN t.direction='DEBIT' THEN -COALESCE(i.allocated_amount,t.amount) ELSE COALESCE(i.allocated_amount,t.amount) END),0) AS amount"
                        + detail_base
                        + " WHERE "
                        + where
                    ),
                    params,
                )
                .mappings()
                .one()
            )
            rows = (
                connection.execute(
                    text(
                        """SELECT CASE WHEN i.allocation_id IS NULL THEN t.id::text ELSE t.id::text || ':' || i.allocation_id::text END AS id,t.posted_on,t.raw_description,t.direction,
                COALESCE(i.allocated_amount,t.amount) AS amount,a.label AS account_name,f.file_name,t.source_row,i.notes,
                CASE WHEN t.direction='DEBIT' THEN -COALESCE(i.allocated_amount,t.amount) ELSE COALESCE(i.allocated_amount,t.amount) END AS signed_amount
                """
                        + detail_base
                        + " WHERE "
                        + where
                        + " ORDER BY t.posted_on DESC,t.id LIMIT 100 OFFSET :offset"
                    ),
                    {**params, "offset": (page - 1) * 100},
                )
                .mappings()
                .all()
            )
            return {
                "rows": [
                    {
                        **r,
                        "amount": f"{r['amount']:.2f}",
                        "signed_amount": f"{r['signed_amount']:.2f}",
                    }
                    for r in rows
                ],
                "total": total["count"],
                "amount": f"{total['amount']:.2f}",
                "page": page,
            }
