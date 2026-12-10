import {
  useWorkspace,
  useWorkspacePane,
  useWorkspaceRefresh,
} from "./workspace-tabs";
import { useEffect, useState } from "react";
import { api } from "./api";
import { Modal } from "./modal";
import { SearchSelect } from "./search-select";
import {
  PlanningHeader,
  emptyPlanningFilters,
  type PlanningOverview,
} from "./planning-header";
import { planningPreset } from "./planning-period-model";
import { brl, brazilDate } from "./statement-import";
import type { RecordData } from "./catalogs";
import { categoryNature } from "./movement-nature";
import { SortHeader, useTableSort } from "./table-sort";
import { MoneyInput, moneyDecimal } from "./money-input";
import {
  Pencil,
  ExternalLink,
  ListChecks,
  Ban,
  Trash2,
  Unlink,
  NotebookPen,
  FileX2,
  RotateCcw,
  Eye,
} from "lucide-react";
import { ActionButton } from "./action-button";
import "./planning.css";
import { CollectionDiary } from "./collection-diary";
import { usePlanningSelection } from "./planning-selection";

export type PlannedEntry = {
  id: string;
  description: string;
  due_on: string;
  revised_on: string | null;
  expected_on: string;
  follow_up_count: number;
  direction: "CREDIT" | "DEBIT";
  expected_amount: string;
  estimated_value: boolean;
  loss_amount: string;
  loss_reason: string | null;
  loss_on: string | null;
  paid: string;
  outstanding: string;
  difference: string;
  state: string;
  situation: string;
  discount: string;
  surcharge: string;
  version: number;
  party_name: string | null;
  occurrence: number;
  occurrences: number;
  category_id: string;
  subcategory_id: string;
  cost_center_id: string | null;
  cost_center_group_id: string | null;
  cost_center_group_name: string | null;
  effective_group_id: string | null;
  party_id: string | null;
  account_id: string | null;
  notes: string | null;
  can_delete: boolean;
  import_source?: string | null;
  import_status?: string | null;
};
const labels: Record<string, string> = {
  upcoming: "A vencer",
  overdue: "Vencido",
  paid: "Baixado",
  cancelled: "Cancelado",
  loss: "Perda",
};
type Draft = Record<string, string>;
function lastDueDate(draft: Draft) {
  const count = Number(draft.occurrences);
  if (!draft.due_on || !Number.isInteger(count) || count < 1 || count > 120)
    return "";
  const first = new Date(draft.due_on + "T12:00:00Z");
  if (Number.isNaN(first.getTime())) return "";
  if (draft.frequency === "WEEKLY")
    first.setUTCDate(first.getUTCDate() + 7 * (count - 1));
  else if (draft.frequency !== "ONCE") {
    const day = first.getUTCDate();
    first.setUTCDate(1);
    first.setUTCMonth(
      first.getUTCMonth() +
        (count - 1) * (draft.frequency === "MONTHLY" ? 1 : 12),
    );
    const end = new Date(
      Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0),
    );
    first.setUTCDate(Math.min(day, end.getUTCDate()));
  }
  return first.toISOString().slice(0, 10);
}
const blank = (direction: string): Draft => ({
  description: "",
  due_on: new Date().toLocaleDateString("sv-SE"),
  direction,
  expected_amount: "",
  estimated_value: "false",
  account_id: "",
  category_id: "",
  subcategory_id: "",
  cost_center_id: "",
  cost_center_group_id: "",
  party_id: "",
  notes: "",
  frequency: "ONCE",
  occurrences: "1",
});
export function PlanningPage({
  organizationId,
  initialEntry,
  editorOnly = false,
}: {
  organizationId: string;
  initialEntry?: PlannedEntry;
  editorOnly?: boolean;
}) {
  const base = "/organizations/" + organizationId;
  const workspace = useWorkspace(),
    pane = useWorkspacePane();
  const [recordReload, setRecordReload] = useState(0);
  useEffect(() => {
    if (!initialEntry) return;
    const controller = new AbortController();
    api<{ rows: PlannedEntry[] }>(
      base + "/planned-entries?state=all&entry_id=" + initialEntry.id,
      { signal: controller.signal },
    )
      .then((result) => {
        if (controller.signal.aborted) return;
        const row = result.rows[0];
        if (!row)
          throw new Error("Lançamento não está disponível nesta organização.");
        if (["open", "partial"].includes(row.state)) start(row.direction, row);
        else void showDetail(row);
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError((e as Error).message);
      });
    return () => controller.abort();
  }, [base, initialEntry?.id, recordReload]);
  function openRecord(row: PlannedEntry) {
    workspace?.openRecord({
      kind: "planned",
      id: row.id,
      label: `${row.description} · ${brazilDate(row.due_on)} · ${brl(row.expected_amount, row.direction)}`,
      data: row,
    });
  }
  const [rows, setRows] = useState<PlannedEntry[]>([]);
  const [total, setTotal] = useState(0);
  const [overview, setOverview] = useState<PlanningOverview>({});
  const [period, setPeriod] = useState(() => planningPreset("month"));
  const [filters, setFilters] = useState(emptyPlanningFilters);
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState("");
  const [state, setState] = useState("active");
  const [direction, setDirection] = useState("");
  const [page, setPage] = useState(1);
  const sorting = useTableSort("due_on");
  const [refresh, setRefresh] = useState(0);
  useWorkspaceRefresh(() => setRefresh((v) => v + 1));
  useEffect(() => {
    const changed = () => setRefresh((v) => v + 1);
    window.addEventListener("finare:planning-changed", changed);
    return () => window.removeEventListener("finare:planning-changed", changed);
  }, []);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [catalogs, setCatalogs] = useState<Record<string, RecordData[]>>({});
  const [form, setForm] = useState(false);
  const [diary, setDiary] = useState<PlannedEntry | null>(null);
  const [editing, setEditing] = useState<PlannedEntry | null>(null);
  const [draft, setDraft] = useState<Draft>(blank("DEBIT"));
  const [requestKey, setRequestKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState("");
  const [lossTarget, setLossTarget] = useState<PlannedEntry | null>(null);
  const [lossMode, setLossMode] = useState<"declare" | "reopen" | "view">(
    "declare",
  );
  const [lossReason, setLossReason] = useState("");
  const [lossScope, setLossScope] = useState<"current" | "following" | "">("");
  const [lossPreview, setLossPreview] = useState<{
    count: number;
    skipped: number;
    revision: string;
    amount: string;
    first_due_on: string;
    last_due_on: string;
  } | null>(null);
  const [pendingEdit, setPendingEdit] = useState<Record<
    string,
    unknown
  > | null>(null);
  const [editScope, setEditScope] = useState<"current" | "following" | null>(
    null,
  );
  const [editPreview, setEditPreview] = useState<{
    count: number;
    blocked: number;
    revision: string;
    changed_fields: string[];
    first_due_on: string;
    last_due_on: string;
  } | null>(null);
  const [cancelling, setCancelling] = useState<PlannedEntry | null>(null);
  const [excluding, setExcluding] = useState<PlannedEntry | null>(null);
  const [exclusionScope, setExclusionScope] = useState("current");
  const [exclusionPreview, setExclusionPreview] = useState<{
    count: number;
    blocked: number;
    revision: string;
    version: number;
    description: string;
    total_expected: string;
    first_due_on: string;
    last_due_on: string;
  } | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [detail, setDetail] = useState<PlannedEntry | null>(null);
  const [settlements, setSettlements] = useState<
    {
      id: string;
      transaction_id: string;
      historical?: boolean;
      amount: string;
      posted_on: string;
      raw_description: string;
      reversed: boolean;
      active_links: number;
      account_label: string;
      discount: string;
      surcharge: string;
    }[]
  >([]);
  useEffect(() => {
    if (!excluding) return;
    const controller = new AbortController();
    setExclusionPreview(null);
    setPreviewLoading(true);
    setFormError("");
    api<NonNullable<typeof exclusionPreview>>(
      base +
        "/planned-entries/" +
        excluding.id +
        "/exclusion-preview?scope=" +
        exclusionScope,
      { signal: controller.signal },
    )
      .then(setExclusionPreview)
      .catch((error) => {
        if (!controller.signal.aborted) setFormError(error.message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setPreviewLoading(false);
      });
    return () => controller.abort();
  }, [base, excluding, exclusionScope]);
  useEffect(() => {
    if (!form || !catalogs.categories) return;
    setDraft((previous) => {
      if (
        previous.category_id &&
        !catalogs.categories.some(
          (row) =>
            row.active &&
            row.id === previous.category_id &&
            row.kind === categoryNature(previous.direction),
        )
      )
        return { ...previous, category_id: "", subcategory_id: "" };
      return previous;
    });
  }, [form, draft.direction, catalogs]);
  useEffect(() => {
    const timer = setTimeout(() => {
      setSearch(query);
      setPage(1);
    }, 250);
    return () => clearTimeout(timer);
  }, [query]);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError("");
    const params = new URLSearchParams({
      query: search,
      state,
      page: String(page),
      sort_by: sorting.order.field,
      sort_order: sorting.order.direction,
    });
    if (direction) params.set("direction", direction);
    if (period.start) params.set("start", period.start);
    if (period.end) params.set("end", period.end);
    Object.entries(filters).forEach(([key, value]) => {
      if (value) params.set(key, value);
    });
    api<{ rows: PlannedEntry[]; total: number; overview: PlanningOverview }>(
      base + "/planned-entries?" + params,
      { signal: controller.signal },
    )
      .then((data) => {
        setRows(data.rows);
        setTotal(data.total);
        setOverview(data.overview);
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [
    base,
    search,
    state,
    direction,
    page,
    refresh,
    sorting.order,
    period,
    filters,
  ]);
  useEffect(() => {
    const controller = new AbortController();
    Promise.all(
      [
        "bank-accounts",
        "categories",
        "subcategories",
        "cost-centers",
        "cost-center-groups",
        "parties",
      ].map(
        async (key) =>
          [
            key,
            await api<RecordData[]>(base + "/" + key, {
              signal: controller.signal,
            }),
          ] as const,
      ),
    )
      .then((items) => setCatalogs(Object.fromEntries(items)))
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message);
      });
    return () => controller.abort();
  }, [base, refresh]);
  function options(key: string) {
    return (catalogs[key] ?? [])
      .filter(
        (row) =>
          row.active &&
          (key !== "cost-centers" ||
            !draft.cost_center_group_id ||
            row.cost_center_group_id === draft.cost_center_group_id) &&
          (key !== "categories" ||
            row.kind === categoryNature(draft.direction)),
      )
      .map((row) => ({
        value: row.id,
        label: String(row.display_name ?? row.label ?? row.name),
      }));
  }
  function update(key: string, value: string) {
    setDraft((old) => ({
      ...old,
      [key]: value,
      ...(key === "cost_center_id" && value
        ? {
            cost_center_group_id: String(
              (catalogs["cost-centers"] ?? []).find((c) => c.id === value)
                ?.cost_center_group_id ?? "",
            ),
          }
        : {}),
      ...(key === "cost_center_group_id" ? { cost_center_id: "" } : {}),
      ...(key === "category_id" ? { subcategory_id: "" } : {}),
      ...(key === "frequency" && value === "ONCE" ? { occurrences: "1" } : {}),
      ...(key === "frequency" && value !== "ONCE" && old.occurrences === "1"
        ? { occurrences: "2" }
        : {}),
    }));
  }
  function start(direction: string, record: PlannedEntry | null = null) {
    setEditing(record);
    setDraft(
      record
        ? {
            ...blank(record.direction),
            ...Object.fromEntries(
              Object.entries(record).map(([key, value]) => [
                key,
                String(value ?? ""),
              ]),
            ),
            cost_center_group_id: record.effective_group_id ?? "",
          }
        : blank(direction),
    );
    setRequestKey(crypto.randomUUID());
    setFormError("");
    setForm(true);
  }
  async function save() {
    if (busy) return;
    setBusy(true);
    setFormError("");
    try {
      const { frequency, occurrences, ...fields } = draft;
      const payload = {
        ...Object.fromEntries(
          Object.entries(fields)
            .filter(([key]) =>
              [
                "description",
                "due_on",
                "direction",
                "expected_amount",
                "estimated_value",
                "account_id",
                "category_id",
                "subcategory_id",
                "cost_center_id",
                "cost_center_group_id",
                "party_id",
                "notes",
              ].includes(key),
            )
            .map(([key, value]) => [key, value || null]),
        ),
        expected_amount: moneyDecimal(draft.expected_amount),
        estimated_value: draft.estimated_value === "true",
        cost_center_group_id: draft.cost_center_id
          ? null
          : draft.cost_center_group_id || null,
      };
      if (editing && editing.occurrences > 1) {
        setPendingEdit(payload);
        setEditScope(null);
        setEditPreview(null);
        setForm(false);
        return;
      }
      let created = 0;
      if (editing)
        await api(base + "/planned-entries/" + editing.id, {
          method: "PUT",
          body: JSON.stringify({
            ...payload,
            expected_version: editing.version,
          }),
        });
      else {
        const result = await api<{ created: number; repeated: boolean }>(
          base + "/planned-entries",
          {
            method: "POST",
            body: JSON.stringify({
              ...payload,
              frequency,
              occurrences: Number(occurrences),
              request_key: requestKey,
            }),
          },
        );
        created = result.created;
      }
      setNotice(
        editing
          ? "Lançamento atualizado."
          : `${created} lançamento(s) previsto(s) criado(s).`,
      );
      setForm(false);
      window.dispatchEvent(new Event("finare:planning-changed"));
      setRefresh((v) => v + 1);
    } catch (e) {
      setFormError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function reviewEdit(scope: "current" | "following") {
    if (!editing || !pendingEdit || busy) return;
    setBusy(true);
    setFormError("");
    setEditScope(scope);
    setEditPreview(null);
    try {
      setEditPreview(
        await api(base + "/planned-entries/" + editing.id + "/edit-preview", {
          method: "POST",
          body: JSON.stringify({
            ...pendingEdit,
            expected_version: editing.version,
            scope,
          }),
        }),
      );
    } catch (e) {
      setFormError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function confirmEdit() {
    if (!editing || !pendingEdit || !editScope || !editPreview || busy) return;
    setBusy(true);
    setFormError("");
    try {
      const result = await api<{ updated: number }>(
        base + "/planned-entries/" + editing.id,
        {
          method: "PUT",
          body: JSON.stringify({
            ...pendingEdit,
            expected_version: editing.version,
            scope: editScope,
            expected_revision: editPreview.revision,
          }),
        },
      );
      setPendingEdit(null);
      setEditPreview(null);
      setNotice(result.updated + " lançamento(s) atualizado(s).");
      setRefresh((v) => v + 1);
    } catch (e) {
      setFormError((e as Error).message);
      setEditPreview(null);
    } finally {
      setBusy(false);
    }
  }
  async function cancel() {
    if (!cancelling) return;
    setBusy(true);
    setFormError("");
    try {
      await api(base + "/planned-entries/" + cancelling.id + "/cancel", {
        method: "POST",
        body: JSON.stringify({ expected_version: cancelling.version }),
      });
      setCancelling(null);
      setRefresh((v) => v + 1);
      setNotice("Saldo em aberto cancelado. Baixas existentes preservadas.");
    } catch (e) {
      setFormError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  function startLoss(row: PlannedEntry, mode: "declare" | "reopen" | "view") {
    setLossTarget(row);
    setLossMode(mode);
    setLossReason("");
    setLossScope(row.occurrences > 1 && mode === "declare" ? "" : "current");
    setLossPreview(null);
    setFormError("");
  }
  async function reviewLoss() {
    if (!lossTarget || !lossScope || busy) return;
    setBusy(true);
    setFormError("");
    setLossPreview(null);
    try {
      setLossPreview(
        await api(
          base + "/planned-entries/" + lossTarget.id + "/loss-preview",
          {
            method: "POST",
            body: JSON.stringify({
              expected_version: lossTarget.version,
              scope: lossScope,
              reason: lossReason,
            }),
          },
        ),
      );
    } catch (e) {
      setFormError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function confirmLoss() {
    if (!lossTarget || busy || (lossMode === "declare" && !lossPreview)) return;
    setBusy(true);
    setFormError("");
    try {
      const result = await api<{ count?: number }>(
        base +
          "/planned-entries/" +
          lossTarget.id +
          (lossMode === "reopen" ? "/reopen-loss" : "/loss"),
        {
          method: "POST",
          body: JSON.stringify({
            expected_version: lossTarget.version,
            scope: lossScope || "current",
            reason: lossReason,
            expected_revision: lossPreview?.revision,
          }),
        },
      );
      setNotice(
        lossMode === "reopen"
          ? "Título reaberto. Histórico da perda preservado."
          : result.count +
              " título(s) marcado(s) como Perda. Nenhum recebimento foi gerado.",
      );
      setLossTarget(null);
      setRefresh((v) => v + 1);
    } catch (e) {
      setFormError((e as Error).message);
      setLossPreview(null);
    } finally {
      setBusy(false);
    }
  }
  async function exclude() {
    if (!excluding || !exclusionPreview || previewLoading || busy) return;
    setBusy(true);
    setFormError("");
    try {
      const result = await api<{ excluded: number }>(
        base + "/planned-entries/" + excluding.id + "/exclude",
        {
          method: "POST",
          body: JSON.stringify({
            scope: exclusionScope,
            expected_version: exclusionPreview.version,
            expected_revision: exclusionPreview.revision,
          }),
        },
      );
      setExcluding(null);
      setPage(1);
      setRefresh((value) => value + 1);
      setNotice(
        `${result.excluded} lançamento(s) excluído(s). Auditoria preservada.`,
      );
    } catch (error) {
      setFormError((error as Error).message);
      setExclusionPreview(null);
    } finally {
      setBusy(false);
    }
  }
  async function showDetail(row: PlannedEntry) {
    setError("");
    setFormError("");
    try {
      setSettlements(
        await api(base + "/planned-entries/" + row.id + "/settlements"),
      );
      setDetail(row);
    } catch (e) {
      setError((e as Error).message);
    }
  }
  async function reverse(tx: string, count = 1) {
    if (
      count > 1 &&
      !window.confirm(
        `Este movimento possui ${count} baixas. Desvincular todas? Os saldos dos títulos serão reabertos e a distribuição do dinheiro recebido será preservada.`,
      )
    )
      return;
    setBusy(true);
    setFormError("");
    try {
      await api(base + "/planned-entries/links/" + tx + "/reverse", {
        method: "POST",
        body: "{}",
      });
      setDetail(null);
      setRefresh((v) => v + 1);
      setNotice(
        "Vínculo desfeito. O saldo em aberto foi recalculado; o movimento bancário foi preservado.",
      );
    } catch (e) {
      setFormError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const selection = usePlanningSelection({
    organizationId,
    rows,
    total,
    filters: {
      state,
      query: search,
      direction,
      start: period.start,
      end: period.end,
      ...filters,
    },
    refresh,
    onDone: setNotice,
  });
  return (
    <>
      {editorOnly && (
        <section className="panel workspace-record-summary">
          <h1>{initialEntry?.description}</h1>
          <p>
            {brazilDate(initialEntry?.due_on ?? "")} ·{" "}
            {brl(initialEntry?.expected_amount ?? "0", initialEntry?.direction)}
          </p>
          {notice && (
            <p className="notice" role="status">
              {notice}
            </p>
          )}
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          <div className="actions">
            <button
              type="button"
              className="primary"
              onClick={() => setRecordReload((v) => v + 1)}
            >
              Reabrir lançamento
            </button>
            <button
              type="button"
              onClick={() => pane && workspace?.close(pane.id)}
            >
              Fechar aba
            </button>
          </div>
        </section>
      )}
      <div hidden={editorOnly}>
        <div className="page-heading">
          <div>
            <h1>Lançamentos</h1>
            <p className="page-subtitle">
              Receitas e despesas previstas. A baixa vem do extrato.
            </p>
          </div>
          <div className="actions">
            <button className="primary" onClick={() => start("CREDIT")}>
              Nova Receita
            </button>
            <button className="primary" onClick={() => start("DEBIT")}>
              Nova Despesa
            </button>
          </div>
        </div>
        {notice && (
          <p className="notice" role="status">
            {notice}
          </p>
        )}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <section className="panel catalog-list">
          <PlanningHeader
            period={period}
            onPeriod={(value) => {
              setPeriod(value);
              setPage(1);
            }}
            query={query}
            onQuery={setQuery}
            filters={filters}
            onFilters={(value) => {
              setFilters(value);
              setPage(1);
            }}
            state={state}
            onState={(value) => {
              setState(value);
              setPage(1);
            }}
            direction={direction}
            onDirection={(value) => {
              setDirection(value);
              setPage(1);
            }}
            catalogs={catalogs}
            overview={overview}
            total={total}
            loading={loading}
            onClear={() => {
              setPeriod(planningPreset("month"));
              setFilters(emptyPlanningFilters);
              setState("active");
              setDirection("");
              setQuery("");
              setSearch("");
              setPage(1);
            }}
          />
          {selection.toolbar}
          {loading ? (
            <p className="empty" role="status">
              Carregando lançamentos…
            </p>
          ) : !rows.length ? (
            <div className="empty">
              <strong>Nenhum lançamento encontrado</strong>
              <p>
                Cadastre uma receita ou despesa para acompanhar o previsto e o
                realizado.
              </p>
            </div>
          ) : (
            <div className="table-scroll">
              <table className="planning-table">
                <colgroup>
                  <col className="planning-col-select" />
                  <col className="planning-col-date" />
                  <col className="planning-col-date" />
                  <col className="planning-col-description" />
                  <col className="planning-col-money" />
                  <col className="planning-col-money" />
                  <col className="planning-col-money" />
                  <col className="planning-col-state" />
                  <col className="planning-col-actions" />
                </colgroup>
                <thead>
                  <tr>
                    {selection.header}
                    {[
                      ["due_on", "Venc. Orig."],
                      ["revised_on", "Venc. Revis."],
                      ["description", "Descrição"],
                      ["expected_amount", "Previsto"],
                      ["paid", "Realizado"],
                      ["outstanding", "Em aberto"],
                      ["state", "Situação"],
                    ].map(([field, label]) => (
                      <SortHeader
                        key={field}
                        field={field}
                        label={label}
                        description={
                          field === "due_on"
                            ? "Vencimento Original"
                            : field === "revised_on"
                              ? "Vencimento Revisado"
                              : undefined
                        }
                        order={sorting.order}
                        onChange={(key) => {
                          sorting.change(key);
                          setPage(1);
                        }}
                      />
                    ))}
                    <th>Ações</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => (
                    <tr key={row.id} className={"planning-row-" + row.state}>
                      {selection.cell(row)}
                      <td className="planning-date-cell">
                        {brazilDate(row.due_on)}
                      </td>
                      <td className="planning-date-cell">
                        {row.revised_on ? brazilDate(row.revised_on) : "—"}
                      </td>
                      <td>
                        <strong>{row.description}</strong>
                        {row.import_source && (
                          <span
                            className="planning-import-source"
                            title={"Situação na origem: " + row.import_status}
                          >
                            {row.import_source}
                          </span>
                        )}
                        <small className="planning-meta">
                          {row.direction === "CREDIT" ? "Receita" : "Despesa"}
                          {row.occurrences > 1
                            ? ` · ${row.occurrence}/${row.occurrences}`
                            : ""}
                          {row.party_name ? " · " + row.party_name : ""}
                          {row.cost_center_group_name
                            ? " · " + row.cost_center_group_name
                            : ""}
                        </small>
                      </td>
                      <td
                        data-numeric
                        className={
                          row.estimated_value
                            ? "planning-estimated-cell"
                            : undefined
                        }
                      >
                        {brl(row.expected_amount, row.direction)}
                        {row.estimated_value && (
                          <span
                            className="planning-estimated-badge"
                            title="Provisão com valor aproximado, ainda sujeito a confirmação."
                          >
                            Valor Estimado
                          </span>
                        )}
                      </td>
                      <td data-numeric>{brl(row.paid, row.direction)}</td>
                      <td data-numeric>
                        {brl(row.outstanding, row.direction)}
                      </td>
                      <td>
                        <span
                          className={
                            "transaction-state planning-state-" + row.situation
                          }
                        >
                          {labels[row.situation]}
                        </span>
                        {row.state === "partial" && (
                          <span className="planning-partial">
                            Baixa parcial
                          </span>
                        )}
                        {row.state === "loss" && (
                          <small className="planning-meta">
                            Perda: {brl(row.loss_amount)}
                          </small>
                        )}
                        {row.discount !== "0.00" && (
                          <small className="planning-meta">
                            Desconto: {brl(row.discount)}
                          </small>
                        )}
                        {row.surcharge !== "0.00" && (
                          <small className="planning-meta">
                            Acréscimo: {brl(row.surcharge)}
                          </small>
                        )}
                        {row.difference !== "0.00" &&
                          row.discount === "0.00" &&
                          row.surcharge === "0.00" && (
                            <small className="planning-meta">
                              Diferença: {brl(row.difference)}
                            </small>
                          )}
                      </td>
                      <td>
                        <div className="row-actions">
                          {workspace && (
                            <ActionButton
                              label={`Abrir lançamento em nova aba · ${row.description}`}
                              icon={ExternalLink}
                              onClick={() => openRecord(row)}
                            />
                          )}
                          <ActionButton
                            label={`Diário de Cobrança · ${row.follow_up_count}`}
                            icon={NotebookPen}
                            tone={row.follow_up_count > 0 ? "info" : "default"}
                            onClick={() => setDiary(row)}
                          />
                          {["open", "partial"].includes(row.state) && (
                            <ActionButton
                              label="Editar"
                              icon={Pencil}
                              onClick={() =>
                                workspace?.tabs.some(
                                  (t) =>
                                    t.record?.kind === "planned" &&
                                    t.record.id === row.id,
                                )
                                  ? openRecord(row)
                                  : start(row.direction, row)
                              }
                            />
                          )}
                          <ActionButton
                            label="Baixas"
                            icon={ListChecks}
                            onClick={() => void showDetail(row)}
                          />
                          {["open", "partial"].includes(row.state) && (
                            <ActionButton
                              label="Cancelar"
                              icon={Ban}
                              tone="neutral"
                              onClick={() => {
                                setFormError("");
                                setCancelling(row);
                              }}
                            />
                          )}
                          {row.direction === "CREDIT" &&
                            ["open", "partial"].includes(row.state) && (
                              <ActionButton
                                label="Declarar perda"
                                icon={FileX2}
                                tone="danger"
                                onClick={() => startLoss(row, "declare")}
                              />
                            )}
                          {row.state === "loss" && (
                            <>
                              <ActionButton
                                label="Ver perda"
                                icon={Eye}
                                onClick={() => startLoss(row, "view")}
                              />
                              <ActionButton
                                label="Reabrir título"
                                icon={RotateCcw}
                                onClick={() => startLoss(row, "reopen")}
                              />
                            </>
                          )}
                          <ActionButton
                            label="Excluir"
                            icon={Trash2}
                            tone="danger"
                            disabled={!row.can_delete}
                            disabledReason={
                              row.state === "loss"
                                ? "Reabra o título antes de excluir. A justificativa da perda será preservada no histórico."
                                : "Lançamentos com histórico de baixas não podem ser excluídos"
                            }
                            onClick={() => {
                              setExclusionScope("current");
                              setExclusionPreview(null);
                              setFormError("");
                              setExcluding(row);
                            }}
                          />
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {total > 100 && (
            <div className="transaction-pagination">
              <button
                disabled={page === 1}
                onClick={() => setPage((v) => v - 1)}
              >
                Anterior
              </button>
              <span>Página {page}</span>
              <button
                disabled={page * 100 >= total}
                onClick={() => setPage((v) => v + 1)}
              >
                Próxima
              </button>
            </div>
          )}
        </section>
        {selection.modal}
      </div>
      {form && (
        <Modal
          title={
            editing
              ? "Editar Lançamento"
              : draft.direction === "CREDIT"
                ? "Nova Receita"
                : "Nova Despesa"
          }
          busy={busy}
          onClose={() => setForm(false)}
        >
          <form
            className="planning-form"
            onKeyDown={(event) => {
              if (
                event.key === "Enter" &&
                event.target instanceof HTMLInputElement
              )
                event.preventDefault();
            }}
            onSubmit={(event) => {
              event.preventDefault();
              void save();
            }}
          >
            <fieldset disabled={busy}>
              <div className="fields">
                <label className="planning-description">
                  Descrição
                  <input
                    required
                    maxLength={300}
                    value={draft.description}
                    onChange={(e) => update("description", e.target.value)}
                  />
                </label>
                <label>
                  {editing ? "Vencimento Original" : "Vencimento"}
                  <input
                    readOnly={Boolean(editing)}
                    required
                    type="date"
                    value={draft.due_on}
                    onChange={(e) => update("due_on", e.target.value)}
                  />
                </label>
                <div className="planning-amount-field">
                  <label>
                    Valor previsto (R$)
                    <MoneyInput
                      value={draft.expected_amount}
                      direction={draft.direction}
                      onChange={(value) => update("expected_amount", value)}
                    />
                  </label>
                  <label className="planning-estimated-toggle">
                    <input
                      type="checkbox"
                      aria-label="Valor Estimado"
                      checked={draft.estimated_value === "true"}
                      onChange={(e) =>
                        update("estimated_value", String(e.target.checked))
                      }
                    />
                    Valor Estimado
                  </label>
                </div>
                {[
                  ["category_id", "Classificação", "categories"],
                  ["subcategory_id", "Subclassificação", "subcategories"],
                  [
                    "cost_center_group_id",
                    "Agrupamento de Centros de Custos",
                    "cost-center-groups",
                  ],
                  ["cost_center_id", "Centro de Custos", "cost-centers"],
                  ["party_id", "Cliente / Fornecedor (opcional)", "parties"],
                  ["account_id", "Conta prevista (opcional)", "bank-accounts"],
                ].map(([key, label, table]) => (
                  <div className={"field planning-field-" + key} key={key}>
                    <label htmlFor={"planned-" + key}>{label}</label>
                    <SearchSelect
                      id={"planned-" + key}
                      required={["category_id", "subcategory_id"].includes(key)}
                      value={draft[key]}
                      onChange={(value) => update(key, value)}
                      options={[
                        { value: "", label: "Selecione" },
                        ...(table === "subcategories"
                          ? (catalogs[table] ?? [])
                              .filter(
                                (row) =>
                                  row.active &&
                                  row.category_id === draft.category_id,
                              )
                              .map((row) => ({
                                value: row.id,
                                label: String(row.name),
                              }))
                          : options(table)),
                      ]}
                    />
                  </div>
                ))}
                {!editing && (
                  <>
                    <div className="field">
                      <label htmlFor="planned-frequency">Recorrência</label>
                      <SearchSelect
                        id="planned-frequency"
                        value={draft.frequency}
                        onChange={(value) => update("frequency", value)}
                        options={[
                          { value: "ONCE", label: "Lançamento único" },
                          { value: "WEEKLY", label: "Semanal" },
                          { value: "MONTHLY", label: "Mensal" },
                          { value: "YEARLY", label: "Anual" },
                        ]}
                      />
                    </div>
                    <label>
                      Quantidade de ocorrências
                      <input
                        type="number"
                        disabled={draft.frequency === "ONCE"}
                        required
                        min={1}
                        max={120}
                        value={draft.occurrences}
                        onChange={(e) => update("occurrences", e.target.value)}
                      />
                    </label>
                  </>
                )}
                <label className="planning-notes">
                  Descrição Complementar (opcional)
                  <textarea
                    rows={2}
                    maxLength={4000}
                    value={draft.notes}
                    onChange={(e) => update("notes", e.target.value)}
                  />
                </label>
                {editing && (
                  <div className="planning-diary-launch">
                    <div className="planning-diary-controls">
                      <button
                        type="button"
                        className={
                          editing.follow_up_count > 0
                            ? "primary diary-followed"
                            : "primary"
                        }
                        onClick={() => setDiary(editing)}
                      >
                        Diário de Cobrança · {editing.follow_up_count}
                      </button>
                      <span className="planning-revised-date" role="status">
                        Data Revisada:{" "}
                        {editing.revised_on
                          ? brazilDate(editing.revised_on)
                          : "Não informada"}
                      </span>
                    </div>
                  </div>
                )}
              </div>
              {!editing && (
                <p className="planning-recurrence-summary" role="status">
                  <strong>
                    {draft.frequency === "ONCE"
                      ? "1 lançamento"
                      : `${draft.occurrences || "—"} lançamentos ${draft.frequency === "MONTHLY" ? "mensais" : draft.frequency === "WEEKLY" ? "semanais" : "anuais"}`}
                  </strong>
                  {" · "}
                  {draft.expected_amount
                    ? brl(moneyDecimal(draft.expected_amount), draft.direction)
                    : "Informe o valor"}{" "}
                  por ocorrência.{" "}
                  {lastDueDate(draft) &&
                    `De ${brazilDate(draft.due_on)} a ${brazilDate(lastDueDate(draft))}. `}
                  A quantidade inclui o primeiro vencimento.
                </p>
              )}
              {editing && (
                <p className="page-subtitle">
                  {editing.occurrences > 1
                    ? "Ao salvar, escolha se a alteração vale apenas para esta ocorrência ou também para as próximas."
                    : "A alteração vale somente para esta ocorrência."}
                </p>
              )}
              <div className="actions transaction-save">
                <button className="primary">
                  {busy
                    ? "Salvando…"
                    : !editing && draft.frequency !== "ONCE"
                      ? `Criar ${draft.occurrences || "—"} Lançamentos`
                      : "Salvar Lançamento"}
                </button>
                <button type="button" onClick={() => setForm(false)}>
                  Cancelar
                </button>
              </div>
            </fieldset>
            {formError && (
              <p role="alert" className="error">
                {formError}
              </p>
            )}
          </form>
        </Modal>
      )}
      {pendingEdit && editing && (
        <Modal
          title="Alterar Lançamento Recorrente"
          busy={busy}
          onClose={() => {
            setPendingEdit(null);
            setForm(true);
            setFormError("");
          }}
        >
          <p>
            <strong>{editing.description}</strong>
          </p>
          <p>Onde deseja aplicar as alterações?</p>
          <div className="actions planning-edit-scope">
            <button
              type="button"
              className={editScope === "current" ? "primary" : ""}
              aria-pressed={editScope === "current"}
              disabled={busy}
              onClick={() => void reviewEdit("current")}
            >
              Apenas este
            </button>
            <button
              type="button"
              className={editScope === "following" ? "primary" : ""}
              aria-pressed={editScope === "following"}
              disabled={busy}
              onClick={() => void reviewEdit("following")}
            >
              Este e os próximos
            </button>
          </div>
          {busy && <p role="status">Conferindo a recorrência…</p>}
          {editPreview && (
            <div className="planning-exclusion-preview" role="status">
              <strong>{editPreview.count} lançamento(s) selecionado(s)</strong>
              <p>
                {brazilDate(editPreview.first_due_on)} a{" "}
                {brazilDate(editPreview.last_due_on)}
              </p>
              <p>
                Somente os campos alterados serão replicados. Vencimentos
                originais, datas revisadas e baixas serão preservados.
              </p>
              {!!editPreview.blocked && (
                <p className="error">
                  {editPreview.blocked} lançamento(s) encerrado(s) ou
                  incompatíveis impedem esta alteração em conjunto. Nenhum será
                  alterado. Escolha Apenas este ou revise as baixas.
                </p>
              )}
            </div>
          )}
          {formError && (
            <p className="error" role="alert">
              {formError}
            </p>
          )}
          <div className="actions transaction-save">
            <button
              className="primary"
              disabled={busy || !editPreview || !!editPreview.blocked}
              onClick={() => void confirmEdit()}
            >
              Confirmar Alterações
            </button>
            <button
              disabled={busy}
              onClick={() => {
                setPendingEdit(null);
                setForm(true);
                setFormError("");
              }}
            >
              Voltar à edição
            </button>
          </div>
        </Modal>
      )}
      {lossTarget && (
        <Modal
          title={
            lossMode === "view"
              ? "Perda do Título"
              : lossMode === "reopen"
                ? "Reabrir Título"
                : "Declarar Perda"
          }
          busy={busy}
          onClose={() => setLossTarget(null)}
        >
          <p>
            <strong>{lossTarget.description}</strong>
          </p>
          {lossMode !== "declare" && (
            <div className="planning-exclusion-preview">
              <p>
                Perda registrada: <strong>{brl(lossTarget.loss_amount)}</strong>
              </p>
              {lossTarget.loss_on && (
                <p>
                  {new Date(lossTarget.loss_on).toLocaleString("pt-BR", {
                    timeZone: "America/Sao_Paulo",
                  })}
                </p>
              )}
              <p>
                <strong>Justificativa:</strong> {lossTarget.loss_reason}
              </p>
            </div>
          )}
          {lossMode !== "view" && (
            <>
              <p>
                {lossMode === "reopen"
                  ? "O saldo voltará a ficar em aberto e na projeção de caixa. O histórico da perda e as baixas serão preservados."
                  : "A perda encerra somente o saldo que não será recebido. O título permanece no histórico; nenhum recebimento ou pagamento será criado."}
              </p>
              {lossMode === "declare" && lossTarget.occurrences > 1 && (
                <div className="actions planning-edit-scope">
                  <button
                    aria-pressed={lossScope === "current"}
                    className={lossScope === "current" ? "primary" : ""}
                    disabled={busy}
                    onClick={() => {
                      setLossScope("current");
                      setLossPreview(null);
                    }}
                  >
                    Apenas este
                  </button>
                  <button
                    aria-pressed={lossScope === "following"}
                    className={lossScope === "following" ? "primary" : ""}
                    disabled={busy}
                    onClick={() => {
                      setLossScope("following");
                      setLossPreview(null);
                    }}
                  >
                    Este e os próximos
                  </button>
                </div>
              )}
              <label>
                {lossMode === "reopen"
                  ? "Justificativa da reabertura"
                  : "Justificativa da perda"}
                <textarea
                  required
                  maxLength={2000}
                  value={lossReason}
                  disabled={busy}
                  onChange={(e) => {
                    setLossReason(e.target.value);
                    setLossPreview(null);
                  }}
                />
              </label>
              {lossMode === "declare" && (
                <div className="actions transaction-save">
                  <button
                    disabled={
                      busy || !lossScope || lossReason.trim().length < 3
                    }
                    onClick={() => void reviewLoss()}
                  >
                    Conferir Perda
                  </button>
                </div>
              )}
              {lossPreview && (
                <div className="planning-exclusion-preview" role="status">
                  <strong>
                    {lossPreview.count} título(s) · Perda:{" "}
                    {brl(lossPreview.amount)}
                  </strong>
                  <p>
                    {brazilDate(lossPreview.first_due_on)} a{" "}
                    {brazilDate(lossPreview.last_due_on)}
                  </p>
                  {!!lossPreview.skipped && (
                    <p>
                      {lossPreview.skipped} título(s) já encerrados ou sem saldo
                      elegível serão preservados.
                    </p>
                  )}
                  <p>
                    Baixas existentes e vencimentos originais serão preservados.
                  </p>
                </div>
              )}
              {formError && (
                <p role="alert" className="error">
                  {formError}
                </p>
              )}
              <div className="actions transaction-save">
                <button
                  className="primary"
                  disabled={
                    busy ||
                    lossReason.trim().length < 3 ||
                    (lossMode === "declare" && !lossPreview)
                  }
                  onClick={() => void confirmLoss()}
                >
                  {lossMode === "reopen" ? "Reabrir título" : "Confirmar Perda"}
                </button>
                <button disabled={busy} onClick={() => setLossTarget(null)}>
                  Voltar
                </button>
              </div>
            </>
          )}
        </Modal>
      )}
      {cancelling && (
        <Modal
          title="Cancelar Lançamento"
          busy={busy}
          onClose={() => setCancelling(null)}
        >
          <p>
            Cancelar o saldo em aberto de{" "}
            <strong>{cancelling.description}</strong>?
          </p>
          <p>
            Use quando a obrigação ou o recebimento previsto deixou de existir.
            O saldo sai da projeção; as baixas já realizadas e o histórico serão
            preservados.
          </p>
          <div className="actions">
            <button
              className="primary"
              disabled={busy}
              onClick={() => void cancel()}
            >
              Confirmar cancelamento
            </button>
            <button disabled={busy} onClick={() => setCancelling(null)}>
              Voltar
            </button>
          </div>
          {formError && (
            <p role="alert" className="error">
              {formError}
            </p>
          )}
        </Modal>
      )}
      {excluding && (
        <Modal
          title="Excluir Lançamento"
          busy={busy}
          onClose={() => setExcluding(null)}
        >
          <p>
            Excluir{" "}
            <strong>
              {exclusionPreview?.description ?? excluding.description}
            </strong>{" "}
            da listagem e das projeções?
          </p>
          <p>
            Use para registros feitos por engano ou em duplicidade. A auditoria
            será preservada.
          </p>
          {excluding.occurrences > 1 && (
            <div className="field">
              <label htmlFor="exclusion-scope">
                Quais ocorrências excluir?
              </label>
              <SearchSelect
                id="exclusion-scope"
                value={exclusionScope}
                disabled={busy}
                onChange={(value) => {
                  setExclusionPreview(null);
                  setExclusionScope(value);
                }}
                options={[
                  { value: "current", label: "Somente esta ocorrência" },
                  {
                    value: "following",
                    label: "Esta e as próximas ocorrências",
                  },
                ]}
              />
            </div>
          )}
          {previewLoading && <p role="status">Conferindo lançamentos…</p>}
          {exclusionPreview && (
            <div className="planning-exclusion-preview" role="status">
              <strong>
                {exclusionPreview.count} lançamento(s) selecionado(s)
              </strong>
              <p>
                {brazilDate(exclusionPreview.first_due_on)} a{" "}
                {brazilDate(exclusionPreview.last_due_on)}
              </p>
              <p>
                Valor previsto total:{" "}
                <strong>
                  {brl(exclusionPreview.total_expected, excluding.direction)}
                </strong>
              </p>
              {!!exclusionPreview.blocked && (
                <p className="error">
                  {exclusionPreview.blocked} lançamento(s) com histórico de
                  baixas. A seleção inteira está bloqueada; nenhuma ocorrência
                  será excluída.
                </p>
              )}
            </div>
          )}
          {formError && (
            <p role="alert" className="error">
              {formError}
            </p>
          )}
          {formError && !exclusionPreview && (
            <button
              type="button"
              disabled={busy || previewLoading}
              onClick={() => setExcluding({ ...excluding })}
            >
              Atualizar prévia
            </button>
          )}
          <div className="actions transaction-save">
            <button
              type="button"
              className="planning-danger"
              disabled={
                busy ||
                previewLoading ||
                !exclusionPreview ||
                !!exclusionPreview.blocked
              }
              onClick={() => void exclude()}
            >
              {busy ? "Excluindo…" : "Confirmar exclusão"}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => setExcluding(null)}
            >
              Voltar
            </button>
          </div>
        </Modal>
      )}
      {detail && (
        <Modal
          title={"Baixas — " + detail.description}
          busy={busy}
          onClose={() => setDetail(null)}
        >
          {!settlements.length ? (
            <p>
              Nenhuma baixa vinculada. Associe um movimento na identificação do
              extrato.
            </p>
          ) : (
            settlements.map((item) => (
              <div className="planning-link" key={item.id}>
                <strong>
                  {brazilDate(item.posted_on)} ·{" "}
                  {brl(item.amount, detail.direction)}
                </strong>
                <p>{item.raw_description}</p>
                {item.discount !== "0.00" && (
                  <p>Desconto comercial: {brl(item.discount)}</p>
                )}
                {item.surcharge !== "0.00" && (
                  <p>Acréscimo comercial: {brl(item.surcharge)}</p>
                )}
                <small>
                  {item.account_label} ·{" "}
                  {item.historical
                    ? "Histórico sem nova movimentação financeira"
                    : item.reversed
                      ? "Vínculo desfeito"
                      : "Vínculo ativo"}
                </small>
                {!item.reversed && !item.historical && (
                  <ActionButton
                    label={
                      item.active_links > 1
                        ? "Desvincular todas as baixas do movimento"
                        : "Desvincular movimento"
                    }
                    tooltipAlign="start"
                    icon={Unlink}
                    tone="neutral"
                    disabled={busy}
                    onClick={() =>
                      void reverse(item.transaction_id, item.active_links)
                    }
                  />
                )}
              </div>
            ))
          )}
          {formError && (
            <p className="error" role="alert">
              {formError}
            </p>
          )}
        </Modal>
      )}
      {diary && (
        <CollectionDiary
          organizationId={organizationId}
          entry={diary}
          onClose={() => setDiary(null)}
          onSaved={(updated) => {
            setDiary(updated);
            setEditing((old) => (old?.id === updated.id ? updated : old));
            window.dispatchEvent(new Event("finare:planning-changed"));
          }}
        />
      )}
    </>
  );
}
