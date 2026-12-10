import { ClearFiltersButton } from "./clear-filters";
import {
  useWorkspacePane,
  useWorkspaceActive,
  useWorkspaceRefresh,
} from "./workspace-tabs";
import { FilterSelect, filterIncludes, filterValues } from "./filter-select";
import { useEffect, useState } from "react";
import { api } from "./api";
import { SearchSelect } from "./search-select";
import { Modal } from "./modal";
import { ActionButton } from "./action-button";
import { SortHeader, useTableSort } from "./table-sort";
import { MoneyInput, moneyDecimal } from "./money-input";
import { brl, brazilDate } from "./statement-import";
import { askAssistant } from "./assistant";
import {
  Pencil,
  Sparkles,
  Plus,
  RotateCcw,
  Ban,
  SlidersHorizontal,
  CalendarDays,
} from "lucide-react";
import "./cash-flow.css";
import { BalanceChart } from "./cash-balance-chart";
import { CashAgenda, CashPreparation } from "./cash-agenda";
import { CashRuleEditor, openCashRule } from "./cash-rule-editor";

export type Filters = {
  scenario?: string;
  start?: string;
  end?: string;
  as_of?: string;
  account_id?: string;
  cost_center_id?: string;
  cost_center_group_id?: string;
  category_id?: string;
  focus_key?: string;
  focus_category?: string;
  focus_subcategory?: string;
  focus_center?: string;
  focus_direction?: string;
};
type Catalog = {
  id: string;
  name: string;
  active: boolean;
  cost_center_group_id?: string;
};
export type Line = {
  date: string;
  realized_credit: string;
  realized_debit: string;
  registered_credit: string;
  registered_debit: string;
  forecast_credit: string;
  forecast_debit: string;
  balance: string | null;
  minimum?: string | null;
  maximum?: string | null;
  minimum_on?: string;
  maximum_on?: string;
};
export type Item = {
  id: string;
  date: string;
  layer: string;
  amount: string;
  direction: string;
  description: string;
  account_name: string;
  category_name: string;
  subcategory_name: string;
  cost_center_name: string;
  confidence?: string;
  neutral?: boolean;
  pending?: boolean;
  manual?: boolean;
  excluded_by_user?: boolean;
  original_amount?: string;
  intervention?: string;
  due_on?: string;
  revision?: string;
  pattern_key?: string;
  party_name?: string;
};
type Pattern = {
  synthetic?: boolean;
  member_keys?: string[];
  member_count?: number;
  category_id: string;
  subcategory_id: string;
  date_pending: string;
  scheduled_on?: string | null;
  suggested_on: string;
  frequent: boolean;
  key: string;
  period: string;
  target: string;
  actual: string;
  registered: string;
  remaining: string;
  projected: string;
  confidence: string;
  observed_months: number;
  months: number;
  last_seen: string;
  revision: string;
  excluded: boolean;
  manual: boolean;
  unscheduled: boolean;
  direction: string;
  account_name: string;
  category_name: string;
  subcategory_name: string;
  cost_center_name: string;
  reason: string;
  timing: string;
  nature: string;
  original_projected: string;
  excluded_by_user: boolean;
  has_rule: boolean;
};
export type Report = {
  as_of: string;
  start: string;
  end: string;
  anchor: string | null;
  closing: string | null;
  known_accounts: number;
  total_accounts: number;
  history_scanned: number;
  training_records: number;
  warnings: string[];
  totals: Line;
  daily: Line[];
  monthly: Line[];
  patterns: Pattern[];
  synthetic_patterns: Pattern[];
  items: Item[];
  overdue: Item[];
  open_entries: Item[];
  incomplete: boolean;
  catalogs: Record<string, Catalog[]>;
};
const val = (n: string | null | undefined, direction?: string) =>
  n == null ? "—" : brl(n, direction);
const labels: Record<string, string> = {
  realized: "Realizado",
  registered: "Cadastrado",
  forecast: "Estimativa do Fin",
};
const monthName = (day: string) =>
  new Date(day + "T12:00:00").toLocaleDateString("pt-BR", {
    month: "short",
    year: "numeric",
  });

