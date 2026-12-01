"""Synthetic multibank fixtures: no customer files or real account information."""

import base64
import io
from decimal import Decimal

import pytest
from openpyxl import Workbook
from sqlalchemy import text
from test_bank_balances import ACCOUNT, row
from test_statements import statements as statement_fixture  # noqa: F401

from app.bank_balances import build_ledger
from app.statement_mapping import ColumnMapping
from app.statement_parser import parse_statement
from app.statements import same_account


def upload(rows, csv=False):
    if csv:
        import csv as csv_module

        output = io.StringIO()
        csv_module.writer(output, delimiter=";").writerows(rows)
        raw = output.getvalue().encode()
    else:
        book = Workbook()
        for values in rows:
            book.active.append(values)
        output = io.BytesIO()
        book.save(output)
        raw = output.getvalue()
    return {
        "file_name": "sintetico.csv" if csv else "sintetico.xlsx",
        "content": base64.b64encode(raw).decode(),
    }


HEADER = ["Data", "Lançamento", "Dcto.", "Crédito (R$)", "Débito (R$)", "Saldo (R$)"]
BRADESCO = [
    ["Bradesco Net Empresa"],
    [],
    ["Extrato de: Agência: 9999  Conta: 1234-5"],
    [],
    HEADER,
    ["01/01/2026", "SALDO ANTERIOR", "", "", "", "50,00"],
    ["02/01/2026", "RECEBIMENTO SINTETICO", "001", "100,00", "", "150,00"],
    ["02/01/2026", "DESPESA SINTETICA", "002", "", "-30,00", "120,00"],
    ["03/01/2026", "OUTRA DESPESA SINTETICA", "003", "", "20,00", "100,00"],
    ["Total", "", "", "100,00", "-50,00", "100,00"],
    [],
    ["Últimos Lançamentos"],
    HEADER,
    ["02/01/2026", "SALDO ANTERIOR", "", "", "", "120,00"],
    ["03/01/2026", "OUTRA DESPESA SINTETICA", "003", "", "20,00", "100,00"],
    ["Total", "", "", "0,00", "-20,00", "100,00"],
    [],
    ["Saldos Invest Fácil / Plus"],
    ["Data", "Histórico", "Valor (R$)"],
    ["03/01/2026", "SALDO INVEST FÁCIL", "99,00"],
]
MANUAL_ROWS = [
    ["Data", "Descrição", "Documento", "Valor", "Saldo"],
    ["02/01/2026", "RECEBIMENTO SINTETICO", "001", "100,00", "150,00"],
    ["02/01/2026", "DESPESA SINTETICA", "002", "-30,00", "120,00"],
    ["03/01/2026", "DESPESA SINTETICA", "003", "-20,00", "100,00"],
]
MAPPING = dict(first_row=2, last_row=4, date=0, description=1, document=2, amount=3, balance=4)
MANUAL_ACCOUNT = dict(
    bank_code="001",
    branch="9999",
    account_number="1234",
    account_digit="5",
    currency="BRL",
    active=True,
)


@pytest.mark.parametrize("csv", [False, True])
def test_bradesco_sections_signs_and_investment_references(csv):
    file = upload(BRADESCO, csv)
    result = parse_statement(**dict(file_name=file["file_name"], encoded=file["content"]))
    assert result.bank_code == "237" and result.account == "12345"
    assert result.source_order == "ascending"
    assert result.summary()["credits"] == "100.00"
    assert result.summary()["debits"] == "50.00"
    assert [m.row for m in result.movements] == [7, 8, 9]
    assert result.movements[-1].balance == Decimal("100.00")
    assert len(result.warnings) == 2
    assert same_account({**MANUAL_ACCOUNT, "bank_code": "237"}, result)
    assert not same_account(MANUAL_ACCOUNT, result)


@pytest.mark.parametrize("column,value", [(3, "200,00"), (5, "101,00")])
def test_bradesco_rejects_inconsistent_totals(column, value):
    rows = [list(r) for r in BRADESCO]
    rows[9][column] = value
    file = upload(rows)
    with pytest.raises(ValueError, match="Linha 10"):
        parse_statement(file["file_name"], file["content"])


def test_bradesco_does_not_remove_legitimate_repeated_payments():
    rows = [list(r) for r in BRADESCO[:10]]
    rows.insert(8, ["02/01/2026", "DESPESA SINTETICA", "002", "", "-30,00", "90,00"])
    rows[9][5] = "70,00"
    rows[10][4:] = ["-80,00", "70,00"]
    file = upload(rows)
    result = parse_statement(file["file_name"], file["content"])
    assert len(result.movements) == 4
    assert result.movements[1].fingerprint() == result.movements[2].fingerprint()


@pytest.mark.parametrize("csv", [False, True])
def test_manual_mapping_preserves_rows_amounts_and_account(csv):
    file = upload(MANUAL_ROWS, csv)
    result = parse_statement(file["file_name"], file["content"], MAPPING, MANUAL_ACCOUNT)
    assert result.bank_code == "001"
    assert [m.row for m in result.movements] == [2, 3, 4]
    assert [m.signed_amount for m in result.movements] == [Decimal(100), Decimal(-30), Decimal(-20)]
    assert result.source_order == "ascending"
    assert result.parser_version == "mapped-tabular-v1"


