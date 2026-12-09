import { ClearFiltersButton } from "./clear-filters";
import { WorkspaceTabStrip } from "./workspace-tabs";
import { FilterSelect } from "./filter-select";
import { useReportFullView } from "./report-full-view";
import { Fragment, useEffect, useRef, useState } from "react";
import {
  Sparkles,
  Eye,
  Plus,
  Minus,
  SlidersHorizontal,
  RotateCcw,
  Maximize2,
  Minimize2,
} from "lucide-react";
import { openCashRule } from "./cash-rule-editor";
import { api } from "./api";
import { Modal } from "./modal";
import { SearchSelect } from "./search-select";
import { ActionButton } from "./action-button";
import { askAssistant } from "./assistant";
import { SortHeader, useTableSort } from "./table-sort";
import { brl, brazilDate } from "./statement-import";
import type { Filters, Item, Report } from "./cash-flow-page";

// Currency aggregation uses integer cents, never floating point.
const cents = (v: string) => BigInt(v.replace(".", ""));
const money = (v: bigint, direction?: string) =>
  brl(
    `${v < 0n ? "-" : ""}${(v < 0n ? -v : v) / 100n}.${String((v < 0n ? -v : v) % 100n).padStart(2, "0")}`,
    direction,
  );
const normalized = (v: string) =>
  v
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
function bucket(day: string, mode: string) {
  if (mode === "monthly") return day.slice(0, 7);
  if (mode === "daily") return day;
  const d = new Date(day + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
}
const periodLabel = (day: string) =>
  day.length === 7
    ? new Date(day + "-01T12:00:00").toLocaleDateString("pt-BR", {
        month: "short",
        year: "numeric",
      })
    : brazilDate(day);

export function CashPreparation({
  data,
  filters,
  base,
  onSaved,
}: {
  data: Report;
  filters: Filters;
  base: string;
  onSaved: () => void;
}) {
  const [open, setOpen] = useState(false),
    [query, setQuery] = useState("");
  const [direction, setDirection] = useState("ALL");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [dates, setDates] = useState<Record<string, string>>({});
  const [day, setDay] = useState(""),
    [reason, setReason] = useState("");
  const [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const [page, setPage] = useState(1),
    [onlyPending, setOnlyPending] = useState(true);
  const [requestKey, setRequestKey] = useState("");
  const prepSort = useTableSort("date");
  const all = data.open_entries;
  useEffect(() => {
    const listener = (event: Event) => {
      const id = (event as CustomEvent<string>).detail;
      if (!all.some((i) => i.id === id)) return;
      setOpen(true);
      setDirection("ALL");
      setSelected(new Set([id]));
      setDates({});
      setQuery(all.find((i) => i.id === id)!.description);
      setOnlyPending(false);
      setReason("");
      setError("");
      setPage(1);
      setRequestKey(crypto.randomUUID());
    };
    window.addEventListener("finare:prepare-cash-date", listener);
    return () =>
      window.removeEventListener("finare:prepare-cash-date", listener);
  }, [all]);
  const visible = all
    .filter(
      (i) =>
        (direction === "ALL" || i.direction === direction) &&
        (!onlyPending || i.date <= data.as_of) &&
        normalized(
          [i.description, i.party_name, i.cost_center_name].join(" "),
        ).includes(normalized(query)),
    )
    .sort((a, b) => {
      const f = prepSort.order.field as keyof Item;
      const av = f === "date" ? dates[a.id] || a.date : a[f],
        bv = f === "date" ? dates[b.id] || b.date : b[f];
      const cmp =
        f === "amount"
          ? Number(cents(a.amount) - cents(b.amount))
          : String(av).localeCompare(String(bv), "pt-BR");
      return prepSort.order.direction === "desc" ? -cmp : cmp;
    });
  const total = (side: string) =>
    data.overdue
      .filter((i) => i.direction === side)
      .reduce((s, i) => s + cents(i.amount), 0n);
  async function save() {
    setBusy(true);
    setError("");
    try {
      await api(base + "/dates", {
        method: "POST",
        body: JSON.stringify({
          filters,
          reason,
          request_key: requestKey,
          rows: all
            .filter((i) => selected.has(i.id))
            .map((i) => ({
              id: i.id,
              revision: i.revision,
              expected_on: dates[i.id] || i.date,
            })),
        }),
      });
      setOpen(false);
      onSaved();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <div className={data.overdue.length ? "cash-overdue" : "cash-prepared"}>
        <div>
          <strong>
            {data.overdue.length
              ? `${data.overdue.length} títulos precisam de uma data prevista`
              : "Datas dos títulos preparadas"}
          </strong>
          <small>
            {data.overdue.length
              ? `A receber: ${money(total("CREDIT"))} · A pagar: ${money(total("DEBIT"), "DEBIT")}`
              : `${all.length} títulos em aberto · vencimentos originais preservados`}
          </small>
        </div>
        <button
          onClick={() => {
            setOpen(true);
            setSelected(new Set());
            setDirection("ALL");
            setDates({});
            setError("");
            setReason("");
            setPage(1);
            setRequestKey(crypto.randomUUID());
          }}
        >
          Preparar Datas
        </button>
      </div>
      {open && (
        <Modal
          title="Preparar Datas do Fluxo"
          busy={busy}
          onClose={() => setOpen(false)}
        >
          <p>
            Defina quando espera receber ou pagar. Isso não altera o vencimento
            nem dá baixa. Títulos além do horizonte continuam em aberto.
          </p>
          <div className="cash-prep-controls">
            <label>
              Pesquisar
              <input
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setPage(1);
                }}
                placeholder="Cliente, descrição ou centro de custos"
              />
            </label>
            <label className="cash-prep-direction">
              Natureza
              <FilterSelect
                ariaLabel="Natureza dos títulos"
                value={direction}
                options={[
                  { value: "ALL", label: "Créditos e débitos" },
                  { value: "CREDIT", label: "Créditos" },
                  { value: "DEBIT", label: "Débitos" },
                ]}
                onChange={(value) => {
                  setDirection(value);
                  setSelected(new Set());
                  setPage(1);
                }}
              />
            </label>
            <label>
              <input
                type="checkbox"
                checked={onlyPending}
                onChange={(e) => {
                  setOnlyPending(e.target.checked);
                  setPage(1);
                }}
              />{" "}
              Somente datas pendentes
            </label>
            <ClearFiltersButton
              onClick={() => {
                setQuery("");
                setDirection("ALL");
                setOnlyPending(true);
                setPage(1);
                setSelected(new Set());
              }}
            />
          </div>
          <div className="cash-bulk">
            <label>
              Data para os selecionados
              <input
                type="date"
                value={day}
                min={new Date(
                  new Date(data.as_of + "T12:00:00Z").getTime() + 86400000,
                )
                  .toISOString()
                  .slice(0, 10)}
                onChange={(e) => setDay(e.target.value)}
              />
            </label>
            <button
              disabled={!selected.size || !day}
              onClick={() =>
                setDates((old) => ({
                  ...old,
                  ...Object.fromEntries([...selected].map((id) => [id, day])),
                }))
              }
            >
              Aplicar a {selected.size} títulos
            </button>
          </div>
          <div className="table-scroll">
            <table className="cash-prep-table">
              <thead>
                <tr>
                  <th>
                    <input
                      type="checkbox"
                      aria-label="Selecionar todos os títulos filtrados"
                      checked={
                        visible.length > 0 &&
                        visible.every((i) => selected.has(i.id))
                      }
                      onChange={(e) =>
                        setSelected((old) => {
                          const next = new Set(old);
                          visible.forEach((i) =>
                            e.target.checked
                              ? next.add(i.id)
                              : next.delete(i.id),
                          );
                          return next;
                        })
                      }
                    />
                  </th>
                  {[
                    ["description", "Título"],
                    ["cost_center_name", "Centro de Custos"],
                    ["due_on", "Vencimento"],
                    ["amount", "Em Aberto"],
                    ["date", "Data Prevista"],
                  ].map(([field, label]) => (
                    <SortHeader
                      key={field}
                      field={field}
                      label={label}
                      order={prepSort.order}
                      onChange={(f) => {
                        prepSort.change(f);
                        setPage(1);
                      }}
                    />
                  ))}
                </tr>
              </thead>
              <tbody>
                {visible.slice((page - 1) * 100, page * 100).map((i) => (
                  <tr key={i.id}>
                    <td>
                      <input
                        aria-label={"Selecionar " + i.description}
                        type="checkbox"
                        checked={selected.has(i.id)}
                        onChange={(e) =>
                          setSelected((old) => {
                            const next = new Set(old);
                            e.target.checked
                              ? next.add(i.id)
                              : next.delete(i.id);
                            return next;
                          })
                        }
                      />
                    </td>
                    <td>
                      <strong>{i.description}</strong>
                      <small>
                        {i.direction === "CREDIT" ? "A receber" : "A pagar"} ·{" "}
                        {i.cost_center_name}
                      </small>
                    </td>
                    <td>{i.cost_center_name}</td>
                    <td>{brazilDate(i.due_on!)}</td>
                    <td
                      data-numeric
                      className={
                        i.direction === "CREDIT"
                          ? "amount-credit"
                          : "amount-debit"
                      }
                    >
                      {brl(i.amount, i.direction)}
                    </td>
                    <td>
                      <input
                        aria-label={"Data prevista de " + i.description}
                        type="date"
                        value={
                          dates[i.id] || (i.date > data.as_of ? i.date : "")
                        }
                        onChange={(e) => {
                          setDates((old) => ({
                            ...old,
                            [i.id]: e.target.value,
                          }));
                          setSelected((old) => new Set([...old, i.id]));
                        }}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {!visible.length && (
            <p className="empty">Nenhum título nesta seleção.</p>
          )}
          {visible.length > 100 && (
            <div className="actions">
              <button
                disabled={page === 1}
                onClick={() => setPage((v) => v - 1)}
              >
                Anterior
              </button>
              <span>
                {page} · {visible.length} títulos
              </span>
              <button
                disabled={page * 100 >= visible.length}
                onClick={() => setPage((v) => v + 1)}
              >
                Próxima
              </button>
            </div>
          )}
          <label>
            Motivo da programação
            <input
              value={reason}
              maxLength={1000}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Ex.: previsão de recebimento confirmada"
            />
          </label>
          {error && (
            <p role="alert" className="error">
              {error}
            </p>
          )}
          <div className="actions">
            <button
              className="primary"
              disabled={
                busy ||
                !selected.size ||
                reason.trim().length < 3 ||
                all.some(
                  (i) =>
                    selected.has(i.id) && (dates[i.id] || i.date) <= data.as_of,
                )
              }
              onClick={() => void save()}
            >
              {busy ? "Salvando…" : `Confirmar ${selected.size} datas`}
            </button>
            <button disabled={busy} onClick={() => setOpen(false)}>
              Voltar à Prévia
            </button>
          </div>
        </Modal>
      )}
    </>
  );
}

type Node = {
  key: string;
  label: string;
  items: Item[];
  children: Node[];
  focus: Filters;
};
export function CashAgenda({
  data,
  filters,
  onDetail,
}: {
  data: Report;
  filters: Filters;
  onDetail: (title: string, items: Item[]) => void;
}) {
  const agendaRef = useRef<HTMLElement>(null);
  const [fullView, setFullView] = useState(false);
  useReportFullView(
    agendaRef,
    fullView,
    setFullView,
    "cash-agenda-expanded",
    ".cash-agenda-view-toggle button",
  );
  const [mode, setMode] = useState("monthly"),
    [group, setGroup] = useState("category"),
    [origin, setOrigin] = useState("");
  const [expanded, setExpanded] = useState<Set<string>>(
    new Set(["CREDIT", "DEBIT"]),
  );
  const [query, setQuery] = useState("");
  const sorting = useTableSort("label");
  const monthSort = useTableSort("date");
  const [limit, setLimit] = useState(500);
  const items = data.items.filter(
    (i) =>
      i.date > data.as_of &&
      (!origin || i.layer === origin) &&
      normalized(
        [
          i.description,
          i.category_name,
          i.subcategory_name,
          i.cost_center_name,
          i.party_name,
        ].join(" "),
      ).includes(normalized(query)),
  );
  const periods = [
    ...new Set(
      data.daily
        .filter((r) => r.date > data.as_of)
        .map((r) => bucket(r.date, mode)),
    ),
  ];
  const dimensions =
    group === "center"
      ? ["cost_center_name", "category_name", "subcategory_name"]
      : ["category_name", "subcategory_name", "cost_center_name"];
  function build(
    rows: Item[],
    depth: number,
    parent: string,
    focus: Filters,
  ): Node[] {
    if (depth === dimensions.length)
      return rows.map((i) => ({
        key: parent + "/" + i.id,
        label: i.description,
        items: [i],
        children: [],
        focus: { ...focus, focus_key: i.pattern_key },
      }));
    const field = dimensions[depth] as keyof Item;
    return [...new Set(rows.map((i) => String(i[field])))]
      .sort((a, b) => a.localeCompare(b, "pt-BR"))
      .map((label) => {
        const children = rows.filter((i) => i[field] === label),
          key = parent + "/" + label;
        const scope = {
          ...focus,
          [field === "category_name"
            ? "focus_category"
            : field === "subcategory_name"
              ? "focus_subcategory"
              : "focus_center"]: label,
        };
        return {
          key,
          label,
          items: children,
          children: build(children, depth + 1, key, scope),
          focus: scope,
        };
      });
  }
  const roots = ["CREDIT", "DEBIT"].map((side) => {
    const rows = items.filter((i) => i.direction === side);
    return {
      key: side,
      label: side === "CREDIT" ? "Receitas" : "Despesas",
      items: rows,
      children: build(rows, 0, side, { focus_direction: side }),
      focus: { focus_direction: side },
    } as Node;
  });
  const sum = (rows: Item[], period?: string, layer?: string) =>
    rows
      .filter(
        (i) =>
          (!period || bucket(i.date, mode) === period) &&
          (!layer || i.layer === layer),
      )
      .reduce((s, i) => s + cents(i.amount), 0n);
  const originalSum = (rows: Item[], period?: string) =>
    rows
      .filter(
        (i) =>
          i.layer === "forecast" &&
          (!period || bucket(i.date, mode) === period),
      )
      .reduce((s, i) => s + cents(i.original_amount ?? i.amount), 0n);
  const net = (rows: Item[], p?: string) =>
    sum(
      rows.filter((i) => i.direction === "CREDIT"),
      p,
    ) -
    sum(
      rows.filter((i) => i.direction === "DEBIT"),
      p,
    );
  function ask(node: Node) {
    askAssistant({
      label: node.label + " · Agenda de Caixa",
      cash_flow: { ...filters, ...node.focus },
    });
  }
  function order(nodes: Node[]) {
    const f = sorting.order.field;
    nodes.sort((a, b) => {
      const cmp =
        f === "label"
          ? a.label.localeCompare(b.label, "pt-BR")
          : Number(
              sum(a.items, f === "total" ? undefined : f) -
                sum(b.items, f === "total" ? undefined : f),
            );
      return sorting.order.direction === "desc" ? -cmp : cmp;
    });
    nodes.forEach((n) => order(n.children));
  }
  roots.forEach((n) => order(n.children));
  let shown = 0;
  function row(node: Node, depth: number): React.ReactNode {
    if (shown++ >= limit) return null;
    const reg = sum(node.items, undefined, "registered"),
      fin = sum(node.items, undefined, "forecast");
    const keys = [
      ...new Set(
        node.items
          .map((i) => i.pattern_key)
          .filter((k): k is string => Boolean(k)),
      ),
    ];
    const manual = node.items.some((i) => i.manual),
      excluded =
        node.items.length > 0 && node.items.every((i) => i.excluded_by_user);
    return (
      <Fragment key={node.key}>
        <tr
          className={
            (depth === 0 ? "cash-root " : "") +
            (excluded
              ? "cash-user-excluded"
              : manual
                ? "cash-user-revised"
                : "")
          }
        >
          <th scope="row">
            <div
              className="cash-tree-label"
              style={{ paddingLeft: depth * 16 }}
            >
              {node.children.length > 0 ? (
                <button
                  className="cash-tree-toggle"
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
                <span className="cash-tree-spacer" />
              )}
              <span>
                {node.label}
                {!node.children.length && node.items.length > 0 && (
                  <small>
                    {brazilDate(node.items[0].date)} ·{" "}
                    {node.items[0].cost_center_name}
                  </small>
                )}
              </span>
            </div>
          </th>
          <td className="cash-source">
            {reg > 0n && (
              <span className="cash-tag registered">Cadastrado</span>
            )}
            {fin > 0n && !manual && (
              <span className="cash-tag forecast">Estimativa Fin</span>
            )}
            {manual && (
              <span
                className={"cash-tag " + (excluded ? "excluded" : "revised")}
              >
                {excluded ? "Desconsiderada" : "Revisada pelo Usuário"}
              </span>
            )}
          </td>
          {periods.map((p) => (
            <td
              data-numeric
              key={p}
              className={
                node.items
                  .filter((i) => bucket(i.date, mode) === p)
                  .some((i) => i.manual)
                  ? node.items
                      .filter((i) => bucket(i.date, mode) === p)
                      .every((i) => i.excluded_by_user)
                    ? "cash-user-excluded"
                    : "cash-user-revised"
                  : ""
              }
            >
              <button
                className="cash-cell"
                disabled={!sum(node.items, p) && !originalSum(node.items, p)}
                onClick={() =>
                  onDetail(
                    node.label + " · " + periodLabel(p),
                    node.items.filter((i) => bucket(i.date, mode) === p),
                  )
                }
              >
                {sum(node.items, p) || originalSum(node.items, p)
                  ? money(sum(node.items, p), node.focus.focus_direction)
                  : "—"}
                {manual &&
                  originalSum(node.items, p) !==
                    sum(
                      node.items.filter((i) => i.layer === "forecast"),
                      p,
                    ) && (
                    <small
                      className={
                        node.items
                          .filter(
                            (i) =>
                              i.layer === "forecast" &&
                              bucket(i.date, mode) === p,
                          )
                          .every((i) => i.excluded_by_user)
                          ? "cash-original cash-original-excluded"
                          : "cash-original"
                      }
                      title="Previsão original do Fin antes da revisão do usuário"
                    >
                      Fin:{" "}
                      {money(
                        originalSum(node.items, p),
                        node.focus.focus_direction,
                      )}
                    </small>
                  )}
              </button>
            </td>
          ))}
          <td data-numeric>
            <strong>
              {money(sum(node.items), node.focus.focus_direction)}
            </strong>
          </td>
          <td className="actions">
            <ActionButton
              label={"Ver composição de " + node.label}
              icon={Eye}
              onClick={() => onDetail(node.label, node.items)}
            />
            <ActionButton
              label={"Questionar Fin sobre " + node.label}
              icon={Sparkles}
              onClick={() => ask(node)}
            />
            <ActionButton
              label={"Revisar projeção de " + node.label}
              icon={SlidersHorizontal}
              disabled={!keys.length}
              onClick={() => openCashRule(keys)}
            />
            {manual && (
              <ActionButton
                label={"Restaurar previsão de " + node.label}
                icon={RotateCcw}
                onClick={() =>
                  openCashRule(keys, {
                    operation: "RESET",
                    reason: "Restaurar previsão original do Fin",
                  })
                }
              />
            )}
          </td>
        </tr>
        {expanded.has(node.key) &&
          node.children.map((child) => row(child, depth + 1))}
      </Fragment>
    );
  }
  const allKeys = (nodes: Node[]): string[] =>
    nodes.flatMap((n) => [n.key, ...allKeys(n.children)]);
  const selectedDaily = data.daily.filter((r) => r.date > data.as_of);
  const months = [...data.monthly].sort((a, b) => {
    const f = monthSort.order.field as keyof typeof a;
    const av = a[f],
      bv = b[f];
    const cmp = ["minimum", "maximum", "balance"].includes(f)
      ? Number(av ?? 0) - Number(bv ?? 0)
      : String(av).localeCompare(String(bv));
    return monthSort.order.direction === "desc" ? -cmp : cmp;
  });
  return (
    <>
      <section
        ref={agendaRef}
        className={
          "panel listing cash-agenda" + (fullView ? " is-full-view" : "")
        }
        aria-label={
          fullView ? "Agenda de Caixa em Tela Inteira" : "Agenda de Caixa"
        }
      >
        <div className="cash-section-heading">
          {fullView && <WorkspaceTabStrip compact />}
          <div>
            <div className="cash-agenda-title">
              <span className="cash-agenda-view-toggle">
                <ActionButton
                  label={
                    fullView
                      ? "Sair da Tela Inteira da Agenda"
                      : "Expandir Agenda para Tela Inteira"
                  }
                  icon={fullView ? Minimize2 : Maximize2}
                  onClick={() => setFullView((v) => !v)}
                />
              </span>
              <h2>Agenda de Caixa</h2>
            </div>
            <small>
              Âmbar: cadastrado · Azul: Fin original · Roxo: revisão do usuário
              · Cinza: desconsiderada
            </small>
            <small className="cash-range-note">
              Período: {brazilDate(data.start)} a {brazilDate(data.end)}. Meses
              incompletos exibem somente as datas deste intervalo.
            </small>
          </div>
          <div className="actions">
            <ActionButton
              label="Expandir toda a agenda"
              icon={Plus}
              onClick={() => setExpanded(new Set(allKeys(roots)))}
            />
            <ActionButton
              label="Recolher toda a agenda"
              icon={Minus}
              onClick={() => setExpanded(new Set())}
            />
          </div>
        </div>
        <div className="cash-agenda-controls">
          <input
            aria-label="Pesquisar agenda"
            placeholder="Pesquisar classificação, centro ou lançamento…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <SearchSelect
            ariaLabel="Agrupar agenda"
            value={group}
            onChange={setGroup}
            options={[
              { value: "category", label: "Classificação primeiro" },
              { value: "center", label: "Centro de Custos primeiro" },
            ]}
          />
          <FilterSelect
            ariaLabel="Origem da previsão"
            value={origin}
            onChange={setOrigin}
            options={[
              { value: "", label: "Cadastrados + Fin" },
              { value: "registered", label: "Somente cadastrados" },
              { value: "forecast", label: "Somente estimativas Fin" },
            ]}
          />
          <SearchSelect
            ariaLabel="Agrupar fluxo"
            value={mode}
            onChange={setMode}
            options={[
              { value: "daily", label: "Diário" },
              { value: "weekly", label: "Semanal" },
              { value: "monthly", label: "Mensal" },
            ]}
          />
        </div>
        <div className="filter-reset-row">
          <ClearFiltersButton
            onClick={() => {
              setQuery("");
              setOrigin("");
              setGroup("category");
              setMode("monthly");
              setLimit(500);
            }}
          />
        </div>
        {(origin || query) && (
          <p className="cash-view-warning">
            Recorte de visualização. O saldo e o resumo mensal abaixo consideram
            a agenda completa.
          </p>
        )}
        <div className="table-scroll">
          <table className="cash-pivot">
            <thead>
              <tr>
                <SortHeader
                  field="label"
                  label="Receitas / Despesas"
                  order={sorting.order}
                  onChange={sorting.change}
                />
                <th>Origem</th>
                {periods.map((p) => (
                  <SortHeader
                    key={p}
                    field={p}
                    label={
                      (mode === "weekly" ? "Semana de " : "") + periodLabel(p)
                    }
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
                <th>Ações</th>
              </tr>
            </thead>
            <tbody>
              {roots.map((n) => (
                <FragmentRow key={n.key}>{row(n, 0)}</FragmentRow>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <th colSpan={2}>Resultado do Recorte</th>
                {periods.map((p) => (
                  <td
                    data-numeric
                    key={p}
                    className={
                      net(items, p) < 0n ? "amount-debit" : "amount-credit"
                    }
                  >
                    {money(net(items, p))}
                  </td>
                ))}
                <td data-numeric>{money(net(items))}</td>
                <td />
              </tr>
              <tr>
                <th colSpan={2}>Saldo Projetado · Agenda Completa</th>
                {periods.map((p) => {
                  const lines = selectedDaily.filter(
                    (r) => bucket(r.date, mode) === p,
                  );
                  const value = lines[lines.length - 1]?.balance;
                  return (
                    <td
                      data-numeric
                      key={p}
                      className={Number(value) < 0 ? "amount-debit" : ""}
                    >
                      {value == null ? "—" : brl(value)}
                    </td>
                  );
                })}
                <td data-numeric>
                  {data.closing === null ? "—" : brl(data.closing)}
                </td>
                <td />
              </tr>
            </tfoot>
          </table>
        </div>
        {shown > limit && (
          <div className="actions">
            <span>
              Mostrando {limit} linhas expandidas. Totais incluem todos os
              registros.
            </span>
            <button onClick={() => setLimit((v) => v + 500)}>
              Mostrar mais linhas
            </button>
          </div>
        )}
        {!items.length && (
          <p className="empty">
            Nenhuma previsão nesta seleção. Confira a preparação e as sugestões
            do Fin.
          </p>
        )}
      </section>
      <details className="panel listing cash-accordion cash-monthly">
        <summary>
          Resumo Mensal{data.incomplete ? " · Prévia" : ""}
          <span className="cash-summary-count">{months.length} meses</span>
        </summary>
        <p className="cash-summary-intro">
          Menor posição, maior posição e saldo ao final de cada período
          projetado.
        </p>
        <div className="table-scroll">
          <table className="cash-monthly-table">
            <thead>
              <tr>
                {[
                  ["date", "Período"],
                  ["minimum", "Menor Saldo"],
                  ["maximum", "Maior Saldo"],
                  ["balance", "Saldo Final Previsto"],
                ].map(([field, label]) => (
                  <SortHeader
                    key={field}
                    field={field}
                    label={label}
                    order={monthSort.order}
                    onChange={monthSort.change}
                  />
                ))}
              </tr>
            </thead>
            <tbody>
              {months.map((m) => {
                const days = data.daily.filter(
                  (d) => d.date.slice(0, 7) === m.date.slice(0, 7),
                );
                const first = days[0],
                  last = days[days.length - 1];
                const endOfMonth = new Date(
                  Number(m.date.slice(0, 4)),
                  Number(m.date.slice(5, 7)),
                  0,
                ).getDate();
                const partial = Boolean(
                  first &&
                    (Number(first.date.slice(8)) > 1 ||
                      Number(last.date.slice(8)) < endOfMonth),
                );
                const opening =
                  first?.balance === null || !first
                    ? null
                    : cents(first.balance) -
                      (first.date > data.as_of
                        ? cents(first.registered_credit) +
                          cents(first.forecast_credit) -
                          cents(first.registered_debit) -
                          cents(first.forecast_debit)
                        : 0n);
                const delta =
                  opening === null || m.balance === null
                    ? null
                    : cents(m.balance) - opening;
                return (
                  <tr
                    key={m.date}
                    className={
                      Number(m.minimum) < 0 ? "cash-month-deficit" : ""
                    }
                  >
                    <td>
                      <strong className="cash-month-name">
                        {new Date(m.date + "T12:00:00").toLocaleDateString(
                          "pt-BR",
                          { month: "short", year: "numeric" },
                        )}
                      </strong>
                      <small>
                        {partial && (
                          <span className="cash-partial-label">Parcial</span>
                        )}
                        {first && last
                          ? `${brazilDate(first.date).slice(0, 5)} a ${brazilDate(last.date).slice(0, 5)}`
                          : "Sem posição"}
                      </small>
                    </td>
                    <td data-numeric>
                      <strong
                        className={Number(m.minimum) < 0 ? "amount-debit" : ""}
                      >
                        {m.minimum === null || m.minimum === undefined
                          ? "—"
                          : brl(m.minimum)}
                      </strong>
                      <small>
                        {m.minimum_on
                          ? `em ${brazilDate(m.minimum_on)}`
                          : "Sem posição"}
                        {Number(m.minimum) < 0 && (
                          <span className="cash-deficit-label">
                            Falta de caixa
                          </span>
                        )}
                      </small>
                    </td>
                    <td data-numeric>
                      <strong>
                        {m.maximum === null || m.maximum === undefined
                          ? "—"
                          : brl(m.maximum)}
                      </strong>
                      <small>
                        {m.maximum_on
                          ? `em ${brazilDate(m.maximum_on)}`
                          : "Sem posição"}
                      </small>
                    </td>
                    <td
                      data-numeric
                      className={
                        "cash-month-close " +
                        (Number(m.balance) < 0 ? "is-negative" : "")
                      }
                    >
                      <strong>
                        {m.balance === null ? "—" : brl(m.balance)}
                      </strong>
                      <small
                        className={
                          delta !== null && delta < 0n
                            ? "amount-debit"
                            : delta !== null && delta > 0n
                              ? "amount-credit"
                              : ""
                        }
                      >
                        {delta === null
                          ? "Sem saldo de referência"
                          : `${delta > 0n ? "+ " : ""}${money(delta)} no período`}
                      </small>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </details>
    </>
  );
}
function FragmentRow({ children }: { children: React.ReactNode }) {
  return <>{children}</>;
}
