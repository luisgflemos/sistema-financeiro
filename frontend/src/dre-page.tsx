import { useEffect, useRef, useState } from "react";
import { api } from "./api";
import { Modal } from "./modal";
import { SearchSelect } from "./search-select";
import { brl } from "./currency";
import "./dre.css";

type Dimension = "category" | "subcategory" | "center" | "year" | "month";
type Axis = "rows" | "columns";
type Item = {
  id: string;
  kind: "field" | "member" | "total" | "percent";
  label: string;
  dimension?: Dimension;
  value?: string;
  refs?: string[];
  column_ref?: string;
  base_ref?: string;
};
type Filter = { dimension: Dimension; values: string[] };
type Layout = {
  rows: Item[];
  columns: Item[];
  filters: Filter[];
  start: string | null;
  end: string | null;
};
type Tree = {
  id: string;
  label: string;
  kind: string;
  children: Tree[];
  components?: string[];
  base_ref?: string;
  column_ref?: string;
};
type CatalogRow = { id: string; name: string; category_id?: string };
type Report = {
  rows: Tree[];
  columns: Tree[];
  values: Record<string, Record<string, string | null>>;
  warnings: string[];
  start: string;
  end: string;
  pending: { count: number; amount: string };
  catalogs: Record<string, CatalogRow[]>;
  periods: Record<string, { value: string; label: string }[]>;
};
type Model = { id: string; name: string; version: number; config: Layout };
type Editor = {
  kind: "total" | "percent" | "filter";
  axis: Axis;
  item?: Item;
  dimension?: Dimension;
  column?: string;
};
const labels: Record<Dimension, string> = {
  year: "Ano",
  month: "Mês",
  category: "Classificação",
  subcategory: "Subclassificação",
  center: "Centro de Custos",
};
const fresh = (): Layout => ({
  rows: [],
  columns: [],
  filters: [],
  start: null,
  end: null,
});
const uid = () => crypto.randomUUID();
const flatten = (nodes: Tree[], depth = 0): (Tree & { depth: number })[] =>
  nodes.flatMap((n) => [{ ...n, depth }, ...flatten(n.children, depth + 1)]);
const visible = (
  nodes: Tree[],
  expanded: Set<string>,
  depth = 0,
): (Tree & { depth: number })[] =>
  nodes.flatMap((n) => [
    { ...n, depth },
    ...(expanded.has(n.id) ? visible(n.children, expanded, depth + 1) : []),
  ]);