def test_mapping_supports_separate_columns_and_debit_credit_indicator():
    file = upload([HEADER, *BRADESCO[6:9]])
    result = parse_statement(
        file["file_name"],
        file["content"],
        {**MAPPING, "amount": None, "credit": 3, "debit": 4, "balance": 5},
        MANUAL_ACCOUNT,
    )
    assert result.summary()["debits"] == "50.00"
    file = upload([["02/01/2026", "DESPESA", "30,00", "D"]])
    result = parse_statement(
        file["file_name"],
        file["content"],
        dict(first_row=1, last_row=1, date=0, description=1, amount=2, direction=3),
        MANUAL_ACCOUNT,
    )
    assert result.movements[0].signed_amount == Decimal(-30)


def test_mapping_rejects_bad_lines_ambiguous_columns_and_wrong_account():
    with pytest.raises(ValueError, match="único"):
        ColumnMapping(**{**MAPPING, "description": 0})
    file = upload(MANUAL_ROWS)
    with pytest.raises(ValueError, match="Linha 1"):
        parse_statement(
            file["file_name"], file["content"], {**MAPPING, "first_row": 1}, MANUAL_ACCOUNT
        )
    with pytest.raises(ValueError, match="ordem"):
        parse_statement(
            file["file_name"], file["content"], {**MAPPING, "order": "descending"}, MANUAL_ACCOUNT
        )
    file = upload(BRADESCO)
    with pytest.raises(ValueError, match="conta selecionada difere"):
        parse_statement(
            file["file_name"],
            file["content"],
            {
                **MAPPING,
                "first_row": 7,
                "last_row": 9,
                "amount": None,
                "credit": 3,
                "debit": 4,
                "balance": 5,
            },
            MANUAL_ACCOUNT,
        )


def test_ascending_bank_balances_use_original_source_order():
    rows = [row("old", 100, 150, source_row=7), row("new", -30, 120, source_row=8)]
    for r in rows:
        r["statement_order"] = "ascending"
    summary, ordered = build_ledger(ACCOUNT, rows, [])
    assert summary["opening"]["amount"] == Decimal(50)
    assert summary["calculated_balance"] == Decimal(120)
    assert summary["state"] == "consistent"
    assert [r["id"] for r in ordered] == ["old", "new"]


@pytest.fixture
def statements(statement_fixture):  # noqa: F811
    return statement_fixture


def test_multibank_preview_commit_reimport_and_dates(statements):
    client, connection, base, _ = statements
    account = client.post(
        base + "/bank-accounts",
        json={**MANUAL_ACCOUNT, "bank_code": "237", "label": "Bradesco sintético"},
    ).json()["id"]
    file = upload(BRADESCO)
    layout = client.post(base + "/statements/layout", json=file).json()
    assert layout["recognized"]
    file["selected_dates"] = ["2026-01-02"]
    inspect = client.post(base + "/statements/inspect", json={"files": [file]}).json()
    assert inspect["stage"] == "dates" and inspect["files"][0]["account_id"] == account
    assert inspect["files"][0]["selected_count"] == 2
    preview = client.post(base + "/statements/preview", json={"files": [file]}).json()
    commit = client.post(
        base + "/statements/commit", json={"files": [file], "token": preview["token"]}
    )
    assert commit.status_code == 200, commit.text
    assert commit.json()["imported"] == 2
    saved = (
        connection.execute(
            text("SELECT raw_payload FROM bank_transactions WHERE account_id=:id"), {"id": account}
        )
        .scalars()
        .all()
    )
    assert all(r["statement_order"] == "ascending" for r in saved)
    assert (
        connection.scalar(
            text("SELECT parser_version FROM import_files WHERE bank_account_id=:id"),
            {"id": account},
        )
        == "bradesco-net-empresa-v1"
    )
    repeat = client.post(base + "/statements/preview", json={"files": [file]}).json()
    assert repeat["new"] == 0


def test_mapping_is_scoped_audited_and_all_or_nothing(statements):
    client, connection, base, accounts = statements
    file = {**upload(MANUAL_ROWS), "mapping": MAPPING, "account_id": accounts[0]}
    layout = client.post(
        base + "/statements/layout", json={k: v for k, v in file.items() if k != "mapping"}
    ).json()
    assert not layout["recognized"] and layout["rows"][1]["values"][1] == "RECEBIMENTO SINTETICO"
    preview = client.post(base + "/statements/preview", json={"files": [file]}).json()
    commit = client.post(
        base + "/statements/commit", json={"files": [file], "token": preview["token"]}
    )
    assert commit.status_code == 200, commit.text
    assert commit.json()["imported"] == 3
    saved = connection.scalar(
        text("SELECT raw_payload FROM bank_transactions WHERE account_id=:id LIMIT 1"),
        {"id": accounts[0]},
    )
    assert saved["column_mapping"]["first_row"] == 2
    bad = {**file, "mapping": {**MAPPING, "first_row": 1}}
    assert (
        client.post(
            base + "/statements/commit", json={"files": [bad], "token": "invalid"}
        ).status_code
        == 422
    )
    assert (
        connection.scalar(
            text("SELECT count(*) FROM bank_transactions WHERE account_id=:id"), {"id": accounts[0]}
        )
        == 3
    )
    other = client.post("/organizations", json={"name": "Outra organização sintética"}).json()["id"]
    assert (
        client.post(
            f"/organizations/{other}/statements/inspect", json={"files": [file]}
        ).status_code
        == 422
    )
