"""Explicit tabular mapping and the Bradesco Net Empresa adapter."""

import re
import unicodedata
from collections import Counter
from datetime import date, datetime
from decimal import Decimal
from hashlib import sha256
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

from app.statement_parser import Movement, Statement, digits, money


def label(value):
    return " ".join(
        "".join(
            c
            for c in unicodedata.normalize("NFKD", str(value or ""))
            if not unicodedata.combining(c)
        )
        .upper()
        .split()
    )


class ColumnMapping(BaseModel):
    model_config = ConfigDict(extra="forbid")
    first_row: int = Field(ge=1, le=10100)
    last_row: int = Field(ge=1, le=10100)
    date: int = Field(ge=0, lt=50)
    description: int = Field(ge=0, lt=50)
    document: int | None = Field(default=None, ge=0, lt=50)
    amount: int | None = Field(default=None, ge=0, lt=50)
    credit: int | None = Field(default=None, ge=0, lt=50)
    debit: int | None = Field(default=None, ge=0, lt=50)
    balance: int | None = Field(default=None, ge=0, lt=50)
    direction: int | None = Field(default=None, ge=0, lt=50)
    order: Literal["ascending", "descending"] = "ascending"
    carry_date: bool = False
    decimal_format: Literal["BR", "DECIMAL"] = "BR"

    @model_validator(mode="after")
    def coherent(self):
        if self.first_row > self.last_row:
            raise ValueError("A última linha deve vir depois da primeira.")
        if self.amount is None and (self.credit is None or self.debit is None):
            raise ValueError("Associe Valor com sinal ou as colunas Crédito e Débito.")
        if self.amount is not None and (self.credit is not None or self.debit is not None):
            raise ValueError("Escolha Valor com sinal ou Crédito/Débito separados.")
        if self.direction is not None and self.amount is None:
            raise ValueError("A coluna C/D acompanha uma coluna única de valor.")
        fields = (
            self.date,
            self.description,
            self.document,
            self.amount,
            self.credit,
            self.debit,
            self.balance,
            self.direction,
        )
        selected = [v for v in fields if v is not None]
        if len(selected) != len(set(selected)):
            raise ValueError("Associe cada coluna a um único campo.")
        return self


def posted(value):
    if isinstance(value, datetime):
        return value.date()
    if isinstance(value, date):
        return value
    for fmt in ("%d/%m/%Y", "%d/%m/%y", "%Y-%m-%d"):
        try:
            return datetime.strptime(str(value).strip(), fmt).date()
        except ValueError:
            pass
    raise ValueError("Data inválida. Use dia/mês/ano.")


def monetary(value, style):
    if isinstance(value, str) and style == "BR" and "," not in value:
        value = value.replace(".", "")
    return money(value)


def blank(value):
    return value is None or not str(value).strip()


def check_balances(movements, order, opening=None):
    chronological = movements if order == "ascending" else list(reversed(movements))
    if any(a.posted_on > b.posted_on for a, b in zip(chronological, chronological[1:])):
        raise ValueError(
            "A ordem das datas não corresponde à ordem escolhida. Confira o mapeamento."
        )
    expected = opening
    for row in chronological:
        if expected is not None:
            expected += row.signed_amount
        if row.balance is not None:
            if expected is not None and row.balance != expected:
                raise ValueError(
                    f"Linha {row.row}: saldo não confere com a sequência de movimentos."
                )
            expected = row.balance


def identity(rows):
    combined = " ".join(str(v or "") for r in rows[:30] for v in r)
    if "BRADESCO NET EMPRESA" in label(combined):
        found = re.search(r"Ag[eê]ncia:\s*([\d-]+)\s+Conta:\s*([\d-]+)", combined, re.I)
        if found:
            return "237", digits(found[1]), digits(found[2])
        raise ValueError("O cabeçalho do Bradesco não informa agência e conta.")
    if (
        rows
        and len(rows[0]) >= 4
        and label(rows[0][0]) == "AGENCIA"
        and label(rows[0][2]) == "CONTA"
    ):
        return "033", digits(rows[0][1]), digits(rows[0][3])
    return None


