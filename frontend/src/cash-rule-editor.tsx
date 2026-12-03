import { useEffect, useState } from "react";
import { api } from "./api";
import { Modal } from "./modal";
import { SearchSelect } from "./search-select";
import { MoneyInput, moneyDecimal } from "./money-input";
import { SortHeader, useTableSort } from "./table-sort";
import { brl, brazilDate } from "./statement-import";
import type { Report, Filters } from "./cash-flow-page";

export type CashRule = {
  keys: string[];
  from_on: string;
  until_on: string;
  operation: string;
  value: string | null;
  reason: string;
  distribution?: "per_group" | "total";
  targets?: { key: string; period: string }[];
  scheduled_on?: string;
};
type Impact = {
  revision: string;
  scheduled_count?: number;
  scheduled_credit?: string;
  scheduled_debit?: string;
  before_closing: string | null;
  after_closing: string | null;
  before_credit: string;
  after_credit: string;
  before_debit: string;
  after_debit: string;
  monthly: {
    date: string;
    before: string | null;
    after: string | null;
    before_credit: string;
    after_credit: string;
    before_debit: string;
    after_debit: string;
  }[];
};
export const ruleLabels: Record<string, string> = {
  EXCLUDE: "Desconsiderar no Período",
  PERCENT: "Acréscimo ou Redução Percentual",
  AMOUNT: "Definir Valor Mensal",
  FIXED: "Tratar como Despesa Fixa",
  RESET: "Usar Projeção do Fin",
};
export function openCashRule(keys: string[], extra: Partial<CashRule> = {}) {
  window.dispatchEvent(
    new CustomEvent("finare:cash-rule", { detail: { keys, ...extra } }),
  );
}
const tomorrow = (day: string) =>
  new Date(new Date(day + "T12:00:00Z").getTime() + 86400000)
    .toISOString()
    .slice(0, 10);
