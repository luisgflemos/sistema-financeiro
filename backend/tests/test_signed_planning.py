from decimal import Decimal

from test_planning import new_plan, statements  # noqa: F401
from test_statements import statements as statement_fixture  # noqa: F401


def test_planning_net_summary_keeps_original_magnitudes_and_respects_filter(statements):  # noqa: F811
    client, _, base, _ = statements
    new_plan(client, base, amount="1000.01", direction="CREDIT")
    new_plan(client, base, amount="500.02", direction="DEBIT")
    report = client.get(base + "/planned-entries", params={"page_size": 1}).json()
    assert report["totals"]["expected_net"] == "499.99"
    assert report["totals"]["expected"] == "1500.03"
    assert report["totals"]["paid_net"] == "0.00"
    assert all(Decimal(r["expected_amount"]) > 0 for r in report["rows"])
    debit = client.get(base + "/planned-entries", params={"direction": "DEBIT"}).json()
    assert debit["totals"]["expected_net"] == "-500.02"
    credit = client.get(base + "/planned-entries", params={"direction": "CREDIT"}).json()
    assert credit["totals"]["expected_net"] == "1000.01"