def mapped_statement(raw, rows, mapping, account):
    mapping = (
        mapping if isinstance(mapping, ColumnMapping) else ColumnMapping.model_validate(mapping)
    )
    if not account or account.get("currency") != "BRL" or not account.get("active"):
        raise ValueError("Escolha uma conta bancária ativa em BRL para este arquivo.")
    branch = digits(account.get("branch"))
    number = digits(account.get("account_number")) + digits(account.get("account_digit"))
    detected = identity(rows)
    if detected and (
        detected[0] != account.get("bank_code")
        or detected[1].lstrip("0") != branch.lstrip("0")
        or detected[2].lstrip("0") != number.lstrip("0")
    ):
        raise ValueError("A conta selecionada difere do banco, agência ou conta do cabeçalho.")
    if mapping.last_row > len(rows):
        raise ValueError("A última linha ultrapassa o arquivo.")
    movements, last_date = [], None
    for index in range(mapping.first_row - 1, mapping.last_row):
        values = rows[index]
        if all(blank(v) for v in values):
            continue

        def cell(column):
            return values[column] if column is not None and column < len(values) else None

        try:
            date_value = cell(mapping.date)
            if blank(date_value) and mapping.carry_date and last_date:
                day = last_date
            else:
                day = posted(date_value)
            last_date = day
            description = str(cell(mapping.description) or "").strip()
            if not description:
                raise ValueError("Histórico ausente.")
            if mapping.amount is not None:
                amount = monetary(cell(mapping.amount), mapping.decimal_format)
                if mapping.direction is not None:
                    direction = label(cell(mapping.direction))
                    if direction in {"C", "CREDITO", "CREDIT", "ENTRADA", "+"}:
                        if amount < 0:
                            raise ValueError("Valor negativo em uma linha de crédito.")
                    elif direction in {"D", "DEBITO", "DEBIT", "SAIDA", "-"}:
                        amount = -abs(amount)
                    else:
                        raise ValueError("Informe C ou D na coluna de tipo.")
            else:
                credit = (
                    Decimal(0)
                    if blank(cell(mapping.credit))
                    else monetary(cell(mapping.credit), mapping.decimal_format)
                )
                debit = (
                    Decimal(0)
                    if blank(cell(mapping.debit))
                    else monetary(cell(mapping.debit), mapping.decimal_format)
                )
                if credit < 0 or (credit and debit):
                    raise ValueError("Crédito e débito incompatíveis na mesma linha.")
                amount = credit - abs(debit)
            if not amount:
                raise ValueError(
                    "Movimento sem valor; exclua saldos e totais do intervalo de linhas."
                )
            balance = (
                None
                if blank(cell(mapping.balance))
                else monetary(cell(mapping.balance), mapping.decimal_format)
            )
            movements.append(
                Movement(
                    index + 1,
                    day.isoformat(),
                    description,
                    str(cell(mapping.document) or ""),
                    amount,
                    balance,
                )
            )
        except ValueError as error:
            raise ValueError(f"Linha {index + 1}: {error}") from error
    if not movements or len(movements) > 10000:
        raise ValueError("Selecione de 1 a 10.000 movimentos.")
    check_balances(movements, mapping.order)
    return Statement(
        raw,
        sha256(raw).hexdigest(),
        branch,
        number,
        movements,
        str(account["bank_code"]),
        "mapped-tabular-v1",
        mapping.order,
    )


BRADESCO_HEADER = ["DATA", "LANCAMENTO", "DCTO.", "CREDITO (R$)", "DEBITO (R$)", "SALDO (R$)"]


def bradesco(raw, rows):
    bank, branch, account = identity(rows)
    sections, current, opening, expected, totals = [], None, None, None, None
    for number, values in enumerate(rows, 1):
        values = list(values) + [None] * max(0, 6 - len(values))
        if [label(v) for v in values[:6]] == BRADESCO_HEADER:
            if current is not None:
                raise ValueError("Seção do Bradesco sem total de encerramento.")
            current, opening, expected, totals = [], None, None, [Decimal(0), Decimal(0)]
            continue
        if current is None or all(blank(v) for v in values):
            continue
        try:
            if label(values[1]) == "SALDO ANTERIOR":
                if current or opening is not None:
                    raise ValueError("Saldo anterior fora do início da seção.")
                opening = money(values[5])
                expected = opening
                continue
            if label(values[0]) == "TOTAL":
                if money(values[3] or 0) != totals[0] or abs(money(values[4] or 0)) != totals[1]:
                    raise ValueError("Totais de crédito/débito não conferem.")
                if expected is not None and money(values[5]) != expected:
                    raise ValueError("Saldo total não confere.")
                check_balances(current, "ascending", opening)
                sections.append(current)
                current = None
                continue
            day = posted(values[0])
            credit = Decimal(0) if blank(values[3]) else money(values[3])
            debit = Decimal(0) if blank(values[4]) else money(values[4])
            if credit < 0 or (credit and debit) or not (credit or debit) or blank(values[1]):
                raise ValueError("Crédito, débito ou histórico inválido.")
            amount = credit - abs(debit)
            balance = None if blank(values[5]) else money(values[5])
            if expected is not None:
                expected += amount
            elif balance is not None:
                expected = balance
            totals[0] += credit
            totals[1] += abs(debit)
            current.append(
                Movement(
                    number, day.isoformat(), str(values[1]), str(values[2] or ""), amount, balance
                )
            )
        except ValueError as error:
            raise ValueError(f"Linha {number}: {error}") from error
    if current is not None or not sections:
        raise ValueError("Seção do Bradesco incompleta. Confira o arquivo ou use Mapear colunas.")
    movements, known, repeated = [], Counter(), 0
    for section in sections:
        occurrence = Counter()
        for movement in section:
            key = (movement.fingerprint(), movement.balance)
            occurrence[key] += 1
            if occurrence[key] <= known[key]:
                repeated += 1
            else:
                movements.append(movement)
        known |= occurrence
    if not movements:
        raise ValueError("O extrato não contém movimentos.")
    check_balances(movements, "ascending")
    warnings = []
    if repeated:
        warnings.append(
            f"{repeated} movimento(s) repetido(s) na seção Últimos Lançamentos foram considerados uma única vez."
        )
    if any("SALDOS INVEST" in label(v) for row in rows for v in row):
        warnings.append(
            "Saldos de Invest Fácil / Plus são referências de aplicações e não foram importados como movimentos de conta corrente."
        )
    return Statement(
        raw,
        sha256(raw).hexdigest(),
        branch,
        account,
        movements,
        bank,
        "bradesco-net-empresa-v1",
        "ascending",
        warnings,
    )