export function CashRuleEditor({
  data,
  filters,
  base,
  onSaved,
}: {
  data: Report;
  filters: Filters;
  base: string;
  onSaved: (message?: string) => void;
}) {
  const [rule, setRule] = useState<CashRule | null>(null),
    [impact, setImpact] = useState<Impact | null>(null);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [requestKey, setRequestKey] = useState("");
  const sorting = useTableSort("date");
  useEffect(() => {
    const listener = (event: Event) => {
      const draft = (event as CustomEvent<Partial<CashRule>>).detail;
      setRule({
        keys: [],
        from_on:
          filters.start && filters.start > data.as_of
            ? filters.start
            : tomorrow(data.as_of),
        until_on: data.end,
        operation: "EXCLUDE",
        value: null,
        reason: "",
        distribution: "per_group",
        ...draft,
      });
      setImpact(null);
      setError("");
      setRequestKey(crypto.randomUUID());
    };
    window.addEventListener("finare:cash-rule", listener);
    return () => window.removeEventListener("finare:cash-rule", listener);
  }, [data, filters]);
  if (!rule) return null;
  const schedule = rule.operation === "SCHEDULE";
  const selected = data.patterns.filter(
    (p) =>
      rule.keys.includes(p.key) &&
      (!rule.targets?.length ||
        rule.targets.some((t) => t.key === p.key && t.period === p.period)),
  );
  const groups = [
    ...new Map(
      selected.map((p) => [schedule ? p.key + p.period : p.key, p]),
    ).values(),
  ];
  const invalid = schedule
    ? !rule.targets?.length || selected.length !== rule.targets.length
    : new Set(groups.map((p) => p.key)).size !== rule.keys.length ||
      !groups.length;
  const months = [...(impact?.monthly ?? [])].sort((a, b) => {
    const f = sorting.order.field as keyof typeof a;
    const cmp =
      f === "date"
        ? a.date.localeCompare(b.date)
        : Number(a[f] ?? 0) - Number(b[f] ?? 0);
    return sorting.order.direction === "desc" ? -cmp : cmp;
  });
  function change(next: Partial<CashRule>) {
    setRule((old) => (old ? { ...old, ...next } : null));
    setImpact(null);
    setError("");
    setRequestKey(crypto.randomUUID());
  }
  async function preview() {
    if (!rule) return;
    setBusy(true);
    setError("");
    try {
      setImpact(
        await api<Impact>(base + "/rules/preview", {
          method: "POST",
          body: JSON.stringify({ filters, rule }),
        }),
      );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function save() {
    if (!rule || !impact) return;
    setBusy(true);
    setError("");
    try {
      await api(base + "/rules", {
        method: "POST",
        body: JSON.stringify({
          filters,
          rule,
          expected_revision: impact.revision,
          request_key: requestKey,
        }),
      });
      setRule(null);
      onSaved(
        schedule
          ? "Data aplicada às sugestões. Nenhum lançamento foi criado."
          : undefined,
      );
    } catch (e) {
      setError((e as Error).message);
      if ((e as Error).message.includes("fluxo mudou")) {
        setImpact(null);
        setRequestKey(crypto.randomUUID());
      }
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      title={
        schedule ? "Definir Data em Lote" : "Revisar Premissas da Projeção"
      }
      busy={busy}
      onClose={() => setRule(null)}
    >
      <div className="cash-rule-editor">
        <p>
          {schedule ? (
            <>
              Programa as{" "}
              <strong>{selected.length} sugestões fora do fluxo</strong> dos
              filtros atuais, incluindo todas as páginas. Ajusta somente a
              projeção; não cria lançamentos ou altera movimentos bancários.
            </>
          ) : (
            <>
              Altera somente as <strong>estimativas</strong>. Títulos
              cadastrados e movimentos bancários permanecem preservados.
            </>
          )}
        </p>
        <details>
          <summary>
            {groups.length} grupo(s) selecionado(s) · conferir escopo
          </summary>
          <ul>
            {groups.map((p) => (
              <li key={p.key + p.period}>
                {p.category_name} → {p.subcategory_name} · {p.cost_center_name}{" "}
                · {p.account_name}
                {schedule && (
                  <>
                    {" "}
                    · {brazilDate(p.period)} ·{" "}
                    {brl(p.date_pending, p.direction)}
                  </>
                )}
              </li>
            ))}
          </ul>
        </details>
        {invalid && (
          <p className="error">
            O recorte mudou ou algum grupo não está disponível. Volte à agenda e
            selecione novamente.
          </p>
        )}
        {rule.operation === "RESET" && (
          <p className="cash-view-warning">
            Desfaz os ajustes manuais no período selecionado e retoma a sugestão
            original do Fin, conforme os padrões históricos.
          </p>
        )}
        <fieldset disabled={busy}>
          <div className="fields">
            {schedule ? (
              <label className="cash-wide">
                Data para as sugestões
                <input
                  type="date"
                  aria-label="Data única das sugestões"
                  min={
                    filters.start && filters.start > data.as_of
                      ? filters.start
                      : tomorrow(data.as_of)
                  }
                  max={data.end}
                  value={rule.scheduled_on ?? ""}
                  onChange={(e) =>
                    change({
                      scheduled_on: e.target.value,
                      from_on: e.target.value,
                      until_on: e.target.value,
                    })
                  }
                />
              </label>
            ) : (
              <>
                {" "}
                <div className="field cash-wide">
                  <label>Alteração</label>
                  <SearchSelect
                    ariaLabel="Alteração da projeção"
                    value={rule.operation}
                    onChange={(operation) => change({ operation, value: null })}
                    options={Object.entries(ruleLabels)
                      .filter(
                        ([key]) =>
                          key !== "FIXED" ||
                          groups.every((p) => p.direction === "DEBIT"),
                      )
                      .map(([value, label]) => ({ value, label }))}
                  />
                </div>
                <label>
                  A Partir de
                  <input
                    type="date"
                    value={rule.from_on}
                    min={tomorrow(data.as_of)}
                    max={data.end}
                    onChange={(e) => change({ from_on: e.target.value })}
                  />
                </label>
                <label>
                  Até
                  <input
                    type="date"
                    value={rule.until_on}
                    min={rule.from_on}
                    max={data.end}
                    onChange={(e) => change({ until_on: e.target.value })}
                  />
                </label>
              </>
            )}
            {rule.operation === "PERCENT" && (
              <label>
                Percentual (%)
                <input
                  aria-label="Percentual da projeção"
                  type="text"
                  inputMode="decimal"
                  step="0.01"
                  min="-100"
                  max="1000"
                  value={rule.value ?? ""}
                  onChange={(e) =>
                    change({ value: e.target.value.replace(",", ".") || null })
                  }
                />
                <small>
                  Negativo reduz; positivo acrescenta. Ex.: -10 para reduzir
                  10%.
                </small>
              </label>
            )}
            {(rule.operation === "AMOUNT" || rule.operation === "FIXED") && (
              <div className="field cash-wide">
                <label>Aplicar orçamento</label>
                <SearchSelect
                  ariaLabel="Aplicar orçamento"
                  value={rule.distribution ?? "per_group"}
                  onChange={(distribution) =>
                    change({
                      distribution: distribution as "total" | "per_group",
                    })
                  }
                  options={[
                    {
                      value: "total",
                      label: "Um valor total para os grupos selecionados",
                    },
                    {
                      value: "per_group",
                      label: "O mesmo valor para cada grupo",
                    },
                  ]}
                />
              </div>
            )}
            {(rule.operation === "AMOUNT" || rule.operation === "FIXED") && (
              <label>
                {rule.distribution === "total"
                  ? "Orçamento Mensal Total"
                  : "Orçamento Mensal por Grupo"}
                {rule.operation === "FIXED" ? " (opcional)" : ""}
                <MoneyInput
                  value={rule.value ?? ""}
                  direction={
                    groups.every((p) => p.direction === "DEBIT")
                      ? "DEBIT"
                      : undefined
                  }
                  onChange={(v) =>
                    change({ value: v ? moneyDecimal(v) : null })
                  }
                />
                <small>
                  {rule.operation === "FIXED"
                    ? "Em branco: usa a mediana histórica de cada grupo, sem tendência ou sazonalidade."
                    : rule.distribution === "total"
                      ? "Valor único consolidado, distribuído entre os grupos. Realizado e cadastro são abatidos uma única vez."
                      : "Cada grupo selecionado recebe este orçamento; realizado e cadastro são abatidos."}
                </small>
              </label>
            )}
            <label className="cash-wide">
              Motivo
              <textarea
                maxLength={1000}
                value={rule.reason}
                onChange={(e) => change({ reason: e.target.value })}
              />
            </label>
          </div>
        </fieldset>
        <p className="cash-view-warning">
          {schedule
            ? "A data vale apenas para as sugestões selecionadas. As demais previsões e os títulos cadastrados são preservados. Você pode desfazer pela opção Usar Projeção do Fin."
            : "Em parte de um mês, o ajuste segue as datas de realização da estimativa. Reduções não apagam compromissos já cadastrados."}
        </p>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        {impact && (
          <div className="cash-rule-impact">
            <h3>Impacto Antes de Confirmar</h3>
            {schedule && (
              <p>
                <strong>
                  {impact.scheduled_count} sugestões para{" "}
                  {brazilDate(rule.scheduled_on!)}
                </strong>{" "}
                · Receitas: {brl(impact.scheduled_credit ?? "0")} · Despesas:{" "}
                {brl(impact.scheduled_debit ?? "0", "DEBIT")}
              </p>
            )}
            <div className="cash-impact-cards">
              <div>
                <small>Entradas estimadas</small>
                <span>
                  {brl(impact.before_credit)} →{" "}
                  <strong>{brl(impact.after_credit)}</strong>
                </span>
              </div>
              <div>
                <small>Saídas estimadas</small>
                <span>
                  {brl(impact.before_debit, "DEBIT")} →{" "}
                  <strong>{brl(impact.after_debit, "DEBIT")}</strong>
                </span>
              </div>
              <div>
                <small>Saldo final</small>
                <span>
                  {impact.before_closing === null
                    ? "—"
                    : brl(impact.before_closing)}{" "}
                  →{" "}
                  <strong>
                    {impact.after_closing === null
                      ? "—"
                      : brl(impact.after_closing)}
                  </strong>
                </span>
              </div>
            </div>
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    {[
                      ["date", "Mês"],
                      ["after_credit", "Entradas Antes → Depois"],
                      ["after_debit", "Saídas Antes → Depois"],
                      ["after", "Saldo Antes → Depois"],
                    ].map(([field, label]) => (
                      <SortHeader
                        key={field}
                        field={field}
                        label={label}
                        order={sorting.order}
                        onChange={sorting.change}
                      />
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {months.map((m) => (
                    <tr key={m.date}>
                      <td>
                        {new Date(m.date + "T12:00:00").toLocaleDateString(
                          "pt-BR",
                          { month: "short", year: "numeric" },
                        )}
                      </td>
                      <td data-numeric>
                        {brl(m.before_credit)} → {brl(m.after_credit)}
                      </td>
                      <td data-numeric>
                        {brl(m.before_debit, "DEBIT")} →{" "}
                        {brl(m.after_debit, "DEBIT")}
                      </td>
                      <td data-numeric>
                        {m.before === null ? "—" : brl(m.before)} →{" "}
                        {m.after === null ? "—" : brl(m.after)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <small>
              Vigência: {brazilDate(rule.from_on)} a {brazilDate(rule.until_on)}
              . Usar Projeção do Fin recupera a sugestão original atual.
            </small>
          </div>
        )}
        <div className="actions">
          <button
            className="primary"
            disabled={busy || invalid || rule.reason.trim().length < 3}
            onClick={() => void (impact ? save() : preview())}
          >
            {busy
              ? "Calculando…"
              : impact
                ? "Confirmar Alteração"
                : "Ver Impacto"}
          </button>
          <button disabled={busy} onClick={() => setRule(null)}>
            Cancelar
          </button>
        </div>
      </div>
    </Modal>
  );
}