export function DrePage({ organizationId }: { organizationId: string }) {
  const path = `/organizations/${organizationId}/dre`;
  const [builderOpen, setBuilderOpen] = useState(true);
  const [fieldPosition, setFieldPosition] = useState<{
    left: number;
    top: number;
  } | null>(null);
  const moving = useRef<{ x: number; y: number } | null>(null);
  const [layout, setLayout] = useState<Layout>(fresh);
  const [refresh, setRefresh] = useState(0);
  const [report, setReport] = useState<Report | null>(null);
  const [models, setModels] = useState<Model[]>([]);
  const [model, setModel] = useState<Model | null>(null);
  const [name, setName] = useState("Minha DRE");
  const [loading, setLoading] = useState(false),
    [saving, setSaving] = useState(false);
  const [error, setError] = useState(""),
    [notice, setNotice] = useState("");
  const [fieldsOpen, setFieldsOpen] = useState(true),
    [search, setSearch] = useState("");
  const [expanded, setExpanded] = useState(new Set<string>());
  const [editor, setEditor] = useState<Editor | null>(null);
  const [editName, setEditName] = useState(""),
    [refs, setRefs] = useState<string[]>([]);
  const [column, setColumn] = useState(""),
    [base, setBase] = useState("");
  const [editSearch, setEditSearch] = useState("");
  const [requestKey, setRequestKey] = useState(uid);
  useEffect(() => {
    setLayout(fresh());
    setReport(null);
    setModel(null);
    setName("Minha DRE");
    setNotice("");
    setEditor(null);
    const controller = new AbortController();
    api<Model[]>(path + "/models", { signal: controller.signal })
      .then(setModels)
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message);
      });
    return () => controller.abort();
  }, [path]);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError("");
    const timer = setTimeout(() => {
      api<Report>(path + "/preview", {
        method: "POST",
        body: JSON.stringify(layout),
        signal: controller.signal,
      })
        .then(setReport)
        .catch((e) => {
          if (!controller.signal.aborted) setError(e.message);
        })
        .finally(() => {
          if (!controller.signal.aborted) setLoading(false);
        });
    }, 250);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [path, layout, refresh]);
  function change(next: Layout) {
    setLayout(next);
    setRequestKey(uid());
    setNotice("");
  }
  function options(dim: Dimension) {
    if (dim === "year" || dim === "month") return report?.periods[dim] ?? [];
    const table =
      dim === "center"
        ? "cost_centers"
        : dim === "category"
          ? "categories"
          : "subcategories";
    const list = (report?.catalogs[table] ?? []).map((r) => ({
      value: r.id,
      label: r.name,
    }));
    return dim === "center"
      ? [...list, { value: "", label: "Sem centro de custos" }]
      : list;
  }
  function place(
    item: Item,
    target: Axis | "filters",
    index?: number,
    from?: Axis,
  ) {
    if (target === "filters") {
      if (!item.dimension) return;
      const existing = layout.filters.find(
        (f) => f.dimension === item.dimension,
      );
      const values =
        item.kind === "member"
          ? [...new Set([...(existing?.values ?? []), item.value ?? ""])]
          : (existing?.values ?? []);
      change({
        ...layout,
        filters: [
          ...layout.filters.filter((f) => f.dimension !== item.dimension),
          { dimension: item.dimension, values },
        ],
      });
      return;
    }
    if (item.kind === "percent" && target !== "columns") {
      setError("Percentuais ficam nas colunas.");
      return;
    }
    const next = {
      ...layout,
      rows: [...layout.rows],
      columns: [...layout.columns],
    };
    const oldIndex =
      from === target ? layout[target].findIndex((n) => n.id === item.id) : -1;
    if (from) next[from] = next[from].filter((n) => n.id !== item.id);
    const insertion =
      index === undefined
        ? next[target].length
        : index - (oldIndex >= 0 && oldIndex < index ? 1 : 0);
    next[target].splice(insertion, 0, from ? item : { ...item, id: uid() });
    change(next);
  }
  function dragged(e: React.DragEvent, item: Item, from?: Axis) {
    e.dataTransfer.setData(
      "application/finare-dre",
      JSON.stringify({ item, from }),
    );
    e.dataTransfer.effectAllowed = "copyMove";
  }
  function dropped(
    e: React.DragEvent,
    target: Axis | "filters",
    index?: number,
  ) {
    e.preventDefault();
    e.stopPropagation();
    try {
      const data = JSON.parse(e.dataTransfer.getData("application/finare-dre"));
      place(data.item, target, index, data.from);
    } catch {
      /* Other drag formats do not change the model. */
    }
  }
  function openEditor(value: Editor) {
    setEditor(value);
    setEditName(value.item?.label ?? (value.kind === "total" ? "" : "%"));
    setRefs(
      value.kind === "filter"
        ? (layout.filters.find((f) => f.dimension === value.dimension)
            ?.values ?? [])
        : (value.item?.refs ?? []),
    );
    setColumn(value.item?.column_ref ?? value.column ?? "");
    setBase(value.item?.base_ref ?? "");
    setEditSearch("");
  }
  function applyEditor() {
    if (!editor) return;
    if (editor.kind === "filter") {
      change({
        ...layout,
        filters: layout.filters.map((f) =>
          f.dimension === editor.dimension ? { ...f, values: refs } : f,
        ),
      });
    } else {
      const item: Item = {
        id: editor.item?.id ?? uid(),
        kind: editor.kind,
        label: editName.trim(),
        ...(editor.kind === "total"
          ? { refs }
          : { column_ref: column, base_ref: base }),
      };
      const list = layout[editor.axis];
      change({
        ...layout,
        [editor.axis]: editor.item
          ? list.map((n) => (n.id === item.id ? item : n))
          : [...list, item],
      });
    }
    setEditor(null);
  }
  async function save() {
    setSaving(true);
    setError("");
    try {
      const saved = await api<Model>(path + "/models", {
        method: "POST",
        body: JSON.stringify({
          id: model?.id ?? null,
          name,
          config: layout,
          expected_version: model?.version ?? 0,
          request_key: requestKey,
        }),
      });
      setModel(saved);
      setModels((old) => [...old.filter((m) => m.id !== saved.id), saved]);
      setNotice("Modelo salvo.");
      setBuilderOpen(false);
      setRequestKey(uid());
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  }
  const rowNodes = report ? visible(report.rows, expanded) : [];
  const colNodes = report ? visible(report.columns, expanded) : [];
  const allRows = report ? flatten(report.rows) : [];
  const allColumns = report ? flatten(report.columns) : [];
  const priorItems = editor
    ? layout[editor.axis].slice(
        0,
        editor.item
          ? layout[editor.axis].findIndex((n) => n.id === editor.item?.id)
          : undefined,
      )
    : [];
  const totalOptions = (
    editor?.axis === "columns" ? allColumns : allRows
  ).filter(
    (n) =>
      n.kind !== "percent" &&
      priorItems.some(
        (i) =>
          n.id === i.id ||
          n.id.startsWith(i.id + ":") ||
          n.id.startsWith(i.id + "/"),
      ),
  );
  function toggle(id: string) {
    setExpanded((old) => {
      const next = new Set(old);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }
  function field(item: Item, nested = false) {
    return (
      <div
        className={"dre-field " + (nested ? "dre-field-child" : "")}
        key={item.id}
        draggable
        onDragStart={(e) => dragged(e, item)}
      >
        <span className="dre-grip" aria-hidden="true">
          ⠿
        </span>
        <span>{item.label}</span>
        <select
          aria-label={`Adicionar ${item.label}`}
          value=""
          onChange={(e) => {
            if (e.target.value) place(item, e.target.value as Axis | "filters");
          }}
        >
          <option value="">＋</option>
          <option value="rows">Linhas</option>
          <option value="columns">Colunas</option>
          <option value="filters">Filtros</option>
        </select>
      </div>
    );
  }
  return (
    <section className="dre-page">
      <header className="page-heading">
        <div>
          <h1>DRE</h1>
          <p className="page-subtitle">
            Resultado realizado. Organize os campos e defina suas totalizações.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setFieldsOpen((v) => !v)}
          aria-expanded={fieldsOpen}
        >
          Lista de campos
        </button>
      </header>
      <div className="panel dre-toolbar">
        <div>
          <label htmlFor="dre-model">Modelo</label>
          <SearchSelect
            id="dre-model"
            ariaLabel="Modelo"
            value={model?.id ?? ""}
            onChange={(id) => {
              const selected = models.find((m) => m.id === id);
              if (selected) {
                setBuilderOpen(false);
                setModel(selected);
                setName(selected.name);
                change(selected.config);
                setExpanded(new Set());
              } else {
                setBuilderOpen(true);
                setModel(null);
                setName("Minha DRE");
                change(fresh());
              }
            }}
            options={[
              { value: "", label: "Novo modelo" },
              ...models.map((m) => ({ value: m.id, label: m.name })),
            ]}
          />
        </div>
        <label>
          Nome do modelo
          <input
            maxLength={100}
            value={name}
            onChange={(e) => {
              setName(e.target.value);
              setRequestKey(uid());
              setNotice("");
            }}
          />
        </label>
        <label>
          De
          <input
            type="date"
            value={layout.start ?? ""}
            onChange={(e) =>
              change({ ...layout, start: e.target.value || null })
            }
          />
        </label>
        <label>
          Até
          <input
            type="date"
            value={layout.end ?? ""}
            onChange={(e) => change({ ...layout, end: e.target.value || null })}
          />
        </label>
        <button
          type="button"
          onClick={() => {
            setBuilderOpen(true);
            setModel(null);
            setName("Minha DRE");
            change(fresh());
          }}
        >
          Novo
        </button>
        <button
          type="button"
          className="primary"
          disabled={saving || loading || !!error || !name.trim()}
          onClick={() => void save()}
        >
          {saving ? "Salvando…" : "Salvar modelo"}
        </button>
      </div>
      <details
        className="panel dre-builder"
        open={builderOpen}
        onToggle={(e) => setBuilderOpen(e.currentTarget.open)}
      >
        <summary>
          Organizar a DRE <small>Arraste os campos ou use ＋ na lista</small>
        </summary>
        <div className="dre-areas">
          {(["rows", "columns"] as Axis[]).map((axis) => (
            <div
              className="dre-drop"
              key={axis}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => dropped(e, axis)}
            >
              <header>
                <strong>{axis === "rows" ? "Linhas" : "Colunas"}</strong>
                <button
                  type="button"
                  onClick={() => openEditor({ kind: "total", axis })}
                >
                  ＋ Totalização
                </button>
              </header>
              {!layout[axis].length && <p>Arraste os campos para cá</p>}
              <ol>
                {layout[axis].map((item, index) => (
                  <li
                    key={item.id}
                    draggable
                    onDragStart={(e) => dragged(e, item, axis)}
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={(e) => dropped(e, axis, index)}
                    className={"dre-chip dre-chip-" + item.kind}
                  >
                    <span aria-hidden="true">⠿</span>
                    <span>{item.label}</span>
                    <div>
                      {(item.kind === "total" || item.kind === "percent") && (
                        <button
                          type="button"
                          aria-label={`Editar ${item.label}`}
                          onClick={() =>
                            openEditor({
                              kind: item.kind as "total" | "percent",
                              axis,
                              item,
                            })
                          }
                        >
                          Editar
                        </button>
                      )}
                      <button
                        type="button"
                        aria-label={`Mover ${item.label} para cima`}
                        disabled={!index}
                        onClick={() => {
                          const list = [...layout[axis]];
                          [list[index - 1], list[index]] = [
                            list[index],
                            list[index - 1],
                          ];
                          change({ ...layout, [axis]: list });
                        }}
                      >
                        ↑
                      </button>
                      <button
                        type="button"
                        aria-label={`Remover ${item.label}`}
                        onClick={() =>
                          change({
                            ...layout,
                            [axis]: layout[axis].filter(
                              (n) => n.id !== item.id,
                            ),
                          })
                        }
                      >
                        ×
                      </button>
                    </div>
                  </li>
                ))}
              </ol>
              {axis === "columns" && (
                <button
                  type="button"
                  onClick={() => openEditor({ kind: "percent", axis })}
                >
                  ＋ Coluna percentual
                </button>
              )}
            </div>
          ))}
          <div
            className="dre-drop"
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => dropped(e, "filters")}
          >
            <header>
              <strong>Filtros</strong>
            </header>
            {!layout.filters.length && <p>Arraste uma dimensão para filtrar</p>}
            {layout.filters.map((f) => (
              <div className="dre-chip" key={f.dimension}>
                <button
                  type="button"
                  onClick={() =>
                    openEditor({
                      kind: "filter",
                      axis: "rows",
                      dimension: f.dimension,
                    })
                  }
                >
                  {labels[f.dimension]} ·{" "}
                  {f.values.length
                    ? `${f.values.length} selecionados`
                    : "Todos"}
                </button>
                <button
                  type="button"
                  aria-label={`Remover filtro ${labels[f.dimension]}`}
                  onClick={() =>
                    change({
                      ...layout,
                      filters: layout.filters.filter(
                        (v) => v.dimension !== f.dimension,
                      ),
                    })
                  }
                >
                  ×
                </button>
              </div>
            ))}
          </div>
        </div>
      </details>
      {error && (
        <p className="error" role="alert">
          {error} A prévia anterior foi preservada; ajuste os campos para
          atualizar.
        </p>
      )}
      {notice && <p role="status">{notice}</p>}
      {report?.pending.count ? (
        <p className="dre-warning">
          {report.pending.count} movimentos ainda sem identificação completa não
          compõem a DRE.
        </p>
      ) : null}
      {report?.warnings.map((w) => (
        <p className="dre-warning" key={w}>
          {w}
        </p>
      ))}
      <section
        className="panel dre-result"
        aria-label="Matriz da DRE"
        aria-busy={loading}
      >
        <header>
          <strong>{name || "DRE"}</strong>
          <span>
            {loading ? "Atualizando…" : "Soma dos valores realizados · BRL"}
          </span>
          <button
            type="button"
            className="primary"
            disabled={loading}
            onClick={() => setRefresh((v) => v + 1)}
          >
            Atualizar
          </button>
          <button
            type="button"
            onClick={() =>
              setExpanded(new Set([...allRows, ...allColumns].map((n) => n.id)))
            }
          >
            Expandir tudo
          </button>
          <button type="button" onClick={() => setExpanded(new Set())}>
            Recolher tudo
          </button>
        </header>
        {!layout.rows.length && (
          <p className="dre-empty">
            Comece adicionando classificações às linhas. Depois, crie seus
            totalizadores.
          </p>
        )}
        {report && (
          <div className="dre-scroll">
            <table className="dre-matrix">
              <thead>
                <tr>
                  <th>Dimensões</th>
                  {colNodes.map((c) => (
                    <th key={c.id} className={"dre-col-" + c.kind}>
                      <div className="dre-column-title">
                        {c.children.length > 0 && (
                          <button
                            type="button"
                            aria-label={`${expanded.has(c.id) ? "Recolher" : "Expandir"} coluna ${c.label}`}
                            onClick={() => toggle(c.id)}
                          >
                            {expanded.has(c.id) ? "−" : "+"}
                          </button>
                        )}
                        {c.label}
                      </div>
                      {c.kind === "percent" ? (
                        <small>
                          Base:{" "}
                          {allRows.find((r) => r.id === c.base_ref)?.label}
                        </small>
                      ) : (
                        <button
                          className="dre-percent-link"
                          type="button"
                          aria-label={`Adicionar percentual para ${c.label}`}
                          onClick={() =>
                            openEditor({
                              kind: "percent",
                              axis: "columns",
                              column: c.id,
                            })
                          }
                        >
                          ＋ %
                        </button>
                      )}
                      {c.components && (
                        <small title={c.components.join(" + ")}>
                          {c.components.join(" + ")}
                        </small>
                      )}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rowNodes.map((r) => (
                  <tr key={r.id} className={"dre-row-" + r.kind}>
                    <th scope="row">
                      <div style={{ paddingLeft: r.depth * 18 }}>
                        {r.children.length > 0 && (
                          <button
                            type="button"
                            aria-label={`${expanded.has(r.id) ? "Recolher" : "Expandir"} ${r.label}`}
                            onClick={() => toggle(r.id)}
                          >
                            {expanded.has(r.id) ? "−" : "+"}
                          </button>
                        )}
                        <span>{r.label}</span>
                      </div>
                      {r.components && (
                        <small title={r.components.join(" + ")}>
                          {r.components.join(" + ")}
                        </small>
                      )}
                    </th>
                    {colNodes.map((c) => {
                      const value = report.values[r.id]?.[c.id];
                      return (
                        <td
                          key={c.id}
                          className={
                            c.kind === "percent"
                              ? "dre-percent"
                              : c.kind === "total"
                                ? "dre-col-total"
                                : ""
                          }
                          title={
                            value === null
                              ? "O totalizador escolhido como base tem valor zero neste recorte."
                              : undefined
                          }
                        >
                          {value == null
                            ? "—"
                            : c.kind === "percent"
                              ? value.replace(".", ",") + "%"
                              : brl(value)}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      {fieldsOpen && (
        <aside
          className="dre-fields panel"
          aria-label="Lista de campos da DRE"
          style={
            fieldPosition ? { ...fieldPosition, right: "auto" } : undefined
          }
        >
          <header
            title="Arraste para mover a lista de campos"
            onPointerDown={(e) => {
              if ((e.target as HTMLElement).closest("button")) return;
              const rect =
                e.currentTarget.parentElement!.getBoundingClientRect();
              moving.current = {
                x: e.clientX - rect.left,
                y: e.clientY - rect.top,
              };
              e.currentTarget.setPointerCapture(e.pointerId);
            }}
            onPointerMove={(e) => {
              if (!moving.current) return;
              const width =
                e.currentTarget.parentElement!.getBoundingClientRect().width;
              setFieldPosition({
                left: Math.max(
                  8,
                  Math.min(
                    window.innerWidth - width - 8,
                    e.clientX - moving.current.x,
                  ),
                ),
                top: Math.max(
                  8,
                  Math.min(
                    window.innerHeight - 120,
                    e.clientY - moving.current.y,
                  ),
                ),
              });
            }}
            onPointerUp={() => {
              moving.current = null;
            }}
          >
            <strong>Lista de campos</strong>
            <button
              type="button"
              aria-label="Fechar lista de campos"
              onClick={() => setFieldsOpen(false)}
            >
              ×
            </button>
          </header>
          <input
            aria-label="Pesquisar campos da DRE"
            placeholder="Pesquisar campos…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <div className="dre-field-list">
            {(["category", "center", "year", "month"] as Dimension[]).map(
              (dim) => (
                <details key={dim} open={!!search}>
                  <summary>
                    {field({
                      id: "field-" + dim,
                      kind: "field",
                      dimension: dim,
                      label: labels[dim],
                    })}
                  </summary>
                  {options(dim)
                    .filter((o) =>
                      o.label
                        .toLocaleLowerCase()
                        .includes(search.toLocaleLowerCase()),
                    )
                    .map((o) =>
                      dim === "category" ? (
                        <details key={o.value}>
                          <summary>
                            {field(
                              {
                                id: o.value,
                                kind: "member",
                                dimension: dim,
                                value: o.value,
                                label: o.label,
                              },
                              true,
                            )}
                          </summary>
                          {(report?.catalogs.subcategories ?? [])
                            .filter((s) => s.category_id === o.value)
                            .map((s) =>
                              field(
                                {
                                  id: s.id,
                                  kind: "member",
                                  dimension: "subcategory",
                                  value: s.id,
                                  label: s.name,
                                },
                                true,
                              ),
                            )}
                        </details>
                      ) : (
                        field(
                          {
                            id: dim + o.value,
                            kind: "member",
                            dimension: dim,
                            value: o.value,
                            label: o.label,
                          },
                          true,
                        )
                      ),
                    )}
                </details>
              ),
            )}
          </div>
          <small>
            Classificações incluem subclasses expansíveis. Campos consecutivos
            formam uma hierarquia. Valores: soma da transação.
          </small>
        </aside>
      )}
      {editor && (
        <Modal
          title={
            editor.kind === "filter"
              ? "Filtrar " + labels[editor.dimension!]
              : editor.kind === "total"
                ? "Definir totalização"
                : "Definir percentual"
          }
          onClose={() => setEditor(null)}
        >
          <form
            className="dre-editor"
            onSubmit={(e) => {
              e.preventDefault();
              applyEditor();
            }}
          >
            {editor.kind !== "filter" && (
              <label>
                Nome
                <input
                  required
                  maxLength={100}
                  value={editName}
                  onChange={(e) => setEditName(e.target.value)}
                />
              </label>
            )}
            {editor.kind === "percent" ? (
              <>
                <div>
                  <label htmlFor="dre-value-column">Coluna de valores</label>
                  <SearchSelect
                    id="dre-value-column"
                    ariaLabel="Coluna de valores"
                    value={column}
                    onChange={setColumn}
                    options={[
                      { value: "", label: "Selecione" },
                      ...allColumns
                        .filter((c) => c.kind !== "percent")
                        .map((c) => ({ value: c.id, label: c.label })),
                    ]}
                  />
                </div>
                <div>
                  <label htmlFor="dre-percent-base">
                    Totalizador que representa 100%
                  </label>
                  <SearchSelect
                    id="dre-percent-base"
                    ariaLabel="Totalizador que representa 100%"
                    value={base}
                    onChange={setBase}
                    options={[
                      { value: "", label: "Selecione" },
                      ...allRows
                        .filter((r) => r.kind === "total")
                        .map((r) => ({ value: r.id, label: r.label })),
                    ]}
                  />
                </div>
                {!allRows.some((r) => r.kind === "total") && (
                  <p>
                    Crie primeiro uma totalização nas linhas para usá-la como
                    base.
                  </p>
                )}
                <p>
                  Valor de cada linha ÷ totalizador escolhido, na mesma coluna.
                  Base zero aparece como “—”.
                </p>
              </>
            ) : (
              <>
                <p>
                  {editor.kind === "total"
                    ? "Selecione os componentes que serão somados. Você pode incluir totalizações anteriores."
                    : "Selecione os valores desejados. Sem seleção, todos serão considerados."}
                </p>
                <input
                  aria-label="Pesquisar componentes"
                  placeholder="Pesquisar…"
                  value={editSearch}
                  onChange={(e) => setEditSearch(e.target.value)}
                />
                <div className="dre-checks">
                  {(editor.kind === "filter"
                    ? options(editor.dimension!).map((o) => ({
                        id: o.value,
                        label: o.label,
                      }))
                    : totalOptions
                  )
                    .filter((o) =>
                      o.label
                        .toLocaleLowerCase()
                        .includes(editSearch.toLocaleLowerCase()),
                    )
                    .map((o) => (
                      <label key={o.id}>
                        <input
                          type="checkbox"
                          checked={refs.includes(o.id)}
                          onChange={(e) =>
                            setRefs((v) =>
                              e.target.checked
                                ? [...v, o.id]
                                : v.filter((id) => id !== o.id),
                            )
                          }
                        />
                        {o.label}
                      </label>
                    ))}
                </div>
              </>
            )}
            <div className="actions">
              <button
                className="primary"
                disabled={
                  editor.kind === "percent"
                    ? !column || !base || !editName.trim()
                    : editor.kind === "total"
                      ? !refs.length || !editName.trim()
                      : false
                }
              >
                Aplicar
              </button>
              <button type="button" onClick={() => setEditor(null)}>
                Cancelar
              </button>
            </div>
          </form>
        </Modal>
      )}
    </section>
  );
}
