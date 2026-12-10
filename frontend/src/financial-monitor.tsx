import { ClearFiltersButton } from "./clear-filters";
import { WorkspaceTabStrip, useWorkspaceRefresh } from "./workspace-tabs";
import { FilterSelect, filterIncludes } from "./filter-select";
import { PeriodSelector } from "./period-selector";
import { Fragment, useEffect, useRef, useState } from "react";
import {
  Plus,
  Minus,
  Search,
  CircleHelp,
  Maximize2,
  Minimize2,
} from "lucide-react";
import { useReportFullView } from "./report-full-view";
import { api } from "./api";
import { SearchSelect } from "./search-select";
import { ActionButton } from "./action-button";
import { Modal } from "./modal";
import { SortHeader, useTableSort } from "./table-sort";
import { brl } from "./currency";
import { brazilDate } from "./statement-import";
import "./financial-monitor.css";
import {
  calendarChoices,
  defaultAvailableRange,
  pairPeriods,
  availabilityError,
  afterPreviousYear,
  type Availability,
} from "./available-comparison";
import {
  comparisonError,
  alignComparisonEnd,
  comparisonPreset,
  percentageChange,
  type ComparisonRange,
  type ComparisonPreset,
} from "./monitor-comparison";

type Filters = {
  start?: string;
  end?: string;
  account_id?: string;
  category_id?: string;
  subcategory_id?: string;
  cost_center_id?: string;
  cost_center_group_id?: string;
  direction?: string;
  unassigned_center?: string;
  search?: string;
};
type Catalog = {
  id: string;
  name: string;
  category_id?: string;
  cost_center_group_id?: string;
};
type Group = {
  direction: string;
  category_id: string;
  subcategory_id: string;
  cost_center_id: string | null;
  months: Record<string, string>;
  count: number;
  previous?: string;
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
  const reportRef = useRef<HTMLDivElement>(null);
  const [fullView, setFullView] = useState(false);
  useReportFullView(
    reportRef,
    fullView,
    setFullView,
    "monitor-expanded",
    ".monitor-view-toggle button",
  );
  useEffect(() => {
    if (error) setFullView(false);
  }, [error]);
  const [refresh, setRefresh] = useState(0),
    [query, setQuery] = useState("");
  useWorkspaceRefresh(() => setRefresh((v) => v + 1));
  const [availability, setAvailability] = useState<Availability>({
    months: [],
    first: null,
    last: null,
  });
  const [availabilityBusy, setAvailabilityBusy] = useState(true);
  useEffect(() => {
    const controller = new AbortController();
    setAvailabilityBusy(true);
    api<Availability>(
      base + "/periods?" + queryString({ account_id: filters.account_id }),
      { signal: controller.signal },
    )
      .then((available) => {
        setAvailability(available);
        if (comparisonDraft) {
          const range =
            defaultAvailableRange(available, preset) ??
            defaultAvailableRange(available, "month");
          if (range) {
            setComparisonDraft(range);
            setComparisonMessage(
              "Confira os períodos disponíveis para esta conta e clique em Comparar.",
            );
          }
        }
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setAvailabilityBusy(false);
      });
    return () => controller.abort();
  }, [base, filters.account_id]);
  const [comparison, setComparison] = useState<ComparisonRange | null>(null);
  const [comparisonDraft, setComparisonDraft] =
    useState<ComparisonRange | null>(null);
  const comparisonPending = Boolean(
    comparisonDraft &&
      (!comparison ||
        (["start", "end", "previous_start", "previous_end"] as const).some(
          (key) => comparisonDraft[key] !== comparison[key],
        )),
  );
  useEffect(() => {
    if (comparisonPending) setFullView(false);
  }, [comparisonPending]);
  const [preset, setPreset] = useState<ComparisonPreset>("year");
  const [comparisonMessage, setComparisonMessage] = useState("");
  const [previousReport, setPreviousReport] = useState<Report | null>(null);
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
  function clearFilters() {
    setFilters(
      comparison ? { start: comparison.start, end: comparison.end } : {},
    );
    setComparisonDraft(comparison);
    setComparisonMessage("");
    setQuery("");
    setPage(1);
    setSelection(null);
  }

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError("");
    setSelection(null);
    setLimit(500);
    const params = new URLSearchParams(queryString(filters));
    if (comparison)
      Object.entries(comparison).forEach(([key, value]) =>
        params.set(key, value),
      );
    api<Report | { current: Report; previous: Report }>(
      base + (comparison ? "/comparison" : "") + "?" + params,
      { signal: controller.signal },
    )
      .then((result) => {
        if ("current" in result) {
          const groups = new Map<string, Group>();
          const key = (g: Group) =>
            [
              g.direction,
              g.category_id,
              g.subcategory_id,
              g.cost_center_id ?? "",
            ].join(":");
          result.current.rows.forEach((g) => groups.set(key(g), { ...g }));
          result.previous.rows.forEach((g) => {
            const existing = groups.get(key(g));
            groups.set(key(g), {
              ...(existing ?? { ...g, months: {}, count: 0 }),
              previous: decimal(sum([g])),
              count: (existing?.count ?? 0) + g.count,
            });
          });
          setData({ ...result.current, rows: [...groups.values()] });
          setPreviousReport(result.previous);
        } else {
          setData(result);
          setPreviousReport(null);
        }
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [base, filters, refresh, comparison]);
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
    if (key === "cost_center_group_id") {
      setFilters((old) => ({
        ...old,
        cost_center_group_id: value || undefined,
        cost_center_id: undefined,
      }));
      return;
    }
    setFilters((old) => ({
      ...old,
      [key]: value || undefined,
      ...(key === "category_id" ? { subcategory_id: undefined } : {}),
    }));
    setExpanded(new Set());
  }
  function applyComparison() {
    if (!comparisonDraft) return;
    const historyError = availabilityError(comparisonDraft, availability);
    if (historyError) {
      setComparisonMessage(historyError);
      return;
    }
    const message = comparisonError(comparisonDraft, "9999-12-31");
    setComparisonMessage(message);
    if (message) return;
    if (
      data?.last_imported &&
      comparisonDraft.end > data.last_imported &&
      comparisonDraft.start <= data.last_imported
    ) {
      setComparisonDraft(
        alignComparisonEnd(comparisonDraft, data.last_imported),
      );
      setComparisonMessage(
        "O último movimento importado é de " +
          brazilDate(data.last_imported) +
          ". Ajustamos os dois períodos à mesma cobertura. Confira as datas e clique em Comparar novamente.",
      );
      return;
    }
    const historicalError = comparisonError(
      comparisonDraft,
      new Date().toLocaleDateString("sv-SE"),
    );
    if (historicalError) {
      setComparisonMessage(historicalError);
      return;
    }
    setComparison({ ...comparisonDraft });
    setFilters((old) => ({
      ...old,
      start: comparisonDraft.start,
      end: comparisonDraft.end,
    }));
    setRefresh((v) => v + 1);
  }
  function choosePreset(value: ComparisonPreset) {
    setPreset(value);
    setComparisonMessage("");
    if (value === "custom") return;
    const range = defaultAvailableRange(availability, value);
    if (range) setComparisonDraft(range);
    else
      setComparisonMessage(
        "Não há dois períodos disponíveis neste formato. Escolha outro tipo de comparação.",
      );
  }
  const fixedPeriod =
    preset === "month" || preset === "quarter" || preset === "semester";
  const choices = calendarChoices(availability, preset);
  const previousChoices = choices.filter((p) =>
    choices.some((c) => c.start > p.end),
  );
  const selectedPrevious = choices.find(
    (p) => p.start === comparisonDraft?.previous_start,
  );
  const currentChoices = selectedPrevious
    ? choices.filter((c) => c.start > selectedPrevious.end)
    : [];
  function selectPeriod(value: string, previous: boolean) {
    const prior = choices.find(
      (p) => p.value === (previous ? value : comparisonDraft?.previous_start),
    );
    const current = previous
      ? (choices.find(
          (p) =>
            p.value === comparisonDraft?.start && p.start > (prior?.end ?? ""),
        ) ?? choices.filter((p) => p.start > (prior?.end ?? "")).at(-1))
      : choices.find((p) => p.value === value);
    if (prior && current) {
      setComparisonDraft(pairPeriods(prior, current, availability));
      setComparisonMessage("");
    }
  }
  function dateFields(previous: boolean) {
    if (!comparisonDraft) return null;
    const startKey = previous ? "previous_start" : "start";
    const endKey = previous ? "previous_end" : "end";
    const readOnly = !previous && preset === "year";
    const firstAvailable = availability.first
      ? availability.first.slice(0, 7) + "-01"
      : undefined;
    const previousLimit =
      preset === "year" && availability.last
        ? Number(availability.last.slice(0, 4)) - 1 + availability.last.slice(4)
        : (availability.last ?? undefined);
    const currentMinimum = comparisonDraft.previous_end
      ? new Date(
          new Date(comparisonDraft.previous_end + "T12:00:00Z").getTime() +
            86400000,
        )
          .toISOString()
          .slice(0, 10)
      : firstAvailable;
    return (
      <div className="monitor-period-dates">
        <PeriodSelector
          label={previous ? "Período Base" : "Período Comparado"}
          start={comparisonDraft[startKey]}
          end={comparisonDraft[endKey]}
          minDate={previous ? firstAvailable : currentMinimum}
          maxDate={previous ? previousLimit : (availability.last ?? undefined)}
          allowAll={false}
          openEnded={false}
          readOnly={readOnly}
          onChange={(range) => {
            const next = {
              ...comparisonDraft,
              [startKey]: range.start,
              [endKey]: range.end,
            };
            setComparisonMessage("");
            if (preset === "year" && previous)
              setComparisonDraft(afterPreviousYear(next));
            else {
              if (previous && next.previous_end >= next.start) {
                next.start = "";
                next.end = "";
              }
              setComparisonDraft(next);
            }
          }}
        />
      </div>
    );
  }

  const previousSum = (rows: Group[]) =>
    rows.reduce((n, g) => n + cents(g.previous ?? "0.00"), 0n);
  const expenseRows = (rows: Group[]) =>
    rows.length > 0 && rows.every((g) => g.direction === "DEBIT");
  const varianceClass = (rows: Group[]) => {
    const change = sum(rows) - previousSum(rows);
    return change > 0n
      ? "monitor-improved"
      : change < 0n
        ? "monitor-worsened"
        : "";
  };
  function open(node: Node, month?: string, previous = false) {
    if (!data) return;
    const report = previous ? previousReport! : data;
    const last = month
      ? new Date(
          Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0),
        )
          .toISOString()
          .slice(0, 10)
      : report.end;
    setSelection({
      title:
        node.label +
        (month
          ? " · " + monthLabel(month)
          : comparison
            ? previous
              ? " · Período Base"
              : " · Período Comparado"
            : " · Total do período"),
      scope: {
        ...filters,
        ...node.scope,
        search: query || undefined,
        start: month && month > report.start ? month : report.start,
        end: last < report.end ? last : report.end,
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
      const comparisonValue = (rows: Group[]) => {
        const previous = previousSum(rows),
          current = sum(rows);
        if (field === "previous") return previous;
        if (field === "delta") return current - previous;
        if (field === "percentage")
          return previous
            ? ((current - previous) *
                (expenseRows(rows) ? -1n : 1n) *
                1000000n) /
                (previous < 0n ? -previous : previous)
            : null;
        return current;
      };
      if (comparison && field !== "label") {
        const av = comparisonValue(a.groups),
          bv = comparisonValue(b.groups);
        if (av === null || bv === null)
          return av === bv ? 0 : av === null ? 1 : -1;
        const result = av < bv ? -1 : av > bv ? 1 : 0;
        return sorting.order.direction === "asc" ? result : -result;
      }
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
          {comparison ? (
            <>
              <td data-numeric>
                <button
                  className="monitor-cell"
                  onClick={() => open(node, undefined, true)}
                  aria-label={"Ver período de comparação de " + node.label}
                >
                  {money(previousSum(node.groups))}
                </button>
              </td>
              <td data-numeric>
                <button
                  className="monitor-cell"
                  onClick={() => open(node)}
                  aria-label={"Ver período analisado de " + node.label}
                >
                  {money(sum(node.groups))}
                </button>
              </td>
              <td data-numeric className={varianceClass(node.groups)}>
                {money(sum(node.groups) - previousSum(node.groups))}
              </td>
              <td
                data-numeric
                className={varianceClass(node.groups)}
                title={
                  !previousSum(node.groups)
                    ? "Sem valor no período de comparação para calcular o percentual."
                    : expenseRows(node.groups)
                      ? "Variação do gasto: positivo indica aumento; negativo indica redução."
                      : "Variação sobre o valor absoluto do período de comparação."
                }
              >
                {percentageChange(
                  previousSum(node.groups),
                  sum(node.groups),
                  expenseRows(node.groups),
                )}
              </td>
            </>
          ) : (
            data!.months.map((m) => (
              <td data-numeric key={m.date}>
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
            ))
          )}
          {!comparison && (
            <td data-numeric className="monitor-total">
              <button
                className="monitor-cell"
                onClick={() => open(node)}
                aria-label={"Ver total de " + node.label}
              >
                {money(sum(node.groups))}
              </button>
            </td>
          )}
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
        <button
          className="primary"
          onClick={() => {
            if (comparison) {
              setComparison(null);
              setComparisonDraft(null);
              setComparisonMessage("");
            } else if (data) {
              const range = defaultAvailableRange(availability, "month");
              if (!range) {
                setError(
                  "O histórico precisa ter ao menos dois períodos com movimentos para comparar.",
                );
                return;
              }
              setPreset("month");
              setComparisonDraft(range);
              setComparison(range);
              setFilters((old) => ({
                ...old,
                start: range.start,
                end: range.end,
              }));
            }
          }}
          disabled={!data || loading || (!comparison && availabilityBusy)}
        >
          {comparison ? "Voltar à visão mensal" : "Comparar períodos"}
        </button>
      </div>
      <div
        className="panel monitor-filters"
        data-comparing={Boolean(comparisonDraft)}
      >
        {(
          [
            ["account_id", "Conta Bancária", "bank_accounts"],
            [
              "cost_center_group_id",
              "Agrupamento de Centros de Custos",
              "cost_center_groups",
            ],
            ["cost_center_id", "Centro de Custos", "cost_centers"],
            ["category_id", "Classificação", "categories"],
            ["subcategory_id", "Subclassificação", "subcategories"],
          ] as const
        ).map(([key, label, table]) => (
          <div className="field" key={key}>
            <label htmlFor={"monitor-" + key}>{label}</label>
            <FilterSelect
              id={"monitor-" + key}
              value={filters[key] ?? ""}
              ariaLabel={label}
              onChange={(v) => change(key, v)}
              options={[
                { value: "", label: "Todos" },
                ...(data?.catalogs[table] ?? [])
                  .filter(
                    (c) =>
                      (key !== "cost_center_id" ||
                        !filters.cost_center_group_id ||
                        filterIncludes(
                          filters.cost_center_group_id,
                          c.cost_center_group_id,
                        )) &&
                      (key !== "subcategory_id" ||
                        !filters.category_id ||
                        filterIncludes(filters.category_id, c.category_id)),
                  )
                  .map((c) => ({ value: c.id, label: c.name })),
              ]}
            />
          </div>
        ))}
        {!comparisonDraft && (
          <PeriodSelector
            historyOrganizationId={organizationId}
            historyRevision={refresh}
            historyAccountId={filters.account_id}
            start={filters.start}
            end={filters.end}
            onChange={(range) =>
              setFilters((old) => ({
                ...old,
                start: range.start || undefined,
                end: range.end || undefined,
              }))
            }
          />
        )}
        {!comparisonDraft && (
          <button
            className="primary"
            disabled={loading}
            onClick={() => setRefresh((v) => v + 1)}
          >
            Atualizar
          </button>
        )}
      </div>
      <div className="filter-reset-row">
        <ClearFiltersButton onClick={clearFilters} />
      </div>
      {comparisonDraft && (
        <div
          className="panel monitor-comparison-controls"
          data-fixed={fixedPeriod}
        >
          <div className="field">
            <label>Comparar por</label>
            <SearchSelect
              ariaLabel="Atalho de comparação"
              value={preset}
              onChange={(v) => choosePreset(v as ComparisonPreset)}
              options={[
                ...(defaultAvailableRange(availability, "month")
                  ? [{ value: "month", label: "Mês" }]
                  : []),
                ...(defaultAvailableRange(availability, "quarter")
                  ? [{ value: "quarter", label: "Trimestre" }]
                  : []),
                ...(defaultAvailableRange(availability, "semester")
                  ? [{ value: "semester", label: "Semestre" }]
                  : []),
                ...(defaultAvailableRange(availability, "year")
                  ? [{ value: "year", label: "Mesmo período do ano anterior" }]
                  : []),
                { value: "custom", label: "Personalizado" },
              ]}
            />
          </div>
          {fixedPeriod ? (
            <>
              <div className="field">
                <label>Período Base</label>
                <SearchSelect
                  ariaLabel="Período Base"
                  value={comparisonDraft.previous_start}
                  onChange={(v) => selectPeriod(v, true)}
                  options={previousChoices.map((p) => ({
                    value: p.value,
                    label: p.label,
                  }))}
                />
                <small className="monitor-period-range">
                  {brazilDate(comparisonDraft.previous_start)} –{" "}
                  {brazilDate(comparisonDraft.previous_end)}
                </small>
              </div>
              <div className="field">
                <label>Período Comparado</label>
                <SearchSelect
                  ariaLabel="Período Comparado"
                  value={comparisonDraft.start}
                  onChange={(v) => selectPeriod(v, false)}
                  options={currentChoices.map((p) => ({
                    value: p.value,
                    label: p.label,
                  }))}
                />
                <small className="monitor-period-range">
                  {brazilDate(comparisonDraft.start)} –{" "}
                  {brazilDate(comparisonDraft.end)}
                </small>
              </div>
            </>
          ) : (
            <>
              {dateFields(true)}
              {dateFields(false)}
            </>
          )}
          <button
            className="primary"
            disabled={loading}
            onClick={applyComparison}
          >
            Comparar
          </button>
          <details className="monitor-comparison-help">
            <summary>
              <CircleHelp size={16} aria-hidden="true" /> Como comparar
            </summary>
            <p>
              Escolha primeiro o Período Base e depois o Período Comparado.
              Somente meses, trimestres e semestres com movimentos identificados
              no histórico da conta aparecem nas listas. No modo anual, o
              intervalo atual é calculado a partir do anterior. Personalizado
              permite definir os quatro limites. O recorte parcial mantém a
              mesma cobertura. Os demais filtros podem produzir valores zerados
              em um dos períodos.
            </p>
          </details>
          {comparisonMessage && (
            <p className="error" role="alert">
              {comparisonMessage}
            </p>
          )}
          {comparisonPending && !comparisonMessage && (
            <p className="monitor-comparison-draft">
              Datas alteradas. Clique em Comparar para atualizar a tabela.
            </p>
          )}
        </div>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {loading && <p role="status">Carregando movimentos realizados…</p>}
      {comparisonPending && (
        <div className="panel monitor-comparison-pending" role="status">
          <strong>Comparação aguardando atualização</strong>
          <p>
            Os períodos foram alterados. Clique em Comparar para consultar a
            nova seleção.
          </p>
          <small>
            O resultado anterior ficará oculto para evitar a leitura de valores
            de outro período.
          </small>
        </div>
      )}
      {data && (!loading || fullView) && !error && !comparisonPending && (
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
          <div
            ref={reportRef}
            className={
              "panel listing monitor-panel" + (fullView ? " is-full-view" : "")
            }
            role="region"
            aria-label={
              fullView
                ? "Acompanhamento Financeiro em Tela Inteira"
                : "Tabela do Acompanhamento Financeiro"
            }
          >
            <div className="monitor-table-toolbar">
              {fullView && <ClearFiltersButton onClick={clearFilters} />}
              {fullView && <WorkspaceTabStrip compact />}
              <div>
                <div className="monitor-title">
                  <span className="monitor-view-toggle">
                    <ActionButton
                      label={
                        fullView
                          ? "Sair da Tela Inteira do Acompanhamento"
                          : "Expandir Acompanhamento para Tela Inteira"
                      }
                      icon={fullView ? Minimize2 : Maximize2}
                      onClick={() => setFullView((v) => !v)}
                    />
                  </span>
                  <h2>
                    {comparison
                      ? "Comparativo de Períodos"
                      : "Realizado por Mês"}
                  </h2>
                </div>
                <small>
                  {visible.reduce((n, g) => n + g.count, 0)} movimentos{" "}
                  {comparison ? "nos dois períodos" : "na seleção"}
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
              <FilterSelect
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
            {comparison && previousReport && (
              <div className="monitor-comparison-caption">
                <p>
                  Variação = atual − anterior. Despesas: % indica aumento ou
                  redução do gasto.{" "}
                  <span className="monitor-improved">Verde: melhora</span> ·{" "}
                  <span className="monitor-worsened">Vermelho: piora</span>. Sem
                  base: valor anterior zerado.
                </p>
                {previousReport.pending.count > 0 && (
                  <p className="monitor-pending">
                    Período de comparação: {previousReport.pending.count}{" "}
                    movimentos aguardam identificação (
                    {brl(previousReport.pending.amount)} em valores absolutos).
                    Não compõem os totais.
                  </p>
                )}
                {data.last_imported && data.end > data.last_imported && (
                  <p className="monitor-pending">
                    O período analisado termina após o último movimento
                    importado ({brazilDate(data.last_imported)}). Revise as
                    datas para comparar a mesma cobertura.
                  </p>
                )}
                {previousReport.count === 0 && (
                  <p>
                    Não há movimentos identificados no período de comparação com
                    estes filtros. Isso não comprova ausência de movimentação.
                  </p>
                )}
              </div>
            )}
            {!comparison && data.months.some((m) => m.partial) && (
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
                      {comparison
                        ? [
                            ["previous", "Período Base"],
                            ["total", "Período Comparado"],
                            ["delta", "Variação R$"],
                            ["percentage", "Variação %"],
                          ].map(([field, label]) => (
                            <SortHeader
                              key={field}
                              field={field}
                              label={label}
                              subtitle={
                                field === "previous" && previousReport
                                  ? brazilDate(previousReport.start) +
                                    " – " +
                                    brazilDate(previousReport.end)
                                  : field === "total"
                                    ? brazilDate(data.start) +
                                      " – " +
                                      brazilDate(data.end)
                                    : undefined
                              }
                              order={sorting.order}
                              onChange={sorting.change}
                            />
                          ))
                        : data.months.map((m) => (
                            <SortHeader
                              key={m.date}
                              description={
                                m.partial
                                  ? partialPeriod(data, m.date)
                                  : undefined
                              }
                              field={m.date}
                              label={
                                compactMonth(m.date) + (m.partial ? "*" : "")
                              }
                              order={sorting.order}
                              onChange={sorting.change}
                            />
                          ))}
                      {!comparison && (
                        <SortHeader
                          field="total"
                          label="Total"
                          order={sorting.order}
                          onChange={sorting.change}
                        />
                      )}
                    </tr>
                  </thead>
                  <tbody>{roots.map((n) => render(n, 0))}</tbody>
                  <tfoot>
                    <tr>
                      <th scope="row">Resultado do recorte</th>
                      {comparison ? (
                        <>
                          <td data-numeric>{money(previousSum(visible))}</td>
                          <td data-numeric>{money(sum(visible))}</td>
                          <td data-numeric>
                            {money(sum(visible) - previousSum(visible))}
                          </td>
                          <td data-numeric>
                            {percentageChange(
                              previousSum(visible),
                              sum(visible),
                              expenseRows(visible),
                            )}
                          </td>
                        </>
                      ) : (
                        data.months.map((m) => (
                          <td data-numeric key={m.date}>
                            {money(sum(visible, m.date))}
                          </td>
                        ))
                      )}
                      {!comparison && (
                        <td data-numeric>{money(sum(visible))}</td>
                      )}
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
                      <th data-numeric>Valor</th>
                    </tr>
                  </thead>
                  <tbody>
                    {detail.rows.map((r) => (
                      <tr key={r.id}>
                        <td>{brazilDate(r.posted_on)}</td>
                        <td>{r.raw_description}</td>
                        <td>{r.account_name}</td>
                        <td
                          data-numeric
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
