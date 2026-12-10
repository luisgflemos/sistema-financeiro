import logging
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request, Response, status
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError

from app.allocation_rules import router as allocation_rules_router
from app.assistant import router as assistant_router
from app.bank_accounts import router as bank_accounts_router
from app.bank_balances import router as bank_balances_router
from app.cash_flow import router as cash_flow_router
from app.catalog_import import router as catalog_import_router
from app.catalogs import router as catalogs_router
from app.collection_diary import router as collection_diary_router
from app.cost_center_groups import router as cost_center_groups_router
from app.customer_groups import router as customer_groups_router
from app.db import create_database_engine
from app.dre import router as dre_router
from app.fin_actions import router as fin_actions_router
from app.fin_knowledge import router as fin_knowledge_router
from app.financial_monitor import router as financial_monitor_router
from app.historical_import import router as historical_import_router
from app.identification_undo import router as identification_undo_router
from app.organizations import router as organizations_router
from app.payer_links import router as payer_links_router
from app.planning import router as planning_router
from app.planning_bulk import router as planning_bulk_router
from app.receipt_distribution import router as receipt_distribution_router
from app.receivable_import import router as receivable_import_router
from app.recognition import router as recognition_router
from app.statement_cleanup import router as statement_cleanup_router
from app.statements import router as statements_router
from app.table_imports import router as table_imports_router
from app.transaction_exclusion import router as transaction_exclusion_router
from app.transactions import router as transactions_router

logger = logging.getLogger(__name__)


@asynccontextmanager
async def lifespan(app: FastAPI):
    app.state.database = create_database_engine()
    try:
        yield
    finally:
        app.state.database.dispose()


app = FastAPI(title="Finare", lifespan=lifespan)
app.include_router(cash_flow_router)
app.include_router(financial_monitor_router)
app.include_router(dre_router)
app.include_router(allocation_rules_router)
app.include_router(bank_accounts_router)
app.include_router(bank_balances_router)
app.include_router(catalogs_router)
app.include_router(customer_groups_router)
app.include_router(cost_center_groups_router)
app.include_router(catalog_import_router)
app.include_router(organizations_router)
app.include_router(table_imports_router)
app.include_router(statements_router)
app.include_router(statement_cleanup_router)
app.include_router(historical_import_router)
app.include_router(payer_links_router)
app.include_router(transactions_router)
app.include_router(transaction_exclusion_router)
app.include_router(identification_undo_router)
app.include_router(recognition_router)
app.include_router(assistant_router)
app.include_router(fin_actions_router)
app.include_router(fin_knowledge_router)
app.include_router(receivable_import_router)
app.include_router(planning_router)
app.include_router(planning_bulk_router)
app.include_router(collection_diary_router)
app.include_router(receipt_distribution_router)


@app.get("/health")
def health(request: Request, response: Response) -> dict[str, str]:
    try:
        with request.app.state.database.connect() as connection:
            connection.execute(text("SELECT 1 FROM organizations LIMIT 1"))
    except SQLAlchemyError:
        logger.warning("health_database_unavailable")
        response.status_code = status.HTTP_503_SERVICE_UNAVAILABLE
        return {"status": "unavailable"}

    return {"status": "ok"}
