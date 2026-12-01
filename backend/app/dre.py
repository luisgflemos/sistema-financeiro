"""User-defined realized cash-basis matrices, totals and percentage bases."""

import hashlib
from datetime import date
from decimal import Decimal
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field, model_validator
from sqlalchemy import text

from app.catalog import lock_organization
from app.financial_monitor import report as monitor_report
from app.planning import audit
from app.statements import actor

router = APIRouter(prefix="/organizations/{organization_id}/dre", tags=["Gerencial"])
Dimension = Literal["category", "subcategory", "center", "year", "month"]


class Node(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: str = Field(min_length=1, max_length=100, pattern=r"^[a-zA-Z0-9_-]+$")
    kind: Literal["member", "field", "total", "percent"]
    label: str = Field(min_length=1, max_length=100)
    dimension: Dimension | None = None
    value: str | None = Field(default=None, max_length=100)
    refs: list[str] = Field(default_factory=list, max_length=150)
    column_ref: str | None = Field(default=None, max_length=1000)
    base_ref: str | None = Field(default=None, max_length=1000)

    @model_validator(mode="after")
    def coherent(self):
        if not self.label.strip():
            raise ValueError("Informe o nome do item.")
        if self.kind in ("member", "field"):
            if not self.dimension or (self.kind == "member" and self.value is None):
                raise ValueError("Escolha uma dimensão e seu valor.")
        elif self.kind == "total" and not self.refs:
            raise ValueError("Selecione os componentes da totalização.")
        elif self.kind == "percent" and (not self.column_ref or not self.base_ref):
            raise ValueError("Escolha a coluna de valores e o totalizador de base.")
        return self


class Filter(BaseModel):
    model_config = ConfigDict(extra="forbid")
    dimension: Dimension
    values: list[str] = Field(max_length=300)


class Layout(BaseModel):
    model_config = ConfigDict(extra="forbid")
    rows: list[Node] = Field(default_factory=list, max_length=100)
    columns: list[Node] = Field(default_factory=list, max_length=100)
    filters: list[Filter] = Field(default_factory=list, max_length=5)
    start: date | None = None
    end: date | None = None

    @model_validator(mode="after")
    def unique(self):
        ids = [n.id for n in self.rows + self.columns]
        if len(ids) != len(set(ids)):
            raise ValueError("Cada item deve ter uma identificação própria.")
        if len({f.dimension for f in self.filters}) != len(self.filters):
            raise ValueError("Use um filtro por dimensão.")
        if any(n.kind == "percent" for n in self.rows):
            raise ValueError("Percentuais são incluídos nas colunas.")
        return self


def prepare(source):
    facts = []
    for row in source["rows"]:
        for period, amount in row["months"].items():
            facts.append(
                {
                    "category": str(row["category_id"]),
                    "subcategory": str(row["subcategory_id"] or ""),
                    "is_rateio": bool(row.get("is_rateio")),
                    "center": str(row["cost_center_id"] or ""),
                    "year": period[:4],
                    "month": period[:7],
                    "amount": Decimal(amount),
                }
            )
    names = {}
    for dim, table in (
        ("category", "categories"),
        ("subcategory", "subcategories"),
        ("center", "cost_centers"),
    ):
        names[dim] = {str(r["id"]): r["name"] for r in source["catalogs"][table]}
    names["center"][""] = "Sem centro de custos"
    names["subcategory"][""] = "Sem subclassificação"
    names["year"] = {f["year"]: f["year"] for f in facts}
    names["month"] = {f["month"]: month_label(f["month"]) for f in facts}
    parents = {str(r["id"]): str(r["category_id"]) for r in source["catalogs"]["subcategories"]}
    for category in source.get("rateio_categories", []):
        synthetic = "rateio:" + str(category)
        names["subcategory"][synthetic] = "Rateio"
        parents[synthetic] = str(category)
    for fact in facts:
        if fact["subcategory"].startswith("rateio:"):
            names["subcategory"][fact["subcategory"]] = "Rateio"
            parents[fact["subcategory"]] = fact["category"]
    return facts, names, parents


def month_label(value):
    months = ("jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez")
    return months[int(value[5:7]) - 1] + "/" + value[:4]


def add_period(names, dimension, value):
    try:
        if dimension == "year" and len(value) == 4:
            date(int(value), 1, 1)
            names[dimension][value] = value
        elif dimension == "month" and len(value) == 7:
            date.fromisoformat(value + "-01")
            names[dimension][value] = month_label(value)
        else:
            raise ValueError()
    except (ValueError, TypeError):
        raise HTTPException(422, "Escolha um ano ou mês válido.") from None


def matrix(source, layout):
    facts, names, parents = prepare(source)
    # A saved period selection remains meaningful when another date filter leaves it empty.
    for node in layout.rows + layout.columns:
        if node.kind == "member" and node.dimension in ("year", "month"):
            add_period(names, node.dimension, node.value)
    for f in layout.filters:
        if f.dimension in ("year", "month"):
            for value in f.values:
                add_period(names, f.dimension, value)
        if any(v not in names[f.dimension] for v in f.values):
            raise HTTPException(
                422, "Um filtro não pertence ao histórico ou aos cadastros desta organização."
            )
    category_natures = {str(row["id"]): row.get("kind") for row in source["catalogs"]["categories"]}

    def matches(fact, dimension, value):
        if dimension == "subcategory" and str(value).startswith("rateio:"):
            return fact["is_rateio"] and fact["category"] == str(value).removeprefix("rateio:")
        return fact[dimension] == value

    selected = {
        i
        for i, r in enumerate(facts)
        if all(
            not f.values or any(matches(r, f.dimension, v) for v in f.values)
            for f in layout.filters
        )
    }
    row_lookup, col_lookup = {}, {}
    warning = []

    def order(dim, value):
        return value if dim in ("year", "month") else names[dim].get(value, value).casefold()

    def axis(items, lookup):
        roots = []

        def make(identifier, label, subset, dimension=None, value=None, remaining=()):
            node = {
                "id": identifier,
                "label": label,
                "kind": "member",
                "children": [],
                "indices": subset,
            }
            category = (
                value
                if dimension == "category"
                else parents.get(value)
                if dimension == "subcategory"
                else None
            )
            nature = category_natures.get(category)
            if nature is None:
                natures = {category_natures.get(facts[i]["category"]) for i in subset}
                if len(natures) == 1:
                    nature = natures.pop()
            if dimension == "subcategory" and str(value).startswith("rateio:"):
                node["is_rateio"] = True
            if nature in {"REVENUE", "EXPENSE"}:
                node["nature"] = nature
            if identifier in lookup:
                raise HTTPException(422, "Identificação de campo repetida.")
            lookup[identifier] = node
            child_dim = None
            tail = remaining
            if dimension == "category" and (not remaining or remaining[0] != "subcategory"):
                child_dim = "subcategory"
            elif dimension == "year" and (not remaining or remaining[0] != "month"):
                child_dim = "month"
            elif remaining:
                child_dim, *tail = remaining
            if child_dim:
                values = sorted(
                    {facts[i][child_dim] for i in subset},
                    key=lambda v: order(child_dim, v),
                )
                if child_dim == "subcategory" and dimension == "category":
                    values = sorted(
                        [v for v, p in parents.items() if p == value]
                        + ([""] if any(facts[i][child_dim] == "" for i in subset) else []),
                        key=lambda v: (
                            str(v).startswith("rateio:"),
                            names[child_dim][v].casefold(),
                        ),
                    )
                if dimension == "category" and child_dim == "subcategory" and nature == "EXPENSE":
                    for allocated in (False, True):
                        group_id = identifier + (
                            "/subcategory:rateio:" + str(value) if allocated else "/direct"
                        )
                        group_indices = {i for i in subset if facts[i]["is_rateio"] == allocated}
                        group = make(
                            group_id,
                            "Despesas oriundas de rateio"
                            if allocated
                            else "Despesas com apropriação direta",
                            group_indices,
                        )
                        group["allocation_group"] = "rateio" if allocated else "direct"
                        group["nature"] = "EXPENSE"
                        if allocated:
                            group["is_rateio"] = True
                        for v in values:
                            if str(v).startswith("rateio:"):
                                continue
                            indices = {i for i in group_indices if facts[i][child_dim] == v}
                            # Preserve existing direct-subclass references in saved models.
                            child_id = (group_id if allocated else identifier) + "/subcategory:" + v
                            child = make(
                                child_id, names[child_dim].get(v, v), indices, child_dim, v, tail
                            )
                            if allocated:

                                def mark_rateio(n):
                                    n["is_rateio"] = True
                                    for c in n["children"]:
                                        mark_rateio(c)

                                mark_rateio(child)
                            group["children"].append(child)
                        node["children"].append(group)
                    return node
                for v in values:
                    indices = {i for i in subset if facts[i][child_dim] == v}
                    node["children"].append(
                        make(
                            identifier + "/" + child_dim + ":" + v,
                            names[child_dim].get(v, v),
                            indices,
                            child_dim,
                            v,
                            tail,
                        )
                    )
            return node

        pos = 0
        while pos < len(items):
            item = items[pos]
            if item.kind == "percent":
                if (
                    item.column_ref not in lookup
                    or item.base_ref not in row_lookup
                    or row_lookup[item.base_ref]["kind"] != "total"
                ):
                    raise HTTPException(
                        422,
                        "O percentual precisa de uma coluna anterior e de um totalizador nas linhas.",
                    )
                if lookup[item.column_ref]["kind"] == "percent":
                    raise HTTPException(422, "A base do percentual deve ser uma coluna de valores.")
                node = {
                    "id": item.id,
                    "label": item.label,
                    "kind": "percent",
                    "children": [],
                    "indices": lookup[item.column_ref]["indices"],
                    "base_ref": item.base_ref,
                    "column_ref": item.column_ref,
                }
                lookup[item.id] = node
                roots.append(node)
            elif item.kind == "total":
                if len(item.refs) != len(set(item.refs)) or any(
                    ref not in lookup for ref in item.refs
                ):
                    raise HTTPException(
                        422,
                        "Totalizadores devem usar componentes anteriores do mesmo eixo. Confira a ordem dos campos.",
                    )
                if any(lookup[ref]["kind"] == "percent" for ref in item.refs):
                    raise HTTPException(422, "Totalize valores, não colunas percentuais.")
                indices = set()
                overlap = False
                for ref in item.refs:
                    overlap |= bool(indices & lookup[ref]["indices"])
                    indices |= lookup[ref]["indices"]
                if overlap:
                    warning.append(
                        f"{item.label}: valores presentes em mais de um componente foram contados uma única vez."
                    )
                node = {
                    "id": item.id,
                    "label": item.label,
                    "kind": "total",
                    "children": [],
                    "indices": indices,
                    "components": [lookup[ref]["label"] for ref in item.refs],
                }
                lookup[item.id] = node
                roots.append(node)
            else:
                members = [item]
                if item.kind == "member":
                    while pos + 1 < len(items) and items[pos + 1].kind == "member":
                        pos += 1
                        members.append(items[pos])
                remaining = []
                while pos + 1 < len(items) and items[pos + 1].kind == "field":
                    pos += 1
                    remaining.append(items[pos].dimension)
                for current in members:
                    if current.kind == "member" and current.value not in names[current.dimension]:
                        raise HTTPException(
                            422,
                            "Um campo não pertence ao histórico ou aos cadastros desta organização.",
                        )
                    if len(remaining) != len(set(remaining)) or current.dimension in remaining:
                        raise HTTPException(422, "Use dimensões distintas na hierarquia.")
                    values = (
                        [current.value]
                        if current.kind == "member"
                        else sorted(
                            {facts[i][current.dimension] for i in selected},
                            key=lambda v: order(current.dimension, v),
                        )
                    )
                    generated = []
                    for value in values:
                        identifier = (
                            current.id if current.kind == "member" else current.id + ":" + value
                        )
                        generated.append(
                            make(
                                identifier,
                                current.label
                                if current.kind == "member"
                                else names[current.dimension].get(value, value),
                                {
                                    i
                                    for i in selected
                                    if matches(facts[i], current.dimension, value)
                                },
                                current.dimension,
                                value,
                                remaining,
                            )
                        )
                    roots.extend(generated)
                    if current.kind == "field":
                        lookup[current.id] = {
                            "id": current.id,
                            "label": current.label,
                            "kind": "member",
                            "indices": set().union(*(n["indices"] for n in generated)),
                            "children": [],
                        }
            pos += 1
        if not items:
            roots.append(make("all", "Total", selected))
        return roots

    rows = axis(layout.rows, row_lookup)
    columns = axis(layout.columns, col_lookup)
    if len(row_lookup) * len(col_lookup) > 150000:
        raise HTTPException(
            422, "A matriz ficou muito grande. Restrinja os filtros ou as dimensões."
        )
    values = {}

    def amount(indices):
        return sum((facts[i]["amount"] for i in indices), Decimal(0))

    for rid, row in row_lookup.items():
        values[rid] = {}
        for cid, column in col_lookup.items():
            value = amount(row["indices"] & column["indices"])
            if column["kind"] == "percent":
                base = amount(row_lookup[column["base_ref"]]["indices"] & column["indices"])
                values[rid][cid] = (
                    f"{(value / base * 100).quantize(Decimal('0.01')):.2f}" if base else None
                )
            else:
                values[rid][cid] = f"{value:.2f}"

    def column_nodes(nodes):
        return [
            n
            for root in nodes
            for n in [root, *column_nodes(root["children"])]
            if n["kind"] != "percent"
        ]

    displayed_columns = column_nodes(columns)

    def has_value(node):
        return any(
            amount(node["indices"] & c["indices"]).quantize(Decimal(".01")) != 0
            for c in displayed_columns
        ) or any(has_value(c) for c in node["children"])

    def public(nodes, hide_zero=False, depth=0):
        return [
            {
                k: public(v, hide_zero, depth + 1) if k == "children" else v
                for k, v in n.items()
                if k != "indices"
            }
            for n in nodes
            if not hide_zero or depth == 0 or has_value(n)
        ]

    return {
        "rows": public(rows, hide_zero=True),
        "component_rows": public(rows),
        "columns": public(columns),
        "values": values,
        "warnings": warning,
        "start": source["start"],
        "end": source["end"],
        "pending": source["pending"],
        "catalogs": source["catalogs"],
        "periods": {
            d: [{"value": v, "label": label} for v, label in sorted(names[d].items())]
            for d in ("year", "month")
        },
    }


def calculate(connection, org, layout):
    source = monitor_report(connection, org, layout.start, layout.end, None, None, None, None, None)
    natures = {
        str(row["id"]): row["kind"]
        for row in connection.execute(
            text("SELECT id,kind FROM categories WHERE organization_id=:org"), {"org": org}
        ).mappings()
    }
    source["rateio_categories"] = (
        connection.execute(
            text("""SELECT DISTINCT item->>'category_id'
        FROM allocation_rule_versions v JOIN allocation_rules r ON r.id=v.rule_id
        CROSS JOIN LATERAL jsonb_array_elements(coalesce(v.config->'scopes',jsonb_build_array(jsonb_build_object('category_id',v.config->>'category_id')))) item
        JOIN categories c ON c.id=CAST(item->>'category_id' AS uuid)
        WHERE r.organization_id=:org AND c.organization_id=:org"""),
            {"org": org},
        )
        .scalars()
        .all()
    )
    for category in source["catalogs"]["categories"]:
        category["kind"] = natures.get(str(category["id"]))
    return matrix(source, layout)


@router.post("/preview")
def preview(organization_id: UUID, payload: Layout, request: Request):
    with request.app.state.database.connect() as connection:
        if not connection.in_transaction():
            connection.execution_options(isolation_level="REPEATABLE READ")
        with connection.begin_nested() if connection.in_transaction() else connection.begin():
            return calculate(connection, organization_id, payload)


@router.get("/models")
def models(organization_id: UUID, request: Request):
    with request.app.state.database.connect() as connection:
        return [
            dict(r)
            for r in connection.execute(
                text(
                    "SELECT id,name,config,version FROM dre_models WHERE organization_id=:org ORDER BY name"
                ),
                {"org": organization_id},
            ).mappings()
        ]


class SaveModel(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: UUID | None = None
    name: str = Field(min_length=1, max_length=100)
    config: Layout
    expected_version: int = Field(default=0, ge=0)
    request_key: UUID


@router.post("/models")
def save(organization_id: UUID, payload: SaveModel, request: Request):
    if not payload.name.strip():
        raise HTTPException(422, "Informe o nome do modelo.")
    digest = hashlib.sha256(payload.model_dump_json().encode()).hexdigest()
    with request.app.state.database.begin() as connection:
        lock_organization(connection, organization_id)
        prior = connection.scalar(
            text(
                "SELECT new_json FROM audit_events WHERE organization_id=:org AND entity_id=:key AND action='save_dre_model'"
            ),
            {"org": organization_id, "key": payload.request_key},
        )
        if prior:
            if prior["hash"] != digest:
                raise HTTPException(409, "Esta confirmação já foi utilizada com outros dados.")
            return dict(
                connection.execute(
                    text(
                        "SELECT id,name,config,version FROM dre_models WHERE id=:id AND organization_id=:org"
                    ),
                    {"id": prior["model_id"], "org": organization_id},
                )
                .mappings()
                .one()
            )
        calculate(connection, organization_id, payload.config)
        old = None
        if payload.id:
            old = (
                connection.execute(
                    text("SELECT * FROM dre_models WHERE id=:id AND organization_id=:org"),
                    {"id": payload.id, "org": organization_id},
                )
                .mappings()
                .one_or_none()
            )
            if not old:
                raise HTTPException(404, "Modelo não encontrado.")
            if old["version"] != payload.expected_version:
                raise HTTPException(
                    409,
                    "Este modelo foi alterado por outro operador. Abra a versão atual antes de salvar.",
                )
        elif payload.expected_version:
            raise HTTPException(422, "Confira a versão do modelo.")
        duplicate = connection.scalar(
            text(
                "SELECT id FROM dre_models WHERE organization_id=:org AND lower(name)=lower(:name)"
            ),
            {"org": organization_id, "name": payload.name.strip()},
        )
        if duplicate and duplicate != payload.id:
            raise HTTPException(
                409, "Já existe um modelo com esse nome. Escolha outro nome ou abra o existente."
            )
        args = {
            "org": organization_id,
            "name": payload.name.strip(),
            "config": payload.config.model_dump_json(),
            "actor": actor(connection),
            "id": payload.id,
        }
        if old:
            sql = "UPDATE dre_models SET name=:name,config=CAST(:config AS jsonb),version=version+1,actor_id=:actor,updated_at=clock_timestamp() WHERE id=:id AND organization_id=:org RETURNING id,name,config,version"
        else:
            sql = "INSERT INTO dre_models(organization_id,name,config,actor_id) VALUES(:org,:name,CAST(:config AS jsonb),:actor) RETURNING id,name,config,version"
        model = dict(connection.execute(text(sql), args).mappings().one())
        audit(
            connection,
            organization_id,
            "dre_models",
            model["id"],
            "update" if old else "create",
            dict(old) if old else None,
            model,
        )
        audit(
            connection,
            organization_id,
            "dre_requests",
            payload.request_key,
            "save_dre_model",
            new={"hash": digest, "model_id": model["id"]},
        )
        return model
