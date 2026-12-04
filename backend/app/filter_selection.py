"""Seleções de filtros: união no campo e interseção entre campos."""

from uuid import UUID

from fastapi import HTTPException


def values(value):
    if value is None or value == "":
        return []
    result = list(dict.fromkeys(str(value).split(",")))
    if len(result) > 2000 or any(not item for item in result):
        raise HTTPException(422, "Seleção de filtro inválida.")
    return result


def ids(value):
    try:
        return [UUID(item) for item in values(value)] or None
    except ValueError as error:
        raise HTTPException(422, "Selecione registros válidos para o filtro.") from error


def includes(value, item):
    selected = values(value)
    return not selected or str(item) in selected


def choices(value, allowed):
    selected = values(value)
    if not selected or any(item not in allowed for item in selected):
        raise HTTPException(422, "Opção de filtro inválida.")
    return selected
