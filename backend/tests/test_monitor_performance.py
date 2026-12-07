import json
import os
from time import perf_counter

import pytest
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError
from test_statements import statements as statement_fixture  # noqa: F401
from test_transactions import dimensions, imported

from app.financial_monitor import BASE, IDENTIFIED, RAW_BASE
from app.transactions import MANAGERIAL


@pytest.fixture
def statements(statement_fixture):  # noqa: F811
    return statement_fixture


@pytest.mark.skipif(
    os.environ.get("FINARE_PERF") != "1", reason="Opt-in synthetic volume diagnostic"
)
def test_monitor_volume_diagnostic(statements):
    client, connection, base, _ = statements
    sample = imported(client, base)[0]
    dims = dimensions(client, base)
    params = {
        "org": base.split("/")[2],
        "account": sample["account_id"],
        "file": sample["import_file_id"],
        **dims,
    }
    params["actor"] = connection.scalar(text("SELECT id FROM users LIMIT 1"))
    connection.execute(
        text("""INSERT INTO bank_transactions(account_id,import_file_id,source_row,
        posted_on,direction,amount,currency,raw_description,raw_payload,fingerprint)
        SELECT :account,:file,100+g,DATE '2025-01-01'+(g%700),'CREDIT',100,'BRL',
        'PERFORMANCE SINTETICA','{}'::jsonb,'perf-'||g FROM generate_series(1,40000) g"""),
        params,
    )
    connection.execute(
        text("""INSERT INTO transaction_identifications(transaction_id,organization_id,
        version,category_id,subcategory_id,cost_center_id,movement_kind,method,actor_id)
        SELECT t.id,:org,1,:category_id,:subcategory_id,:cost_center_id,'NORMAL','OPERATOR',:actor
        FROM bank_transactions t WHERE t.import_file_id=:file AND t.source_row>100"""),
        params,
    )
    connection.execute(
        text(
            "ANALYZE bank_transactions,transaction_identifications,allocation_applications,receipt_distributions,receipt_allocations"
        )
    )
    where = " a.organization_id=:org AND t.currency='BRL' AND t.posted_on<=DATE '2026-12-07'"
    legacy_base = RAW_BASE + " JOIN import_files f ON f.id=t.import_file_id " + MANAGERIAL
    queries = {
        "scoped_bounds": "SELECT min(t.posted_on),max(t.posted_on)" + BASE + " WHERE " + where,
        "raw_bounds": "SELECT min(t.posted_on),max(t.posted_on) FROM active_bank_transactions t JOIN bank_accounts a ON a.id=t.account_id WHERE "
        + where,
        "scoped_report": "SELECT date_trunc('month',t.posted_on),t.direction,i.category_id,i.subcategory_id,i.cost_center_id,(i.rateio_application_id IS NOT NULL),sum(coalesce(i.allocated_amount,t.amount)),count(*)"
        + BASE
        + " WHERE "
        + where
        + " AND t.posted_on BETWEEN DATE '2026-11-01' AND DATE '2026-11-30' AND "
        + IDENTIFIED
        + " GROUP BY 1,2,3,4,5,6",
        "scoped_pending": "SELECT count(*),sum(coalesce(i.allocated_amount,t.amount))"
        + BASE
        + " WHERE "
        + where
        + " AND t.posted_on BETWEEN DATE '2026-11-01' AND DATE '2026-11-30' AND (i.method IS NULL OR (i.movement_kind='NORMAL' AND (i.category_id IS NULL OR i.subcategory_id IS NULL)))",
    }
    queries["legacy_report"] = queries["scoped_report"].replace(BASE, legacy_base)
    timings = {}
    for name, query in queries.items():
        started = perf_counter()
        try:
            with connection.begin_nested():
                connection.execute(text("SET LOCAL statement_timeout='20s'"))
                plan = connection.scalar(
                    text("EXPLAIN (ANALYZE,BUFFERS,FORMAT JSON) " + query), params
                )[0]
                timings[name] = plan["Execution Time"]
                print(
                    "MONITOR_PERF",
                    json.dumps(
                        {
                            "query": name,
                            "execution_ms": plan["Execution Time"],
                            "planning_ms": plan["Planning Time"],
                            "jit": plan.get("JIT"),
                            "plan": plan["Plan"],
                        }
                    ),
                    flush=True,
                )
        except DBAPIError:
            print("MONITOR_PERF", name, "TIMEOUT", round(perf_counter() - started, 2), flush=True)

    assert timings["scoped_report"] < timings["legacy_report"] / 5
    results = []
    for query in (queries["scoped_report"], queries["legacy_report"]):
        results.append(connection.execute(text(query), params).all())
    assert results[0] == results[1]
    for path in ("", "?start=2026-11-01&end=2026-11-30", "/periods"):
        started = perf_counter()
        response = client.get(base + "/financial-monitor" + path)
        assert response.status_code == 200, response.text
        print(
            "MONITOR_ENDPOINT",
            path or "all",
            round((perf_counter() - started) * 1000, 2),
            flush=True,
        )
        if not path:
            assert response.json()["count"] == 40000
            assert response.json()["totals"]["credit"] == "4000000.00"

    # Exercise comparisons and forecast generation on the same volume.
    started = perf_counter()
    compared = client.get(
        base + "/financial-monitor/comparison",
        params={
            "start": "2026-11-01",
            "end": "2026-11-30",
            "previous_start": "2025-11-01",
            "previous_end": "2025-11-30",
        },
    )
    assert compared.status_code == 200, compared.text
    print("COMPARISON_ENDPOINT_MS", round((perf_counter() - started) * 1000, 2), flush=True)
    for part in ("current", "previous"):
        report = compared.json()[part]
        standalone = client.get(
            base + "/financial-monitor", params={"start": report["start"], "end": report["end"]}
        ).json()
        assert report == standalone

    connection.execute(
        text("""INSERT INTO subcategories(category_id,code,name,active)
        SELECT :category_id,'PERF-'||g,'Subclasse Sintetica '||g,true FROM generate_series(0,39) g"""),
        params,
    )
    connection.execute(
        text("""INSERT INTO transaction_identifications(transaction_id,organization_id,
        version,category_id,subcategory_id,cost_center_id,movement_kind,method,actor_id)
        SELECT t.id,:org,2,:category_id,s.id,:cost_center_id,'NORMAL','OPERATOR',:actor
        FROM bank_transactions t JOIN subcategories s ON s.category_id=:category_id AND s.code='PERF-'||(t.source_row%40)
        WHERE t.import_file_id=:file AND t.source_row>100"""),
        params,
    )
    params["series"] = connection.scalar(
        text("""INSERT INTO planned_series(organization_id,request_key,payload_hash,actor_id)
        VALUES(:org,gen_random_uuid(),'performance-sintetica',:actor) RETURNING id"""),
        params,
    )
    connection.execute(
        text("""INSERT INTO planned_entries(organization_id,series_id,occurrence,occurrences,
        frequency,description,due_on,direction,expected_amount,account_id,category_id,subcategory_id,cost_center_id)
        SELECT :org,:series,g,6000,'MONTHLY','Titulo Sintetico '||g,DATE '2025-01-01'+(g%900),'CREDIT',100,
        :account,:category_id,s.id,:cost_center_id FROM generate_series(1,6000) g
        JOIN subcategories s ON s.category_id=:category_id AND s.code='PERF-'||(g%40)"""),
        params,
    )
    connection.execute(text("ANALYZE planned_entries,transaction_identifications,subcategories"))
    import cProfile
    import io
    import pstats

    from sqlalchemy import event

    sql_times = []

    def before(conn, cursor, statement, parameters, context, many):
        context.perf_started = perf_counter()

    def after(conn, cursor, statement, parameters, context, many):
        sql_times.append(
            (
                round((perf_counter() - context.perf_started) * 1000, 2),
                statement[:140].replace("\n", " "),
            )
        )

    event.listen(connection, "before_cursor_execute", before)
    event.listen(connection, "after_cursor_execute", after)
    profile = cProfile.Profile()
    try:
        started = perf_counter()
        cash = client.get(base + "/cash-flow")
        print("CASH_ENDPOINT_MS", round((perf_counter() - started) * 1000, 2), flush=True)
        assert cash.status_code == 200, cash.text
        from app.cash_flow import CashFilters
        from app.cash_flow import report as cash_report

        profile.runcall(cash_report, connection, params["org"], CashFilters())
    finally:
        event.remove(connection, "before_cursor_execute", before)
        event.remove(connection, "after_cursor_execute", after)
    output = io.StringIO()
    pstats.Stats(profile, stream=output).sort_stats("cumulative").print_stats(22)
    print("CASH_PROFILE", output.getvalue(), flush=True)
    print("CASH_SQL", json.dumps(sorted(sql_times, reverse=True)[:12]), flush=True)
