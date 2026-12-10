import { ClearFiltersButton } from "./clear-filters";
import {
  useWorkspaceActive,
  useWorkspaceSignal,
  useWorkspaceRefresh,
  WorkspaceTabStrip,
} from "./workspace-tabs";
import { stableWorkspaceValue } from "./workspace-state";
import { lockBody } from "./body-lock";
import { DrePeriodTree } from "./dre-period-tree";
import { PeriodSelector } from "./period-selector";
import { useEffect, useRef, useState } from "react";
import { ActionButton } from "./action-button";
import { api } from "./api";
import { Modal } from "./modal";
import { FilterSelect, filterIncludes } from "./filter-select";
import { SearchSelect } from "./search-select";
import { brl } from "./currency";
import { DreComponentTree } from "./dre-component-tree";
import { normalizeSelection } from "./dre-selection";
import {
  GripVertical,
  Plus,
  X,
  Settings2,
  Filter as FilterIcon,
  CalendarDays,
  Building2,
  Layers,
  Check,
  Maximize2,
  Minimize2,
} from "lucide-react";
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
  cost_center_group_id?: string | null;
};
type Tree = {
  id: string;
  label: string;
  kind: string;
  children: Tree[];
  nature?: "REVENUE" | "EXPENSE";
  is_rateio?: boolean;
  allocation_group?: "direct" | "rateio";
  components?: string[];
  base_ref?: string;
  column_ref?: string;
};
type CatalogRow = {
  id: string;
  name: string;
  category_id?: string;
  cost_center_group_id?: string;
};
type Report = {
  rows: Tree[];
  component_rows?: Tree[];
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
  index?: number;
};
const labels: Record<Dimension, string> = {
  year: "Ano",
  month: "Ano/Mês",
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
  const active = useWorkspaceActive();
  const path = `/organizations/${organizationId}/dre`;
  const [fieldTab, setFieldTab] = useState<"category" | "center" | "month">(
    "category",
  );
  const resultRef = useRef<HTMLElement>(null);
  const [fullView, setFullView] = useState(false);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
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
  useWorkspaceSignal(
    stableWorkspaceValue(layout) !==
      stableWorkspaceValue(model?.config ?? fresh()) ||
      name !== (model?.name ?? "Minha DRE"),
    saving,
  );
  useWorkspaceRefresh(() => setRefresh((v) => v + 1));
  useEffect(() => {
    if (!fullView || !active) return;
    const section = resultRef.current;
    if (!section) return;
    const unlock = lockBody();
    const previousFocus = document.activeElement as HTMLElement | null;
    const hidden: { element: HTMLElement; inert: boolean }[] = [];
    let current: HTMLElement | null = section;
    while (current?.parentElement) {
      for (const sibling of current.parentElement.children) {
        if (
          sibling !== current &&
          sibling instanceof HTMLElement &&
          !sibling.hasAttribute("data-workspace-pane") &&
          !sibling.matches(".assistant-launcher,.assistant-panel")
        ) {
          hidden.push({ element: sibling, inert: sibling.inert });
          sibling.inert = true;
        }
      }
      current = current.parentElement;
    }

    section.querySelector<HTMLElement>(".dre-view-toggle button")?.focus();
    function keydown(event: KeyboardEvent) {
      if (event.defaultPrevented || document.querySelector("dialog[open]"))
        return;
      if (event.key === "Escape") {
        event.preventDefault();
        setFullView(false);
      }
      if (event.key === "Tab") {
        const items = Array.from(
          section!.querySelectorAll<HTMLElement>(
            'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex="0"]',
          ),
        ).filter((el) => el.getClientRects().length > 0);
        const first = items[0],
          last = items[items.length - 1];
        if (
          event.shiftKey &&
          (document.activeElement === first ||
            !section!.contains(document.activeElement))
        ) {
          event.preventDefault();
          last?.focus();
        } else if (
          !event.shiftKey &&
          (document.activeElement === last ||
            !section!.contains(document.activeElement))
        ) {
          event.preventDefault();
          first?.focus();
        }
      }
    }
    document.addEventListener("keydown", keydown);
    return () => {
      document.removeEventListener("keydown", keydown);
      unlock();
      hidden.forEach(({ element, inert }) => {
        element.inert = inert;
      });
      previousFocus?.focus();
    };
  }, [fullView, active]);
  useEffect(() => {
    setFullView(false);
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
    const list = (report?.catalogs[table] ?? [])
      .filter(
        (r) =>
          dim !== "center" ||
          !layout.cost_center_group_id ||
          filterIncludes(layout.cost_center_group_id, r.cost_center_group_id),
      )
      .map((r) => ({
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
    if (
      !from &&
      item.kind === "member" &&
      layout[item.dimension === "category" ? "rows" : "columns"].some(
        (n) =>
          n.kind === item.kind &&
          n.dimension === item.dimension &&
          n.value === item.value,
      )
    )
      return;
    if (item.dimension === "category" && target === "columns") {
      setError(
        "As classificações ficam nas linhas. Arraste para a primeira coluna da tabela.",
      );
      return;
    }
    if (
      target === "rows" &&
      item.dimension &&
      !["category", "subcategory"].includes(item.dimension)
    ) {
      setError("Use centros de custos e períodos nas colunas ou nos filtros.");
      return;
    }
    if (from && from !== target && ["total", "percent"].includes(item.kind)) {
      setError(
        "Reordene a totalização no mesmo eixo ou crie outra no eixo desejado.",
      );
      return;
    }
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
      openEditor({ kind: "filter", axis: "rows", dimension: item.dimension });
      setRefs(values);
      return;
    }
    if (item.kind === "percent" && target !== "columns") {
      setError("Percentuais ficam nas colunas.");
      return;
    }
    if (
      !from &&
      layout[target].some(
        (n) =>
          n.kind === item.kind &&
          n.dimension === item.dimension &&
          n.value === item.value,
      )
    )
      return;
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
    setDropTarget(null);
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
          ? { refs: normalizeSelection(totalRoots, refs) }
          : { column_ref: column, base_ref: base }),
      };
      const list = layout[editor.axis];
      const next = [...list];
      if (editor.item)
        next.splice(
          next.findIndex((n) => n.id === item.id),
          1,
          item,
        );
      else next.splice(editor.index ?? next.length, 0, item);
      change({ ...layout, [editor.axis]: next });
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
      setModel({ ...saved, config: layout });
      setModels((old) => [...old.filter((m) => m.id !== saved.id), saved]);
      setNotice("Modelo salvo.");
      setRequestKey(uid());
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  }
  const rowNodes =
    report && layout.rows.length ? visible(report.rows, expanded) : [];
  const colNodes = report ? visible(report.columns, expanded) : [];
  const allRows = report ? flatten(report.component_rows ?? report.rows) : [];
  const allColumns = report ? flatten(report.columns) : [];
  const priorItems = editor
    ? layout[editor.axis].slice(
        0,
        editor.item
          ? layout[editor.axis].findIndex((n) => n.id === editor.item?.id)
          : editor.index,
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
  const allowedComponents = new Set(totalOptions.map((node) => node.id));
  function availableNodes(nodes: Tree[]): Tree[] {
    return nodes
      .filter((node) => allowedComponents.has(node.id))
      .map((node) => ({ ...node, children: availableNodes(node.children) }));
  }
  const totalRoots = availableNodes(
    (editor?.axis === "columns"
      ? report?.columns
      : (report?.component_rows ?? report?.rows)) ?? [],
  );
  function toggle(id: string) {
    setExpanded((old) => {
      const next = new Set(old);
      if (next.has(id)) next.delete(id);
      else {
        next.add(id);
        const node = flatten(report?.rows ?? []).find((n) => n.id === id);
        node?.children
          .filter((c) => c.allocation_group)
          .forEach((c) => next.add(c.id));
      }
      return next;
    });
  }
  function owner(axis: Axis, node: Tree) {
    return layout[axis].find(
      (item) =>
        node.id === item.id ||
        node.id.startsWith(item.id + ":") ||
        node.id.startsWith(item.id + "/"),
    );
  }
  function removeItem(axis: Axis, item: Item) {
    const referenced = (id: string) =>
      id === item.id ||
      id.startsWith(item.id + ":") ||
      id.startsWith(item.id + "/");
    const dependent = layout[axis].find((n) => n.refs?.some(referenced));
    if (dependent) {
      setError(
        `Retire ${item.label} dos componentes de ${dependent.label} antes de remover.`,
      );
      return;
    }
    change({ ...layout, [axis]: layout[axis].filter((n) => n.id !== item.id) });
  }
  function moveKey(e: React.KeyboardEvent, axis: Axis, item: Item) {
    if (
      !e.altKey ||
      !["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(e.key)
    )
      return;
    e.preventDefault();
    const index = layout[axis].findIndex((n) => n.id === item.id);
    const target = index + (["ArrowUp", "ArrowLeft"].includes(e.key) ? -1 : 1);
    if (target < 0 || target >= layout[axis].length) return;
    const next = [...layout[axis]];
    [next[index], next[target]] = [next[target], next[index]];
    change({ ...layout, [axis]: next });
  }
  function targetProps(target: Axis | "filters", index?: number) {
    if (fullView) return {};
    return {
      onDragOver: (e: React.DragEvent) => {
        e.preventDefault();
        e.stopPropagation();
        setDropTarget(target + (index ?? "end"));
      },
      onDragLeave: () => setDropTarget(null),
      onDrop: (e: React.DragEvent) => dropped(e, target, index),
    };
  }
  function field(item: Item) {
    const target = item.dimension === "category" ? "rows" : "columns";
    const used = layout[target].some(
      (n) =>
        n.dimension === item.dimension &&
        n.value === item.value &&
        n.kind === item.kind,
    );
    const Icon =
      item.dimension === "category"
        ? Layers
        : item.dimension === "center"
          ? Building2
          : CalendarDays;
    return (
      <button
        type="button"
        className={"dre-field-button" + (used ? " is-used" : "")}
        key={item.id}
        disabled={used}
        draggable={!used}
        aria-label={`Adicionar ${item.label}`}
        title={
          used
            ? "Campo já utilizado nesta DRE. Remova-o da tabela para utilizá-lo novamente."
            : `Arraste para ${target === "rows" ? "uma linha" : "uma coluna"} ou para os filtros. Clique para adicionar.`
        }
        onDragStart={(e) => {
          if (used) e.preventDefault();
          else dragged(e, item);
        }}
        onDragEnd={() => setDropTarget(null)}
        onClick={() => place(item, target)}
      >
        <Icon size={16} />
        <span>{item.label}</span>
        {used ? (
          <span className="dre-field-used">
            <Check size={13} /> Em uso
          </span>
        ) : (
          <GripVertical size={14} className="dre-grip" />
        )}
      </button>
    );
  }
  const fieldItems = options(fieldTab)
    .filter((o) =>
      o.label.toLocaleLowerCase().includes(search.toLocaleLowerCase()),
    )
    .map((o) => ({
      id: fieldTab + o.value,
      kind: "member" as const,
      dimension: fieldTab,
      value: o.value,
      label: o.label,
    }));
  function addAllFields() {
    const axis = fieldTab === "category" ? "rows" : "columns";
    const added = fieldItems
      .filter(
        (item) =>
          !layout[axis].some(
            (n) => n.dimension === item.dimension && n.value === item.value,
          ),
      )
      .map((item) => ({ ...item, id: uid() }));
    change({ ...layout, [axis]: [...layout[axis], ...added] });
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
                setModel(selected);
                setName(selected.name);
                change(selected.config);
                setExpanded(new Set());
              } else {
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
        <PeriodSelector
          historyOrganizationId={organizationId}
          historyRevision={refresh}
          start={layout.start}
          end={layout.end}
          onChange={(range) =>
            change({
              ...layout,
              start: range.start || null,
              end: range.end || null,
            })
          }
        />
        <button
          type="button"
          className="primary"
          onClick={() => {
            setModel(null);
            setName("Minha DRE");
            change(fresh());
          }}
        >
          Limpar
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
      <div className={"dre-workbench" + (fieldsOpen ? " has-fields" : "")}>
        <div className="dre-canvas">
          <div
            className={
              "panel dre-filter-band" +
              (dropTarget === "filtersend" ? " is-drop-target" : "")
            }
            aria-label="Filtros da DRE"
            {...targetProps("filters")}
          >
            <FilterIcon size={16} />
            <span className="dre-filter-label">Filtros</span>
            <div className="dre-group-filter">
              <FilterSelect
                ariaLabel="Agrupamento de Centros de Custos"
                value={layout.cost_center_group_id ?? ""}
                options={[
                  { value: "", label: "Todos os agrupamentos" },
                  ...(report?.catalogs.cost_center_groups ?? []).map((g) => ({
                    value: g.id,
                    label: g.name,
                  })),
                ]}
                onChange={(v) =>
                  change({
                    ...layout,
                    cost_center_group_id: v || null,
                    filters: layout.filters.filter(
                      (f) => f.dimension !== "center",
                    ),
                  })
                }
              />
            </div>
            {!layout.filters.length && (
              <span className="dre-filter-hint">
                Arraste um campo para filtrar a visão
              </span>
            )}
            <div className="dre-filter-items">
              {layout.filters.map((f) => (
                <div className="dre-filter-chip" key={f.dimension}>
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
                    title="Remover filtro"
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
                    <X size={13} />
                  </button>
                </div>
              ))}
            </div>
            <ClearFiltersButton
              onClick={() =>
                change({
                  ...layout,
                  filters: [],
                  start: null,
                  end: null,
                  cost_center_group_id: null,
                })
              }
            />
          </div>
          {error && (
            <p className="error" role="alert">
              {error} A prévia anterior foi preservada; ajuste os campos para
              atualizar.
            </p>
          )}
          {notice && <p role="status">{notice}</p>}
          {report?.pending.count ? (
            <p className="dre-warning">
              {report.pending.count} movimentos ainda sem identificação completa
              não compõem a DRE.
            </p>
          ) : null}
          {report?.warnings.map((w) => (
            <p className="dre-warning" key={w}>
              {w}
            </p>
          ))}
          <section
            ref={resultRef}
            className={"panel dre-result" + (fullView ? " is-full-view" : "")}
            role={fullView ? "dialog" : undefined}
            aria-modal={fullView ? true : undefined}
            aria-label={fullView ? "DRE em Tela Inteira" : "Matriz da DRE"}
            aria-busy={loading}
          >
            <header>
              <span className="dre-view-toggle">
                <ActionButton
                  label={
                    fullView
                      ? "Sair da Tela Inteira (Esc)"
                      : "Visualizar DRE em Tela Inteira"
                  }
                  icon={fullView ? Minimize2 : Maximize2}
                  tooltipAlign="start"
                  onClick={() => setFullView((v) => !v)}
                />
              </span>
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
                  setExpanded(
                    new Set([...allRows, ...allColumns].map((n) => n.id)),
                  )
                }
              >
                Expandir tudo
              </button>
              <button type="button" onClick={() => setExpanded(new Set())}>
                Recolher tudo
              </button>
              {fullView && <WorkspaceTabStrip compact />}
            </header>

            {report && (
              <div className="dre-scroll">
                <table className="dre-matrix">
                  <thead>
                    <tr>
                      <th
                        scope="col"
                        className="dre-row-heading"
                        {...targetProps("rows")}
                      >
                        <div>
                          <Layers size={16} />
                          <span>Classificação</span>
                        </div>
                        <small>Arraste para inserir ou reordenar</small>
                      </th>
                      {colNodes.map((c) => (
                        <th
                          data-numeric
                          key={c.id}
                          scope="col"
                          className={
                            "dre-col-" +
                            c.kind +
                            (dropTarget ===
                            "columns" +
                              layout.columns.findIndex(
                                (i) => i.id === owner("columns", c)?.id,
                              )
                              ? " is-drop-target"
                              : "")
                          }
                          {...targetProps(
                            "columns",
                            layout.columns.findIndex(
                              (i) => i.id === owner("columns", c)?.id,
                            ),
                          )}
                        >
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
                            <button
                              type="button"
                              className="dre-node-label"
                              draggable={!fullView && !!owner("columns", c)}
                              title={
                                c.components?.length
                                  ? "Composição: " + c.components.join(" + ")
                                  : fullView
                                    ? undefined
                                    : "Arraste para reordenar. Alt + setas também move."
                              }
                              onDragStart={(e) => {
                                const item = owner("columns", c);
                                if (item && !fullView)
                                  dragged(e, item, "columns");
                              }}
                              onKeyDown={(e) => {
                                const item = owner("columns", c);
                                if (item && !fullView)
                                  moveKey(e, "columns", item);
                              }}
                            >
                              {c.label}
                            </button>
                            {owner("columns", c) && (
                              <div className="dre-node-actions">
                                {["total", "percent"].includes(c.kind) && (
                                  <button
                                    type="button"
                                    title="Configurar"
                                    aria-label={`Editar ${c.label}`}
                                    onClick={() =>
                                      openEditor({
                                        kind: c.kind as "total" | "percent",
                                        axis: "columns",
                                        item: owner("columns", c),
                                      })
                                    }
                                  >
                                    <Settings2 size={13} />
                                  </button>
                                )}
                                <button
                                  type="button"
                                  title="Remover coluna"
                                  aria-label={`Remover coluna ${c.label}`}
                                  onClick={() =>
                                    removeItem("columns", owner("columns", c)!)
                                  }
                                >
                                  <X size={13} />
                                </button>
                              </div>
                            )}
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
                              + %
                            </button>
                          )}
                        </th>
                      ))}
                      <th
                        scope="col"
                        className={
                          "dre-add-column" +
                          (dropTarget === "columnsend" ? " is-drop-target" : "")
                        }
                        aria-label="Adicionar colunas"
                        {...targetProps("columns")}
                      >
                        <button
                          type="button"
                          onClick={() => {
                            setFieldsOpen(true);
                            setFieldTab("center");
                          }}
                        >
                          <Plus size={17} /> Arraste uma coluna
                        </button>
                        <button
                          type="button"
                          className="dre-total-add"
                          onClick={() =>
                            openEditor({ kind: "total", axis: "columns" })
                          }
                        >
                          + Totalização de colunas
                        </button>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {rowNodes.map((r) => (
                      <tr
                        key={r.id}
                        className={
                          "dre-row-" +
                          r.kind +
                          (r.is_rateio ? " dre-row-rateio" : "") +
                          (r.allocation_group ? " dre-allocation-group" : "") +
                          (r.kind !== "total" && r.nature
                            ? " dre-nature-" + r.nature.toLowerCase()
                            : "") +
                          (dropTarget ===
                          "rows" +
                            layout.rows.findIndex(
                              (i) => i.id === owner("rows", r)?.id,
                            )
                            ? " is-drop-target"
                            : "")
                        }
                        {...targetProps(
                          "rows",
                          layout.rows.findIndex(
                            (i) => i.id === owner("rows", r)?.id,
                          ),
                        )}
                      >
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
                            <button
                              type="button"
                              className="dre-node-label"
                              draggable={
                                !fullView && r.depth === 0 && !!owner("rows", r)
                              }
                              title={
                                r.components?.length
                                  ? "Composição: " + r.components.join(" + ")
                                  : r.depth === 0 && !fullView
                                    ? "Arraste para reordenar. Alt + setas também move."
                                    : undefined
                              }
                              onDragStart={(e) => {
                                const item = owner("rows", r);
                                if (item && r.depth === 0 && !fullView)
                                  dragged(e, item, "rows");
                              }}
                              onKeyDown={(e) => {
                                const item = owner("rows", r);
                                if (item && r.depth === 0 && !fullView)
                                  moveKey(e, "rows", item);
                              }}
                            >
                              {r.label}
                            </button>
                            {r.depth === 0 && owner("rows", r) && (
                              <div className="dre-node-actions">
                                {r.kind === "total" && (
                                  <button
                                    type="button"
                                    title="Configurar totalização"
                                    aria-label={`Editar ${r.label}`}
                                    onClick={() =>
                                      openEditor({
                                        kind: "total",
                                        axis: "rows",
                                        item: owner("rows", r),
                                      })
                                    }
                                  >
                                    <Settings2 size={13} />
                                  </button>
                                )}
                                <button
                                  type="button"
                                  title="Inserir totalização abaixo"
                                  aria-label={`Inserir totalização após ${r.label}`}
                                  onClick={() =>
                                    openEditor({
                                      kind: "total",
                                      axis: "rows",
                                      index:
                                        layout.rows.findIndex(
                                          (i) => i.id === owner("rows", r)?.id,
                                        ) + 1,
                                    })
                                  }
                                >
                                  <Plus size={13} />
                                </button>
                                <button
                                  type="button"
                                  title="Remover linha"
                                  aria-label={`Remover linha ${r.label}`}
                                  onClick={() =>
                                    removeItem("rows", owner("rows", r)!)
                                  }
                                >
                                  <X size={13} />
                                </button>
                              </div>
                            )}
                          </div>
                        </th>
                        {colNodes.map((c) => {
                          const value = report.values[r.id]?.[c.id];
                          return (
                            <td
                              data-numeric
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
                        <td className="dre-empty-column" aria-hidden="true" />
                      </tr>
                    ))}
                    <tr
                      className={
                        "dre-add-row" +
                        (dropTarget === "rowsend" ? " is-drop-target" : "")
                      }
                      aria-label="Adicionar linhas"
                      {...targetProps("rows")}
                    >
                      <th scope="row">
                        <button
                          type="button"
                          onClick={() => {
                            setFieldsOpen(true);
                            setFieldTab("category");
                          }}
                        >
                          <Plus size={17} /> Arraste uma classificação
                        </button>
                      </th>
                      <td colSpan={colNodes.length + 1}>
                        <button
                          type="button"
                          className="dre-total-add"
                          onClick={() =>
                            openEditor({ kind: "total", axis: "rows" })
                          }
                        >
                          + Totalização de linhas
                        </button>
                        <span>
                          As subclassificações acompanham a classificação.
                        </span>
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
        {fieldsOpen && (
          <aside
            className="dre-fields panel"
            aria-label="Lista de campos da DRE"
          >
            <header>
              <div>
                <strong>Montar minha DRE</strong>
                <small>Arraste os botões para a tabela</small>
              </div>
              <button
                type="button"
                aria-label="Fechar lista de campos"
                title="Fechar lista de campos"
                onClick={() => setFieldsOpen(false)}
              >
                <X size={17} />
              </button>
            </header>
            <div
              className="dre-field-tabs"
              role="tablist"
              aria-label="Campos disponíveis"
            >
              {(["category", "center", "month"] as const).map((dim) => (
                <button
                  type="button"
                  role="tab"
                  aria-selected={fieldTab === dim}
                  key={dim}
                  onClick={() => {
                    setFieldTab(dim);
                    setSearch("");
                  }}
                >
                  {dim === "category"
                    ? "Contas"
                    : dim === "center"
                      ? "Centros"
                      : "Períodos"}
                </button>
              ))}
            </div>
            <input
              aria-label="Pesquisar campos da DRE"
              placeholder={
                fieldTab === "category"
                  ? "Buscar classificação…"
                  : fieldTab === "center"
                    ? "Buscar centro de custos…"
                    : "Buscar período…"
              }
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <div className="dre-fields-caption">
              <strong>{labels[fieldTab]}</strong>
              <button type="button" onClick={addAllFields}>
                Adicionar todos
              </button>
            </div>
            <div className="dre-field-list">
              {fieldItems.map((item) => field(item))}
              {!fieldItems.length && <p>Nenhum campo encontrado.</p>}
            </div>
            <small>
              {fieldTab === "category"
                ? "Clique para adicionar uma linha. As subclasses só aparecem na tabela, quando você expandir."
                : "Clique para adicionar uma coluna. Para filtrar, arraste até a faixa de filtros."}
            </small>
          </aside>
        )}
      </div>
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
                {editor.kind === "total" ? (
                  <DreComponentTree
                    nodes={totalRoots}
                    refs={refs}
                    onChange={setRefs}
                    search={editSearch}
                    rows={editor.axis === "rows"}
                  />
                ) : editor.dimension === "month" ? (
                  <DrePeriodTree
                    options={options("month")}
                    selected={refs}
                    onChange={setRefs}
                    search={editSearch}
                  />
                ) : (
                  <div className="dre-checks">
                    {options(editor.dimension!)
                      .filter((o) =>
                        o.label
                          .toLocaleLowerCase()
                          .includes(editSearch.toLocaleLowerCase()),
                      )
                      .map((o) => (
                        <label key={o.value}>
                          <input
                            type="checkbox"
                            checked={refs.includes(o.value)}
                            onChange={(event) =>
                              setRefs((old) =>
                                event.target.checked
                                  ? [...old, o.value]
                                  : old.filter((id) => id !== o.value),
                              )
                            }
                          />
                          {o.label}
                        </label>
                      ))}
                  </div>
                )}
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
