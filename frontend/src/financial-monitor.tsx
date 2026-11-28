import { Fragment, useEffect, useState } from "react";
import { Plus, Minus, Search } from "lucide-react";
import { api } from "./api";
import { SearchSelect } from "./search-select";
import { ActionButton } from "./action-button";
import { Modal } from "./modal";
import { SortHeader, useTableSort } from "./table-sort";
import { brl } from "./currency";
import { brazilDate } from "./statement-import";
import "./financial-monitor.css";

type Filters = {
  start?: string;
  end?: string;
  account_id?: string;
  category_id?: string;
  subcategory_id?: string;
  cost_center_id?: string;
  direction?: string;
  unassigned_center?: string;
  search?: string;
};
type Catalog = { id: string; name: string; category_id?: string };
type Group = {
  direction: string;
  category_id: string;
  subcategory_id: string;
  cost_center_id: string | null;
  months: Record<string, string>;
  count: number;
};
type Report = {
  start: string;
  end: string;
  last_imported: string | null;
  months: { date: string; partial: boolean }[];
  rows: Group[];
  catalogs: Record<string, Catalog[]>;
  count: number;
  totals: { credit: string; debit: string; net: string };
  pending: { count: number; amount: string };
};
type Node = {
  key: string;
  label: string;
  groups: Group[];
  children: Node[];
  scope: Filters;
};
type Detail = {
  rows: {
    id: string;
    posted_on: string;
    raw_description: string;
    signed_amount: string;
    account_name: string;
    file_name: string;
    source_row: number;
    notes: string | null;
  }[];
  total: number;
  amount: string;
  page: number;
};
const cents = (value: string) => BigInt(value.replace(".", ""));
const decimal = (n: bigint) =>
  `${n < 0n ? "-" : ""}${(n < 0n ? -n : n) / 100n}.${String((n < 0n ? -n : n) % 100n).padStart(2, "0")}`;
const sum = (rows: Group[], month?: string) =>
  rows.reduce(
    (total, g) =>
      total +
      Object.entries(g.months).reduce(
        (n, [m, v]) => n + (!month || m === month ? cents(v) : 0n),
        0n,
      ),
    0n,
  );
const money = (n: bigint) => brl(decimal(n));
const monthLabel = (value: string) =>
  new Date(value + "T12:00:00").toLocaleDateString("pt-BR", {
    month: "short",
    year: "numeric",
  });
const compactMonth = (value: string) =>
  new Date(value + "T12:00:00")
    .toLocaleDateString("pt-BR", { month: "short" })
    .replace(".", "") +
  "/" +
  value.slice(2, 4);
const partialPeriod = (report: Report, month: string) => {
  const last = new Date(
    Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0),
  )
    .toISOString()
    .slice(0, 10);
  const start = report.start > month ? report.start : month;
  const end = [last, report.end, report.last_imported ?? report.end].sort()[0];
  return (
    compactMonth(month) +
    ": dados de " +
    brazilDate(start) +
    " a " +
    brazilDate(end)
  );
};
const normalized = (text: string) =>
  text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
const queryString = (filters: Filters) =>
  new URLSearchParams(
    Object.entries(filters).filter(([, v]) => Boolean(v)) as [string, string][],
  ).toString();