export function CashFlowPage({ organizationId }: { organizationId: string }) {
  const workspacePane = useWorkspacePane(),
    workspaceActive = useWorkspaceActive();
  const base = "/organizations/" + organizationId + "/cash-flow";
  const [filters, setFilters] = useState<Filters>({});
  const [data, setData] = useState<Report | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [refresh, setRefresh] = useState(0);
  useWorkspaceRefresh(() => setRefresh((v) => v + 1));
  const [detail, setDetail] = useState<{ title: string; items: Item[] } | null>(
    null,
  );
  const [detailPage, setDetailPage] = useState(1);
  const [patternPage, setPatternPage] = useState(1);
  const [suggestionView, setSuggestionView] = useState("analytic");
  const [patternKind, setPatternKind] = useState("DEBIT");
  const [flowStatus, setFlowStatus] = useState("all");
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [editing, setEditing] = useState<{
    pattern: Pattern;
    action: string;
  } | null>(null);
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const [due, setDue] = useState("");
  const [frequency, setFrequency] = useState("ONCE");
  const [count, setCount] = useState(1);
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState("");
  const [notice, setNotice] = useState("");
  const [requestKey, setRequestKey] = useState("");
  const patternsSort = useTableSort("period");
  const detailSort = useTableSort("date");
  useEffect(() => {
    const c = new AbortController();
    setLoading(true);
    setPatternPage(1);
    setError("");
    const params = new URLSearchParams(
      Object.entries(filters).filter(([, v]) => v),
    );
    api<Report>(base + "?" + params, { signal: c.signal })
      .then(setData)
      .catch((e) => {
        if (!c.signal.aborted) setError(e.message);
      })
      .finally(() => {
        if (!c.signal.aborted) setLoading(false);
      });
    return () => c.abort();
  }, [base, filters, refresh]);
  useEffect(() => {
    if (!workspaceActive) return;
    window.dispatchEvent(
      Object.assign(new CustomEvent("finare:cash-flow", { detail: filters }), {
        workspaceId: workspacePane?.id,
      }),
    );
    return () => {
      window.dispatchEvent(
        Object.assign(new CustomEvent("finare:cash-flow", { detail: null }), {
          workspaceId: workspacePane?.id,
        }),
      );
    };
  }, [filters, workspaceActive, workspacePane?.id]);
  function change(key: keyof Filters, value: string) {
    if (key === "cost_center_group_id") {
      setFilters((old) => ({
        ...old,
        cost_center_group_id: value || undefined,
        cost_center_id: undefined,
      }));
      return;
    }
    setFilters((old) => ({ ...old, [key]: value || undefined }));
    setNotice("");
  }
  function openDetail(title: string, items: Item[]) {
    setDetail({ title, items });
    setDetailPage(1);
  }
  function edit(pattern: Pattern, action: string) {
    setEditing({ pattern, action });
    setAmount(
      action === "CONVERT"
        ? Number(pattern.date_pending) > 0
          ? pattern.date_pending
          : pattern.remaining
        : pattern.target,
    );
    setReason("");
    setDue(pattern.suggested_on);
    setFrequency(
      action === "CONVERT" && pattern.direction === "DEBIT" && !pattern.frequent
        ? "MONTHLY"
        : "ONCE",
    );
    setCount(
      action === "CONVERT" && pattern.direction === "DEBIT" && !pattern.frequent
        ? 12
        : 1,
    );
    setFormError("");
    setRequestKey(crypto.randomUUID());
  }
  function revise(p: Pattern, operation: string) {
    if (!data) return;
    const nextDay = new Date(
      new Date(data.as_of + "T12:00:00Z").getTime() + 86400000,
    )
      .toISOString()
      .slice(0, 10);
    const monthEnd = new Date(
      Date.UTC(Number(p.period.slice(0, 4)), Number(p.period.slice(5, 7)), 0),
    )
      .toISOString()
      .slice(0, 10);
    openCashRule(p.member_keys ?? [p.key], {
      operation,
      distribution: p.synthetic ? "total" : "per_group",
      from_on: [nextDay, data.start, p.period].sort().slice(-1)[0],
      until_on:
        p.scheduled_on && p.period < data.as_of.slice(0, 7) + "-01"
          ? data.end
          : [monthEnd, data.end].sort()[0],
      ...(p.scheduled_on
        ? {
            targets: (p.member_keys ?? [p.key]).map((key) => ({
              key,
              period: p.period,
            })),
          }
        : {}),
      reason:
        operation === "RESET"
          ? "Restaurar a previsão original do Fin"
          : operation === "EXCLUDE"
            ? "Desconsiderar estimativa neste período"
            : "",
    });
  }
  async function save() {
    if (!editing || busy || !data) return;
    setBusy(true);
    setFormError("");
    const p = editing.pattern,
      common = {
        filters,
        key: p.key,
        period: p.period,
        expected_revision: p.revision,
        request_key: requestKey,
      };
    try {
      const convert = editing.action === "CONVERT";
      const result = await api<{ created?: number }>(
        base + (convert ? "/convert" : "/decisions"),
        {
          method: "POST",
          body: JSON.stringify(
            convert
              ? {
                  ...common,
                  due_on: due,
                  amount: moneyDecimal(amount),
                  frequency,
                  occurrences: frequency === "ONCE" ? 1 : count,
                }
              : {
                  ...common,
                  action: editing.action,
                  amount:
                    editing.action === "ADJUST" ? moneyDecimal(amount) : null,
                  reason,
                },
          ),
        },
      );
      setEditing(null);
      setRefresh((v) => v + 1);
      setNotice(
        convert
          ? `${result.created} lançamento(s) criado(s). A projeção será recalculada para evitar duplicidade.`
          : "Estimativa revisada. Movimentos e compromissos preservados.",
      );
    } catch (e) {
      setFormError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const patterns = (
    (suggestionView === "synthetic"
      ? data?.synthetic_patterns
      : data?.patterns) ?? []
  ).filter(
    (p) =>
      (!patternKind || p.direction === patternKind) &&
      (flowStatus === "all" ||
        (filterValues(flowStatus).includes("outside") &&
          Number(p.date_pending) > 0) ||
        (filterValues(flowStatus).includes("included") &&
          Number(p.projected) > 0) ||
        (filterValues(flowStatus).includes("excluded") && p.excluded)),
  );
  const outside = (
    !filterValues(flowStatus).some((v) => v === "all" || v === "outside")
      ? []
      : (data?.patterns ?? [])
  ).filter(
    (p) =>
      (!patternKind || p.direction === patternKind) &&
      Number(p.date_pending) > 0,
  );
  function scheduleOutside() {
    if (!data || !outside.length) return;
    const tomorrow = new Date(
      new Date(data.as_of + "T12:00:00Z").getTime() + 86400000,
    )
      .toISOString()
      .slice(0, 10);
    const date = [tomorrow, data.start].sort().slice(-1)[0];
    openCashRule([...new Set(outside.map((p) => p.key))], {
      operation: "SCHEDULE",
      targets: outside.map((p) => ({ key: p.key, period: p.period })),
      scheduled_on: date,
      from_on: date,
      until_on: date,
      reason: "Programação das sugestões fora do fluxo",
    });
  }
  patterns.sort((a, b) => {
    const f = patternsSort.order.field as keyof Pattern;
    const result = [
      "target",
      "actual",
      "registered",
      "remaining",
      "projected",
    ].includes(f)
      ? Number(a[f]) - Number(b[f])
      : String(a[f]).localeCompare(String(b[f]), "pt-BR");
    return patternsSort.order.direction === "desc" ? -result : result;
  });
  const details = [...(detail?.items ?? [])];
  details.sort((a, b) => {
    const f = detailSort.order.field as keyof Item;
    const result =
      f === "amount"
        ? Number(a.amount) - Number(b.amount)
        : String(a[f] ?? "").localeCompare(String(b[f] ?? ""), "pt-BR");
    return detailSort.order.direction === "desc" ? -result : result;
  });
  return (
    <section className="cash-flow">
      <div className="page-heading">
        <div>
          <h1>Fluxo de Caixa</h1>
          <p className="page-subtitle">
            Agenda de receitas e despesas futuras, com previsões revisáveis do
            Fin.
          </p>
        </div>
        <button
          className="primary"
          onClick={() =>
            askAssistant({ label: "Fluxo de Caixa", cash_flow: filters })
          }
        >
          <Sparkles size={17} /> Conversar com Fin
        </button>
      </div>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {notice && (
        <p className="notice" role="status">
          {notice}
        </p>
      )}
      <div className="panel cash-filters">
        <div className="field">
          <label htmlFor="cash-scenario">Cenário</label>
          <SearchSelect
            id="cash-scenario"
            value={filters.scenario ?? "base"}
            onChange={(v) => change("scenario", v)}
            options={[
              { value: "base", label: "Realista" },
              { value: "conservative", label: "Pessimista" },
              { value: "optimistic", label: "Otimista" },
            ]}
          />
        </div>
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
          ] as const
        ).map(([key, label, table]) => (
          <div className="field" key={key}>
            <label htmlFor={"cash-" + key}>{label}</label>
            <FilterSelect
              id={"cash-" + key}
              value={filters[key] ?? ""}
              onChange={(v) => change(key, v)}
              options={[
                { value: "", label: "Todos" },
                ...(data?.catalogs[table] ?? [])
                  .filter(
                    (c) =>
                      key !== "cost_center_id" ||
                      !filters.cost_center_group_id ||
                      filterIncludes(
                        filters.cost_center_group_id,
                        c.cost_center_group_id,
                      ),
                  )
                  .map((c) => ({
                    value: c.id,
                    label: c.name,
                  })),
              ]}
            />
          </div>
        ))}
        <label>
          De
          <input
            type="date"
            aria-label="Fluxo de"
            min={data?.as_of}
            max={filters.end ?? data?.end}
            value={filters.start ?? data?.start ?? ""}
            onChange={(e) => {
              const day = e.target.value;
              change(
                "start",
                data && day && day < data.as_of ? data.as_of : day,
              );
            }}
          />
        </label>
        <label>
          Até
          <input
            type="date"
            aria-label="Fluxo até"
            min={filters.start ?? data?.as_of}
            value={filters.end ?? data?.end ?? ""}
            onChange={(e) => change("end", e.target.value)}
          />
        </label>
        <button
          onClick={() => {
            setRefresh((v) => v + 1);
          }}
          disabled={loading}
        >
          Atualizar
        </button>
      </div>
      <div className="filter-reset-row">
        <ClearFiltersButton
          onClick={() => {
            setFilters({});
            setPatternKind("DEBIT");
            setFlowStatus("all");
            setSuggestionView("analytic");
            setPatternPage(1);
            setDetail(null);
          }}
        />
      </div>
      {loading && (
        <p role="status">Analisando histórico e recalculando o fluxo…</p>
      )}
      {data && !loading && !error && (
        <>
          <CashRuleEditor
            data={data}
            filters={filters}
            base={base}
            onSaved={(message) => {
              setRefresh((v) => v + 1);
              setNotice(
                message ??
                  "Premissa confirmada. Somente as estimativas foram recalculadas.",
              );
            }}
          />
          <div className="cash-kpis">
            <div>
              <small>Saldo bancário · {brazilDate(data.as_of)}</small>
              <strong>{val(data.anchor)}</strong>
              <small>
                {data.known_accounts} de {data.total_accounts} contas com
                referência
              </small>
            </div>
            <div>
              <small>Entradas cadastradas</small>
              <strong className="amount-credit">
                {val(data.totals.registered_credit)}
              </strong>
              <small>Títulos com data prevista no período</small>
            </div>
            <div>
              <small>Saídas cadastradas</small>
              <strong className="amount-debit">
                {val(data.totals.registered_debit, "DEBIT")}
              </strong>
              <small>Títulos com data prevista no período</small>
            </div>
            <div>
              <small>Entradas estimadas pelo Fin</small>
              <strong>{val(data.totals.forecast_credit)}</strong>
              <small>Além dos compromissos cadastrados</small>
            </div>
            <div>
              <small>Saídas estimadas pelo Fin</small>
              <strong>{val(data.totals.forecast_debit, "DEBIT")}</strong>
              <small>Além dos compromissos cadastrados</small>
            </div>
            <div className="cash-closing">
              <small>
                {data.incomplete ? "Prévia de saldo" : "Saldo projetado"} ·{" "}
                {brazilDate(data.end)}
              </small>
              <strong>{val(data.closing)}</strong>
              <small>
                {data.known_accounts < data.total_accounts
                  ? "Saldo parcial · confira a cobertura"
                  : "Inclui compromissos e estimativas"}
              </small>
            </div>
          </div>
          <details className="cash-assumptions">
            <summary>
              Premissas e alertas · {data.history_scanned} movimentos analisados
            </summary>
            <p>
              {data.training_records} reconhecimentos confirmados disponíveis
              para aprendizado. Sugestões não confirmadas não treinam o modelo.
            </p>
            {data.warnings.map((w) => (
              <p key={w}>{w}</p>
            ))}
          </details>
          <CashPreparation
            data={data}
            filters={filters}
            base={base}
            onSaved={() => setRefresh((v) => v + 1)}
          />
          {data.patterns.some((p) => Number(p.date_pending) > 0) && (
            <p className="cash-overdue">
              <strong>Estimativas sem data</strong>
              {
                data.patterns.filter((p) => Number(p.date_pending) > 0).length
              }{" "}
              grupos precisam de revisão nas Sugestões do Fin abaixo; seus
              valores ainda não compõem o saldo.
            </p>
          )}
          {data.open_entries.some((i) => i.date > data.end) && (
            <p className="cash-view-warning">
              {data.open_entries.filter((i) => i.date > data.end).length}{" "}
              títulos têm previsão após {brazilDate(data.end)}. Permanecem
              cadastrados; amplie o horizonte para incluí-los.
            </p>
          )}
          {data.incomplete && (
            <p className="cash-overdue" role="status">
              <strong>Prévia incompleta</strong> Revise os títulos sem data
              futura e as estimativas sem distribuição. Nenhum desses valores
              foi descartado.
            </p>
          )}
          <CashAgenda data={data} filters={filters} onDetail={openDetail} />
          <details className="panel cash-accordion cash-evolution">
            <summary>Evolução do Saldo Projetado</summary>
            <BalanceChart rows={data.daily} asOf={data.as_of} />
          </details>
          <details
            className="panel listing cash-accordion cash-suggestions"
            open={showSuggestions}
            onToggle={(e) => setShowSuggestions(e.currentTarget.open)}
          >
            <summary>Sugestões do Fin</summary>
            <div className="cash-section-heading">
              <div>
                <h2>Sugestões do Fin</h2>
                <small>
                  Azul: padrão mais estável · Amarelo: revisar · Nenhuma
                  estimativa cria obrigações automaticamente.
                </small>
              </div>
              <div className="cash-suggestion-controls">
                <div
                  className="cash-view-toggle"
                  role="group"
                  aria-label="Nível das sugestões"
                >
                  {[
                    [
                      "analytic",
                      "Analítico",
                      "Detalha as sugestões por conta bancária e centro de custos.",
                    ],
                    [
                      "synthetic",
                      "Sintético",
                      "Consolida as sugestões por classificação e subclassificação, sem alterar o total projetado.",
                    ],
                  ].map(([value, label, explanation]) => (
                    <span className="cash-view-option" key={value}>
                      <button
                        aria-pressed={suggestionView === value}
                        onClick={() => {
                          setSuggestionView(value);
                          setPatternPage(1);
                        }}
                        aria-describedby={`suggestion-${value}`}
                      >
                        {label}
                      </button>
                      <span id={`suggestion-${value}`} role="tooltip">
                        {explanation}
                      </span>
                    </span>
                  ))}
                </div>
                <ClearFiltersButton
                  onClick={() => {
                    setPatternKind("DEBIT");
                    setFlowStatus("all");
                    setPatternPage(1);
                  }}
                />
                <div className="cash-suggestion-kind">
                  <FilterSelect
                    ariaLabel="Situação das sugestões"
                    value={flowStatus}
                    onChange={(v) => {
                      setFlowStatus(v);
                      setPatternPage(1);
                    }}
                    options={[
                      { value: "all", label: "Todas as sugestões" },
                      { value: "outside", label: "Fora do fluxo · Sem data" },
                      { value: "included", label: "Incluídas no fluxo" },
                      { value: "excluded", label: "Desconsideradas" },
                    ]}
                  />
                </div>
                <button
                  className="cash-bulk-date"
                  disabled={!outside.length}
                  onClick={scheduleOutside}
                >
                  <CalendarDays size={16} aria-hidden="true" />
                  Definir data em lote
                  {outside.length > 0 && <span>({outside.length})</span>}
                </button>
                <div className="cash-suggestion-kind">
                  <FilterSelect
                    ariaLabel="Tipo de sugestão"
                    value={patternKind}
                    onChange={(v) => {
                      setPatternKind(v);
                      setPatternPage(1);
                    }}
                    options={[
                      { value: "DEBIT", label: "Despesas recorrentes" },
                      { value: "CREDIT", label: "Receitas" },
                      { value: "", label: "Receitas e despesas" },
                    ]}
                  />
                </div>
              </div>
            </div>
            {!patterns.length ? (
              <p className="empty">
                {flowStatus === "outside"
                  ? "Nenhuma sugestão aguarda uma nova data nesta seleção."
                  : "Nenhuma sugestão nesta seleção."}
              </p>
            ) : (
              <div className="table-scroll">
                <table className="cash-suggestion-table">
                  <colgroup>
                    <col className="cash-col-month" />
                    <col className="cash-col-group" />
                    <col className="cash-col-value" />
                    <col className="cash-col-value" />
                    <col className="cash-col-value" />
                    <col className="cash-col-included" />
                    <col className="cash-col-actions" />
                  </colgroup>
                  <thead>
                    <tr>
                      {[
                        ["period", "Mês"],
                        ["subcategory_name", "Grupo de Contas"],
                        ["target", "Estimativa Mensal"],
                        ["actual", "Realizado"],
                        ["registered", "Já Cadastrado"],
                        ["projected", "Incluído no Fluxo"],
                      ].map(([f, l]) => (
                        <SortHeader
                          key={f}
                          field={f}
                          label={l}
                          order={patternsSort.order}
                          onChange={patternsSort.change}
                        />
                      ))}
                      <th>Ações</th>
                    </tr>
                  </thead>
                  <tbody>
                    {patterns
                      .slice((patternPage - 1) * 50, patternPage * 50)
                      .map((p) => (
                        <tr key={p.key + p.period}>
                          <td>
                            {monthName(p.period)}
                            <small
                              className={
                                p.manual
                                  ? "cash-tag " +
                                    (p.excluded_by_user
                                      ? "excluded"
                                      : "revised")
                                  : "cash-confidence " + p.confidence
                              }
                            >
                              {p.manual
                                ? "Revisado pelo operador"
                                : p.confidence === "high"
                                  ? "Confiança alta"
                                  : "Revisar"}
                            </small>
                          </td>
                          <td>
                            <strong>{p.subcategory_name}</strong>
                            <small>
                              {p.category_name}
                              {!p.synthetic && " · " + p.cost_center_name}
                            </small>
                            <small>
                              {p.synthetic
                                ? `${p.member_count} grupos consolidados`
                                : p.account_name}{" "}
                              ·{" "}
                              {p.direction === "CREDIT" ? "Receita" : "Despesa"}
                            </small>
                          </td>
                          <td data-numeric>{val(p.target, p.direction)}</td>
                          <td data-numeric>{val(p.actual, p.direction)}</td>
                          <td data-numeric>{val(p.registered, p.direction)}</td>
                          <td
                            data-numeric
                            className={
                              p.excluded_by_user
                                ? "cash-user-excluded"
                                : p.manual
                                  ? "cash-user-revised"
                                  : "cash-forecast"
                            }
                          >
                            <strong className="cash-included-amount">
                              {val(p.projected, p.direction)}
                            </strong>
                            {Number(p.date_pending) > 0 && (
                              <div className="cash-date-pending">
                                <strong>
                                  {Number(p.projected) > 0
                                    ? "Parte fora do fluxo"
                                    : "Fora do fluxo"}
                                </strong>
                                <span>
                                  {val(p.date_pending, p.direction)} sem nova
                                  data
                                </span>
                                <small>A data habitual já passou.</small>
                              </div>
                            )}
                            {p.excluded && (
                              <span className="cash-excluded-label">
                                Desconsiderado pelo operador
                              </span>
                            )}
                            {p.scheduled_on && (
                              <small className="cash-programmed-date">
                                {p.synthetic
                                  ? "Há valores programados para "
                                  : "Programado para "}
                                {brazilDate(p.scheduled_on)}
                              </small>
                            )}
                            {p.manual && (
                              <small>
                                Original Fin:{" "}
                                {val(p.original_projected, p.direction)}
                              </small>
                            )}
                          </td>
                          <td>
                            <div className="cash-row-actions">
                              <ActionButton
                                label="Entender sugestão"
                                icon={Sparkles}
                                onClick={() =>
                                  askAssistant({
                                    label:
                                      p.subcategory_name +
                                      " · " +
                                      monthName(p.period),
                                    cash_flow: p.synthetic
                                      ? {
                                          ...filters,
                                          focus_category: p.category_id,
                                          focus_subcategory: p.subcategory_id,
                                          focus_direction: p.direction,
                                        }
                                      : { ...filters, focus_key: p.key },
                                  })
                                }
                              />
                              <ActionButton
                                label="Revisar Projeção"
                                icon={SlidersHorizontal}
                                onClick={() => revise(p, "AMOUNT")}
                              />
                              <ActionButton
                                label={
                                  p.excluded || p.manual
                                    ? "Restaurar estimativa"
                                    : "Desconsiderar estimativa"
                                }
                                icon={p.excluded || p.manual ? RotateCcw : Ban}
                                onClick={() =>
                                  revise(
                                    p,
                                    p.excluded || p.manual
                                      ? "RESET"
                                      : "EXCLUDE",
                                  )
                                }
                              />
                              <ActionButton
                                label="Criar lançamento"
                                icon={Plus}
                                disabled={
                                  p.excluded ||
                                  (Number(p.remaining) <= 0 &&
                                    Number(p.date_pending) <= 0)
                                }
                                onClick={() => edit(p, "CONVERT")}
                              />
                            </div>
                            <details>
                              <summary>Premissas</summary>
                              <p>
                                {p.nature === "fixed"
                                  ? "Hipótese de despesa fixa · sem sazonalidade"
                                  : p.nature === "mixed"
                                    ? "Premissas distintas · ver Analítico"
                                    : "Comportamento variável"}
                              </p>
                              <p>{p.reason}</p>
                              <p>
                                {p.timing} · Última ocorrência:{" "}
                                {brazilDate(p.last_seen)}.
                              </p>
                            </details>
                          </td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            )}
          </details>
        </>
      )}
      {detail && (
        <Modal title={detail.title} onClose={() => setDetail(null)}>
          <p>
            Cadastrados são títulos em aberto; estimativas são sugestões do Fin.
            Reprogramar uma data não altera o vencimento original nem dá baixa.
          </p>
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  {[
                    ["date", "Data"],
                    ["description", "Descrição"],
                    ["layer", "Origem"],
                    ["account_name", "Conta"],
                    ["amount", "Valor"],
                  ].map(([f, l]) => (
                    <SortHeader
                      key={f}
                      field={f}
                      label={l}
                      order={detailSort.order}
                      onChange={detailSort.change}
                    />
                  ))}
                  <th>Ações</th>
                </tr>
              </thead>
              <tbody>
                {details
                  .slice((detailPage - 1) * 100, detailPage * 100)
                  .map((i) => (
                    <tr key={i.layer + i.id}>
                      <td>{brazilDate(i.date)}</td>
                      <td>
                        {i.description}
                        {i.manual && (
                          <small
                            className={
                              i.excluded_by_user
                                ? "cash-tag excluded"
                                : "cash-tag revised"
                            }
                          >
                            {i.excluded_by_user
                              ? "Desconsiderada pelo Usuário"
                              : "Revisada pelo Usuário"}
                          </small>
                        )}
                        {i.intervention && (
                          <small>Motivo: {i.intervention}</small>
                        )}
                        {i.original_amount !== undefined && i.manual && (
                          <small>
                            Original Fin: {val(i.original_amount, i.direction)}
                          </small>
                        )}
                        <small>
                          {i.category_name} · {i.subcategory_name} ·{" "}
                          {i.cost_center_name}
                        </small>
                        {i.neutral && (
                          <small>
                            Movimento neutro · Fora de receitas/despesas
                          </small>
                        )}
                        {i.pending && (
                          <small className="amount-debit">A identificar</small>
                        )}
                      </td>
                      <td>
                        <span
                          className={
                            i.manual
                              ? "cash-tag " +
                                (i.excluded_by_user ? "excluded" : "revised")
                              : "cash-layer " + i.layer
                          }
                        >
                          {i.manual
                            ? i.excluded_by_user
                              ? "Desconsiderada"
                              : "Previsão Revisada"
                            : labels[i.layer]}
                        </span>
                      </td>
                      <td>{i.account_name}</td>
                      <td
                        data-numeric
                        className={
                          i.direction === "CREDIT"
                            ? "amount-credit"
                            : "amount-debit"
                        }
                      >
                        {val(i.amount, i.direction)}
                      </td>
                      <td>
                        <div className="actions">
                          {i.layer === "registered" && (
                            <ActionButton
                              label="Reprogramar data prevista"
                              icon={Pencil}
                              onClick={() => {
                                setDetail(null);
                                window.dispatchEvent(
                                  new CustomEvent("finare:prepare-cash-date", {
                                    detail: i.id,
                                  }),
                                );
                              }}
                            />
                          )}
                          <ActionButton
                            label="Questionar Fin sobre esta previsão"
                            icon={Sparkles}
                            onClick={() => {
                              setDetail(null);
                              askAssistant({
                                label: i.description,
                                cash_flow: {
                                  ...filters,
                                  focus_key: i.pattern_key,
                                  focus_category: i.category_name,
                                  focus_subcategory: i.subcategory_name,
                                  focus_center: i.cost_center_name,
                                  focus_direction: i.direction,
                                },
                              });
                            }}
                          />
                        </div>
                      </td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
          {!details.length && (
            <p className="empty">Sem movimentos nesta seleção.</p>
          )}
          {details.length > 100 && (
            <div className="transaction-pagination">
              <button
                disabled={detailPage === 1}
                onClick={() => setDetailPage((p) => p - 1)}
              >
                Anterior
              </button>
              <span>
                {detailPage} · {details.length} registros
              </span>
              <button
                disabled={detailPage * 100 >= details.length}
                onClick={() => setDetailPage((p) => p + 1)}
              >
                Próxima
              </button>
            </div>
          )}
        </Modal>
      )}
      {editing && (
        <Modal
          title={
            editing.action === "CONVERT"
              ? "Confirmar Lançamento a Partir da Projeção"
              : "Revisar Estimativa do Fin"
          }
          busy={busy}
          onClose={() => setEditing(null)}
        >
          <form
            className="cash-edit"
            onSubmit={(e) => {
              e.preventDefault();
              void save();
            }}
          >
            <p>
              <strong>{editing.pattern.subcategory_name}</strong> ·{" "}
              {editing.pattern.cost_center_name} ·{" "}
              {monthName(editing.pattern.period)}
            </p>
            <p>{editing.pattern.reason}</p>
            {editing.pattern.synthetic && (
              <p className="cash-view-warning">
                O lançamento consolidado será criado sem conta bancária e sem
                centro de custos. Você poderá definir esses campos em
                Lançamentos.
              </p>
            )}
            <fieldset disabled={busy}>
              <div className="fields">
                {(editing.action === "ADJUST" ||
                  editing.action === "CONVERT") && (
                  <label>
                    {editing.action === "CONVERT"
                      ? "Valor do compromisso"
                      : "Orçamento estimado do mês (antes das coberturas)"}
                    <MoneyInput
                      value={amount}
                      onChange={setAmount}
                      direction={editing.pattern.direction}
                    />
                  </label>
                )}
                {editing.action === "CONVERT" ? (
                  <>
                    <label>
                      Vencimento
                      <input
                        type="date"
                        required
                        min={
                          data
                            ? new Date(
                                new Date(data.as_of + "T12:00:00").getTime() +
                                  86400000,
                              )
                                .toISOString()
                                .slice(0, 10)
                            : undefined
                        }
                        value={due}
                        onChange={(e) => setDue(e.target.value)}
                      />
                    </label>
                    <div className="field">
                      <label>Recorrência</label>
                      <SearchSelect
                        ariaLabel="Recorrência da projeção"
                        value={frequency}
                        onChange={setFrequency}
                        options={[
                          { value: "ONCE", label: "Uma vez" },
                          { value: "MONTHLY", label: "Mensal" },
                        ]}
                      />
                    </div>
                    {frequency === "MONTHLY" && (
                      <label>
                        Quantidade de meses
                        <input
                          type="number"
                          min="1"
                          max="12"
                          required
                          value={count}
                          onChange={(e) => setCount(Number(e.target.value))}
                        />
                      </label>
                    )}
                    <p>
                      Esta confirmação cria {frequency === "ONCE" ? 1 : count}{" "}
                      compromisso(s) em Lançamentos. A estimativa será reduzida
                      pelo valor cadastrado.
                    </p>
                  </>
                ) : (
                  <label className="cash-wide">
                    Justificativa
                    <textarea
                      required
                      minLength={3}
                      maxLength={1000}
                      value={reason}
                      onChange={(e) => setReason(e.target.value)}
                    />
                  </label>
                )}
              </div>
              <div className="actions">
                <button className="primary">
                  {busy
                    ? "Salvando…"
                    : editing.action === "CONVERT"
                      ? "Confirmar criação"
                      : "Confirmar revisão"}
                </button>
                <button type="button" onClick={() => setEditing(null)}>
                  Cancelar
                </button>
              </div>
            </fieldset>
            {formError && (
              <p className="error" role="alert">
                {formError}
              </p>
            )}
          </form>
        </Modal>
      )}
    </section>
  );
}
