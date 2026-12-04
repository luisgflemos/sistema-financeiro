import base64
import io
from decimal import Decimal

import pytest
from openpyxl import Workbook
from sqlalchemy import text
from test_transactions import dimensions

from app.receivable_parser import HEADERS, parse_receivables


def source(changes=None):
    book = Workbook()
    sheet = book.active
    sheet.title = "Visão Contas a Receber"
    sheet.append(HEADERS)
    statuses = ["Quitado", "Perdido/Desconsiderado", "Atrasado", "Em aberto"]
    for index, status in enumerate(statuses):
        row = dict.fromkeys(HEADERS, "")
        row.update(
            {
                "Nome do cliente": "Cliente sintético",
                "Código de referência": str(index),
                "Data de competência": "01/01/2025",
                "Data de vencimento": "15/01/2025",
                "Data prevista": "16/01/2025",
                "Descrição": f"Título sintético {index}",
                "Situação": status,
                "Recorrência": "Sem recorrência",
                "Valor original da parcela (R$)": 150 if index == 1 else 100,
                "Valor total recebido da parcela (R$)": 110
                if index == 0
                else 90
                if index == 1
                else 0,
                "Valor recebido da parcela (R$)": 100 if index == 0 else 90 if index == 1 else 0,
                "Desconto realizado (R$)": 5 if index == 0 else 0,
                "Juros realizado (R$)": 10 if index == 0 else 0,
                "Multa realizado (R$)": 5 if index == 0 else 0,
                "Valor da parcela em aberto (R$)": 105 if index == 2 else 100 if index == 3 else 0,
                "Valor total da parcela em aberto (R$)": 999 if index >= 2 else 0,
                "Data do último pagamento": "17/01/2025" if index < 2 else "",
                "Observações": "Observação sintética preservada",
            }
        )
        if changes:
            row.update(changes.get(index, {}))
        sheet.append([row[h] for h in HEADERS])
    output = io.BytesIO()
    book.save(output)
    return {
        "file_name": "carteira-sintetica.xls",
        "content": base64.b64encode(output.getvalue()).decode(),
    }


def setup(client, base):
    fields = dimensions(client, base)
    return {k: fields[k] for k in ("category_id", "subcategory_id", "cost_center_id")}


def test_parser_respects_explicit_received_and_open_columns():
    _, rows = parse_receivables(source()["content"])
    assert rows[0]["received"] == Decimal("110.00")
    assert rows[2]["outstanding"] == Decimal("105.00")
    assert rows[3]["outstanding"] == Decimal("100.00")
    assert rows[1]["loss"] == Decimal("60.00")
    assert rows[0]["discount"] == Decimal("5.00")
    assert rows[0]["surcharge"] == Decimal("15.00")
    with pytest.raises(ValueError, match="Situação"):
        parse_receivables(source({0: {"Situação": "Status desconhecido"}})["content"])
    with pytest.raises(ValueError, match="Data"):
        parse_receivables(source({0: {"Data do último pagamento": ""}})["content"])


