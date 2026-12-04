"""Leitura da carteira Conta Azul; datas e valores da origem permanecem separados."""

import base64
import binascii
import hashlib
import io
import json
import re
import unicodedata
from datetime import date, datetime
from decimal import Decimal, InvalidOperation
from zipfile import BadZipFile, ZipFile

from openpyxl import load_workbook

STATUSES = {"Quitado", "Atrasado", "Em aberto", "Perdido/Desconsiderado"}
HEADERS = [
    "Identificador do cliente",
    "Nome do cliente",
    "Código de referência",
    "Data de competência",
    "Data de vencimento",
    "Data prevista",
    "Recorrência",
    "Quantidade de recorrência",
    "Descrição",
    "Origem do lançamento",
    "Situação",
    "Agendado",
    "Valor original da parcela (R$)",
    "Forma de recebimento",
    "Valor recebido da parcela (R$)",
    "Juros realizado (R$)",
    "Multa realizado (R$)",
    "Desconto realizado (R$)",
    "Valor total recebido da parcela (R$)",
    "Valor da parcela em aberto (R$)",
    "Juros previsto (R$)",
    "Multa previsto (R$)",
    "Desconto previsto (R$)",
    "Valor total da parcela em aberto (R$)",
    "Conta bancária",
    "Data do último pagamento",
    "Nota fiscal",
    "Observações",
]


def normalized(value):
    return " ".join(
        "".join(
            c
            for c in unicodedata.normalize("NFD", str(value or "").casefold())
            if not unicodedata.combining(c)
        ).split()
    )


def document(value):
    return re.sub(r"\D", "", str(value or ""))


def digest(value):
    return hashlib.sha256(
        json.dumps(value, sort_keys=True, default=str, ensure_ascii=False).encode()
    ).hexdigest()


def parse_date(value, required=True):
    if not value and not required:
        return None
    if isinstance(value, datetime):
        return value.date()
    if isinstance(value, date):
        return value
    for fmt in ("%d/%m/%Y", "%Y-%m-%d"):
        try:
            return datetime.strptime(str(value).strip(), fmt).date()
        except ValueError:
            pass
    raise ValueError("Data ausente ou inválida.")


def amount(value):
    try:
        result = Decimal(str(value or 0))
    except InvalidOperation as error:
        raise ValueError("Valor monetário inválido.") from error
    if (
        not result.is_finite()
        or result < 0
        or result >= Decimal("10000000000000000")
        or result != result.quantize(Decimal("0.01"))
    ):
        raise ValueError("Valor monetário deve ser positivo ou zero, com até dois decimais.")
    return result.quantize(Decimal("0.01"))


def parse_receivables(content):
    try:
        raw = base64.b64decode(content, validate=True)
        if len(raw) > 20 * 1024 * 1024:
            raise ValueError("O arquivo deve ter no máximo 20 MB.")
        with ZipFile(io.BytesIO(raw)) as archive:
            if sum(item.file_size for item in archive.infolist()) > 80 * 1024 * 1024:
                raise ValueError("Planilha excede o limite de leitura.")
        workbook = load_workbook(io.BytesIO(raw), read_only=True, data_only=True)
    except (binascii.Error, BadZipFile, OSError, KeyError) as error:
        raise ValueError(
            "Envie a planilha Excel de Contas a Receber exportada do Conta Azul."
        ) from error
    try:
        sheet = next(
            (s for s in workbook if normalized(s.title) == "visao contas a receber"),
            workbook.active,
        )
        if sheet.max_row > 10001 or sheet.max_column > 100:
            raise ValueError("A carteira deve ter no máximo 10.000 títulos e 100 colunas.")
        iterator = sheet.iter_rows(values_only=True)
        headers = next(iterator, ())
        positions = {normalized(name): i for i, name in enumerate(headers) if name}
        if any(normalized(name) not in positions for name in HEADERS):
            raise ValueError(
                "Cabeçalhos da carteira não reconhecidos. Exporte a visão completa de Contas a Receber."
            )
        rows, seen = [], set()
        for number, values in enumerate(iterator, 2):
            if not any(v is not None and str(v).strip() for v in values):
                continue
            source = {
                name: values[positions[normalized(name)]]
                if positions[normalized(name)] < len(values)
                else None
                for name in HEADERS
            }
            try:
                get = source.get
                status = str(get("Situação") or "").strip()
                if status not in STATUSES:
                    raise ValueError("Situação não reconhecida: " + status)
                name, description = (
                    str(get("Nome do cliente") or "").strip(),
                    str(get("Descrição") or "").strip(),
                )
                if not name or not description or len(description) > 300:
                    raise ValueError("Informe cliente e descrição de até 300 caracteres.")
                original = amount(get("Valor original da parcela (R$)"))
                received = amount(get("Valor total recebido da parcela (R$)"))
                outstanding = amount(get("Valor da parcela em aberto (R$)"))
                discount = amount(get("Desconto realizado (R$)"))
                surcharge = amount(get("Juros realizado (R$)")) + amount(
                    get("Multa realizado (R$)")
                )
                if not original:
                    raise ValueError("O valor original precisa ser maior que zero.")
                competence, due = (
                    parse_date(get("Data de competência")),
                    parse_date(get("Data de vencimento")),
                )
                expected = parse_date(get("Data prevista"), required=False) or due
                paid_on = parse_date(get("Data do último pagamento"), required=received > 0)
                if status in ("Quitado", "Perdido/Desconsiderado") and outstanding:
                    raise ValueError("Título encerrado informa saldo em aberto; revise a origem.")
                if status in ("Atrasado", "Em aberto"):
                    # Use the explicitly chosen open-balance column, not forecast totals.
                    adjustment = outstanding - original + received
                    discount, surcharge = max(-adjustment, Decimal(0)), max(adjustment, Decimal(0))
                    if not outstanding:
                        raise ValueError("Título em aberto não possui saldo a receber.")
                loss = (
                    max(Decimal(0), original - received - discount + surcharge)
                    if status == "Perdido/Desconsiderado"
                    else Decimal(0)
                )
                key = digest(
                    [
                        document(get("Identificador do cliente")) or normalized(name),
                        str(get("Código de referência") or ""),
                        competence,
                        due,
                        normalized(description),
                    ]
                )
                if key in seen:
                    raise ValueError("Título repetido dentro do arquivo.")
                seen.add(key)
                rows.append(
                    dict(
                        row=number,
                        key=key,
                        source_hash=digest(source),
                        name=name,
                        document=document(get("Identificador do cliente")),
                        reference=str(get("Código de referência") or ""),
                        description=description,
                        status=status,
                        competence_on=competence,
                        due_on=due,
                        expected_on=expected,
                        received_on=paid_on,
                        original=original,
                        received=received,
                        outstanding=outstanding,
                        discount=discount,
                        surcharge=surcharge,
                        loss=loss,
                        snapshot=source,
                    )
                )
            except (ValueError, InvalidOperation) as error:
                raise ValueError(f"Linha {number}: {error}") from error
        if not rows:
            raise ValueError("A planilha não contém títulos.")
        return raw, rows
    finally:
        workbook.close()