export function FinancialMonitor({
  organizationId,
}: {
  organizationId: string;
}) {
  const base = "/organizations/" + organizationId + "/financial-monitor";
  const [filters, setFilters] = useState<Filters>({});
  const [data, setData] = useState<Report | null>(null),
    [loading, setLoading] = useState(true),
    [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0),
    [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState(new Set<string>()),
    [limit, setLimit] = useState(500);
  const [selection, setSelection] = useState<{
      title: string;
      scope: Filters;
    } | null>(null),
    [page, setPage] = useState(1);
  const [detail, setDetail] = useState<Detail | null>(null),
    [detailBusy, setDetailBusy] = useState(false),
    [detailError, setDetailError] = useState("");
  const sorting = useTableSort("label");
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError("");
    setSelection(null);
    setLimit(500);
    api<Report>(base + "?" + queryString(filters), {
      signal: controller.signal,
    })
      .then(setData)
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [base, filters, refresh]);
  useEffect(() => {
    if (!selection) return;
    const controller = new AbortController();
    setDetailBusy(true);
    setDetailError("");
    setDetail(null);
    api<Detail>(
      base + "/details?" + queryString(selection.scope) + "&page=" + page,
      { signal: controller.signal },
    )
      .then(setDetail)
      .catch((e) => {
        if (!controller.signal.aborted) setDetailError(e.message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setDetailBusy(false);
      });
    return () => controller.abort();
  }, [base, selection, page]);
  function change(key: keyof Filters, value: string) {
    setFilters((old) => ({
      ...old,
      [key]: value || undefined,
      ...(key === "category_id" ? { subcategory_id: undefined } : {}),
    }));
    setExpanded(new Set());
  }
  function open(node: Node, month?: string) {
    if (!data) return;
    const last = month
      ? new Date(
          Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0),
        )
          .toISOString()
          .slice(0, 10)
      : data.end;
    setSelection({
      title:
        node.label +
        (month ? " · " + monthLabel(month) : " · Total do período"),
      scope: {
        ...filters,
        ...node.scope,
        search: query || undefined,
        start: month && month > data.start ? month : data.start,
        end: last < data.end ? last : data.end,
      },
    });
    setPage(1);
  }
  const names = (table: string, id: string | null) =>
    data?.catalogs[table].find((c) => c.id === id)?.name ??
    (table === "cost_centers" ? "Sem centro de custos" : "Sem identificação");
  const visible = (data?.rows ?? []).filter(
    (g) =>
      !query ||
      normalized(
        [
          names("categories", g.category_id),
          names("subcategories", g.subcategory_id),
          names("cost_centers", g.cost_center_id),
        ].join(" "),
      ).includes(normalized(query)),
  );
  const fields = ["category_id", "subcategory_id", "cost_center_id"] as const;
  const tables = ["categories", "subcategories", "cost_centers"];
  function build(
    rows: Group[],
    depth: number,
    parent = "",
    scope: Filters = {},
  ): Node[] {
    if (depth === 3) return [];
    const field = fields[depth];
    const keys = [
      ...new Set(
        rows.map(
          (g) => (depth === 0 ? g.direction + ":" : "") + (g[field] ?? ""),
        ),
      ),
    ];
    return keys.map((value) => {
      const groups = rows.filter(
        (g) =>
          (depth === 0 ? g.direction + ":" : "") + (g[field] ?? "") === value,
      );
      const id = groups[0][field],
        key = parent + "/" + value;
      const childScope = {
        ...scope,
        [field]: id ?? undefined,
        ...(depth === 0 ? { direction: groups[0].direction } : {}),
        ...(depth === 2 && !id ? { unassigned_center: "true" } : {}),
      };
      return {
        key,
        label: names(tables[depth], id),
        groups,
        scope: childScope,
        children: build(groups, depth + 1, key, childScope),
      };
    });
  }
  const roots = build(visible, 0);
  function order(nodes: Node[]) {
    nodes.sort((a, b) => {
      const field = sorting.order.field;
      const value =
        field === "label"
          ? a.label.localeCompare(b.label, "pt-BR")
          : sum(a.groups, field === "total" ? undefined : field) -
            sum(b.groups, field === "total" ? undefined : field);
      const cmp =
        typeof value === "bigint"
          ? value < 0n
            ? -1
            : value > 0n
              ? 1
              : 0
          : value;
      return sorting.order.direction === "asc" ? cmp : -cmp;
    });
    nodes.forEach((n) => order(n.children));
  }
  order(roots);
  const allKeys: string[] = [];
  function collect(nodes: Node[]) {
    nodes.forEach((n) => {
      if (n.children.length) allKeys.push(n.key);
      collect(n.children);
    });
  }
  collect(roots);
  let shown = 0;
  function render(node: Node, depth: number): React.ReactNode {
    if (shown++ >= limit) return null;
    return (
      <Fragment key={node.key}>
        <tr className={depth === 0 ? "monitor-classification" : ""}>
          <th scope="row">
            <div className="monitor-tree" style={{ paddingLeft: depth * 18 }}>
              {node.children.length ? (
                <button
                  className="monitor-toggle"
                  aria-label={
                    (expanded.has(node.key) ? "Recolher " : "Expandir ") +
                    node.label
                  }
                  aria-expanded={expanded.has(node.key)}
                  onClick={() =>
                    setExpanded((old) => {
                      const next = new Set(old);
                      next.has(node.key)
                        ? next.delete(node.key)
                        : next.add(node.key);
                      return next;
                    })
                  }
                >
                  {expanded.has(node.key) ? (
                    <Minus size={14} />
                  ) : (
                    <Plus size={14} />
                  )}
                </button>
              ) : (
                <span className="monitor-spacer" />
              )}
              <span>{node.label}</span>
            </div>
          </th>
          {data!.months.map((m) => (
            <td key={m.date}>
              <button
                className="monitor-cell"
                disabled={!node.groups.some((g) => m.date in g.months)}
                onClick={() => open(node, m.date)}
                aria-label={
                  "Ver lançamentos de " +
                  node.label +
                  " em " +
                  monthLabel(m.date)
                }
              >
                {node.groups.some((g) => m.date in g.months)
                  ? money(sum(node.groups, m.date))
                  : "—"}
              </button>
            </td>
          ))}
          <td className="monitor-total">
            <button
              className="monitor-cell"
              onClick={() => open(node)}
              aria-label={"Ver total de " + node.label}
            >
              {money(sum(node.groups))}
            </button>
          </td>
        </tr>
        {expanded.has(node.key) &&
          node.children.map((child) => render(child, depth + 1))}
      </Fragment>
    );
  }
  return (
    <section className="financial-monitor">
      <div className="page-heading">
        <div>
          <h1>Acompanhamento Financeiro</h1>
          <p className="page-subtitle">
            Receitas e despesas realizadas em R$, por classificação,
            subclassificação e centro de custos.
          </p>
        </div>
      </div>
      <div className="panel monitor-filters">
        {(
          [
            ["account_id", "Conta Bancária", "bank_accounts"],
            ["cost_center_id", "Centro de Custos", "cost_centers"],
            ["category_id", "Classificação", "categories"],
            ["subcategory_id", "Subclassificação", "subcategories"],
          ] as const
        ).map(([key, label, table]) => (
          <div className="field" key={key}>
            <label htmlFor={"monitor-" + key}>{label}</label>
            <SearchSelect
              id={"monitor-" + key}
              value={filters[key] ?? ""}
              ariaLabel={label}
              onChange={(v) => change(key, v)}
              options={[
                { value: "", label: "Todos" },
                ...(data?.catalogs[table] ?? [])
                  .filter(
                    (c) =>
                      key !== "subcategory_id" ||
                      !filters.category_id ||
                      c.category_id === filters.category_id,
                  )
                  .map((c) => ({ value: c.id, label: c.name })),
              ]}
            />
          </div>
        ))}
        <label>
          De
          <input
            aria-label="Acompanhamento de"
            type="date"
            value={filters.start ?? data?.start ?? ""}
            max={filters.end ?? data?.end}
            onChange={(e) => change("start", e.target.value)}
          />
        </label>
        <label>
          Até
          <input
            aria-label="Acompanhamento até"
            type="date"
            value={filters.end ?? data?.end ?? ""}
            max={new Date().toLocaleDateString("sv-SE")}
            min={filters.start ?? data?.start}
            onChange={(e) => change("end", e.target.value)}
          />
        </label>
        <button disabled={loading} onClick={() => setRefresh((v) => v + 1)}>
          Atualizar
        </button>
      </div>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {loading && <p role="status">Carregando movimentos realizados…</p>}
      {data && !loading && !error && (
        <>
          <p className="monitor-coverage">
            {data.last_imported
              ? "Último movimento importado: " + brazilDate(data.last_imported)
              : "Nenhum movimento importado."}{" "}
            · Processos Automáticos e transferências próprias não compõem os
            totais.
          </p>
          {data.pending.count > 0 && (
            <p className="monitor-pending" role="status">
              <strong>
                {data.pending.count} movimentos aguardam identificação.
              </strong>{" "}
              {brl(data.pending.amount)} em valores absolutos no período e
              conta, antes dos demais filtros. Não compõem a tabela.
            </p>
          )}
          <div className="panel listing monitor-panel">
            <div className="monitor-table-toolbar">
              <div>
                <h2>Realizado por Mês</h2>
                <small>
                  {visible.reduce((n, g) => n + g.count, 0)} movimentos na
                  seleção
                </small>
              </div>
              <label className="monitor-search">
                <Search size={18} aria-hidden="true" />
                <input
                  aria-label="Pesquisar grupo de contas"
                  placeholder="Pesquisar grupo de contas…"
                  maxLength={200}
                  value={query}
                  onChange={(e) => {
                    setQuery(e.target.value);
                    setLimit(500);
                  }}
                />
              </label>
              <SearchSelect
                ariaLabel="Tipo de movimento realizado"
                value={filters.direction ?? ""}
                onChange={(v) => change("direction", v)}
                options={[
                  { value: "", label: "Receitas e despesas" },
                  { value: "CREDIT", label: "Receitas" },
                  { value: "DEBIT", label: "Despesas" },
                ]}
              />
              <div className="actions">
                <ActionButton
                  label="Expandir tudo"
                  icon={Plus}
                  onClick={() => setExpanded(new Set(allKeys))}
                />
                <ActionButton
                  label="Recolher tudo"
                  icon={Minus}
                  onClick={() => setExpanded(new Set())}
                />
              </div>
            </div>
            {data.months.some((m) => m.partial) && (
              <p className="monitor-partial-note">
                * Período parcial —{" "}
                {data.months
                  .filter((m) => m.partial)
                  .map((m) => partialPeriod(data, m.date))
                  .join("; ")}
                .
              </p>
            )}
            {!visible.length ? (
              <p className="empty">
                Nenhum movimento identificado nesta seleção.
              </p>
            ) : (
              <div className="monitor-scroll">
                <table className="monitor-pivot">
                  <thead>
                    <tr>
                      <SortHeader
                        field="label"
                        label="Grupo de Contas"
                        order={sorting.order}
                        onChange={sorting.change}
                      />
                      {data.months.map((m) => (
                        <SortHeader
                          key={m.date}
                          description={
                            m.partial ? partialPeriod(data, m.date) : undefined
                          }
                          field={m.date}
                          label={compactMonth(m.date) + (m.partial ? "*" : "")}
                          order={sorting.order}
                          onChange={sorting.change}
                        />
                      ))}
                      <SortHeader
                        field="total"
                        label="Total"
                        order={sorting.order}
                        onChange={sorting.change}
                      />
                    </tr>
                  </thead>
                  <tbody>{roots.map((n) => render(n, 0))}</tbody>
                  <tfoot>
                    <tr>
                      <th scope="row">Resultado do recorte</th>
                      {data.months.map((m) => (
                        <td key={m.date}>{money(sum(visible, m.date))}</td>
                      ))}
                      <td>{money(sum(visible))}</td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            )}
            {shown >= limit && (
              <div className="actions monitor-more">
                <span>
                  Exibindo até {limit} linhas. Os totais incluem toda a seleção.
                </span>
                <button onClick={() => setLimit((v) => v + 500)}>
                  Mostrar mais
                </button>
              </div>
            )}
          </div>
        </>
      )}
      {selection && (
        <Modal title={selection.title} onClose={() => setSelection(null)}>
          <p>
            Movimentos realizados de {brazilDate(selection.scope.start!)} a{" "}
            {brazilDate(selection.scope.end!)}.
          </p>
          {detailBusy && <p role="status">Carregando lançamentos…</p>}
          {detailError && (
            <p className="error" role="alert">
              {detailError}
            </p>
          )}
          {detail && !detailBusy && (
            <>
              <p>
                <strong>
                  {detail.total} movimentos · {brl(detail.amount)}
                </strong>
              </p>
              <div className="table-scroll">
                <table>
                  <thead>
                    <tr>
                      <th>Data</th>
                      <th>Histórico do Banco</th>
                      <th>Conta Bancária</th>
                      <th>Valor</th>
                    </tr>
                  </thead>
                  <tbody>
                    {detail.rows.map((r) => (
                      <tr key={r.id}>
                        <td>{brazilDate(r.posted_on)}</td>
                        <td>
                          {r.raw_description}
                          <small>
                            {r.file_name} · Linha {r.source_row}
                          </small>
                          {r.notes && <small>{r.notes}</small>}
                        </td>
                        <td>{r.account_name}</td>
                        <td
                          className={
                            r.signed_amount.startsWith("-")
                              ? "amount-debit"
                              : "amount-credit"
                          }
                        >
                          {brl(r.signed_amount)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="actions">
                <button
                  disabled={page === 1}
                  onClick={() => setPage((v) => v - 1)}
                >
                  Anterior
                </button>
                <span>
                  Página {page} de {Math.max(1, Math.ceil(detail.total / 100))}
                </span>
                <button
                  disabled={page * 100 >= detail.total}
                  onClick={() => setPage((v) => v + 1)}
                >
                  Próxima
                </button>
              </div>
            </>
          )}
        </Modal>
      )}
    </section>
  );
}