def test_import_preserves_history_and_balances_without_financial_movements(catalog_client):
    client, connection = catalog_client
    org = client.post("/organizations", json={"name": "Carteira sintética"}).json()["id"]
    base = "/organizations/" + org
    payload = {**source(), **setup(client, base)}
    before = {
        table: connection.scalar(text(f"SELECT count(*) FROM {table}"))
        for table in ("bank_transactions", "entry_settlements", "transaction_identifications")
    }
    preview = client.post(base + "/receivable-import/preview", json=payload)
    assert preview.status_code == 200, preview.text
    data = preview.json()
    assert data["ready"] and data["new"] == 4 and data["errors"] == 0
    assert data["rows"][0]["received"] == "110.00"
    assert client.get(base + "/planned-entries").json()["total"] == 0
    response = client.post(
        base + "/receivable-import/commit", json={**payload, "token": data["token"]}
    )
    assert response.status_code == 200, response.text
    assert response.json()["created"] == 4
    result = client.get(base + "/planned-entries", params={"import_source": "Conta Azul"}).json()
    assert result["total"] == 4
    rows = {r["description"]: r for r in result["rows"]}
    assert rows["Título sintético 0"]["state"] == "realized"
    assert rows["Título sintético 0"]["paid"] == "110.00"
    assert rows["Título sintético 0"]["outstanding"] == "0.00"
    assert rows["Título sintético 1"]["state"] == "loss"
    assert rows["Título sintético 1"]["paid"] == "90.00"
    assert rows["Título sintético 1"]["loss_amount"] == "60.00"
    assert rows["Título sintético 2"]["outstanding"] == "105.00"
    assert rows["Título sintético 3"]["outstanding"] == "100.00"
    assert result["totals"]["paid"] == "200.00"
    assert result["totals"]["receivable"] == "205.00"
    assert result["overview"]["total"]["receivable"] == "405.00"
    operational = client.get(
        base + "/planned-entries", params={"import_source": "Conta Azul", "state": "operational"}
    ).json()
    assert operational["total"] == 3
    assert all(r["state"] not in ("loss", "cancelled") for r in operational["rows"])
    assert operational["overview"]["total"]["receivable"] == "405.00"
    assert all(
        r["account_id"] is None and r["party_id"] and r["occurrences"] == 1 for r in result["rows"]
    )
    assert all("Conta Azul" in r["notes"] for r in result["rows"])
    assert all(not r["can_delete"] for r in result["rows"])
    assert rows["Título sintético 2"]["due_on"] == "2025-01-15"
    assert rows["Título sintético 2"]["revised_on"] == "2025-01-16"
    assert (
        client.get(base + "/planned-entries", params={"query": "Conta Azul"}).json()["total"] == 4
    )
    without_source = client.get(
        base + "/planned-entries", params={"import_source": "Sem Conta Azul"}
    )
    assert without_source.status_code == 200 and without_source.json()["total"] == 0
    historic = client.get(
        base + "/planned-entries/" + rows["Título sintético 0"]["id"] + "/settlements"
    ).json()
    assert (
        len(historic) == 1 and historic[0]["historical"] and historic[0]["transaction_id"] is None
    )
    check = client.get(base + "/receivable-import/reconciliation").json()
    assert check["count"] == check["current_count"] == 4
    assert check["current_received"] == "200.00" and check["current_loss"] == "60.00"
    assert check["current_outstanding"] == "205.00"
    assert check["current_total"] == "405.00"
    assert check["open_overview"]["overdue"]["count"] == 2
    assert check["open_overview"]["overdue"]["receivable"] == "205.00"
    repeated = client.post(
        base + "/receivable-import/commit", json={**payload, "token": data["token"]}
    )
    assert repeated.status_code == 200 and repeated.json()["created"] == 0
    again = client.post(base + "/receivable-import/preview", json=payload).json()
    assert again["existing"] == 4 and again["new"] == 0
    changed = client.post(
        base + "/receivable-import/preview",
        json={**payload, **source({0: {"Valor original da parcela (R$)": 101}})},
    ).json()
    assert changed["errors"] == 1 and not changed["ready"]
    assert {
        table: connection.scalar(text(f"SELECT count(*) FROM {table}")) for table in before
    } == before
    other = client.post("/organizations", json={"name": "Outra carteira sintética"}).json()["id"]
    assert (
        client.get(f"/organizations/{other}/receivable-import/reconciliation").json()["count"] == 0
    )
    # A cross-organization dimension cannot be imported.
    assert (
        client.post(f"/organizations/{other}/receivable-import/preview", json=payload).status_code
        == 422
    )


def test_unmatched_customer_and_stale_preview_do_not_partially_import(catalog_client):
    client, _ = catalog_client
    org = client.post("/organizations", json={"name": "Validação de carteira"}).json()["id"]
    base = "/organizations/" + org
    payload = {**source({0: {"Nome do cliente": "Cliente não cadastrado"}}), **setup(client, base)}
    data = client.post(base + "/receivable-import/preview", json=payload).json()
    assert data["errors"] == 1 and not data["ready"]
    assert (
        client.post(
            base + "/receivable-import/commit", json={**payload, "token": data["token"]}
        ).status_code
        == 409
    )
    assert client.get(base + "/planned-entries").json()["total"] == 0
    valid = {**payload, **source()}
    data = client.post(base + "/receivable-import/preview", json=valid).json()
    assert (
        client.post(
            base + "/receivable-import/commit", json={**valid, "token": "0" * 64}
        ).status_code
        == 409
    )
    assert client.get(base + "/planned-entries").json()["total"] == 0
