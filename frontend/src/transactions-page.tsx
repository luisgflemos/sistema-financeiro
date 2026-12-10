import { ClearFiltersButton } from "./clear-filters";
import type { WorkspaceSeed } from "./workspace-tabs";
import {
  useWorkspace,
  useWorkspacePane,
  useWorkspaceRefresh,
  useWorkspaceSignal,
} from "./workspace-tabs";
import { FilterSelect, filterIncludes } from "./filter-select";
import { PeriodSelector } from "./period-selector";
import { AllocationMovementDetails } from "./allocation-movement-details";
import { useEffect, useState } from "react";
import {
  Sparkles,
  Upload,
  ArrowRight,
  ArrowUp,
  ArrowDown,
  ArrowUpDown,
  Pencil,
  Eye,
  ListChecks,
  ExternalLink,
} from "lucide-react";
import { api } from "./api";
import { Modal } from "./modal";
import { SearchSelect } from "./search-select";
import { CatalogSearch } from "./catalog-search";
import { StatementImport, brl, brazilDate } from "./statement-import";
import type { RecordData } from "./catalogs";
import { askAssistant } from "./assistant";
import { EntryLinker } from "./entry-linker";
import { categoryNature } from "./movement-nature";
import { HistoricalImport } from "./historical-import";
import { ActionButton } from "./action-button";
import { useTransactionSelection } from "./transaction-selection";

export type Movement = {
  editable: boolean;
  import_file_id: string;
  source_row: number;
  file_name: string;
  id: string;
  account_id: string;
  account_label: string;
  posted_on: string;
  direction: string;
  amount: string;
  raw_description: string;
  raw_payload: { documento?: string; saldo?: string };
  state: string;
  version: number;
  method: string | null;
  party_id: string | null;
  customer_group_id: string | null;
  customer_group_name: string | null;
  category_id: string | null;
  subcategory_id: string | null;
  cost_center_id: string | null;
  movement_kind: string | null;
  notes: string | null;
  planning_description: string | null;
  allocation_count: number;
  rateio_count: number;
  party_name: string | null;
  category_name: string | null;
  subcategory_name: string | null;
  cost_center_name: string | null;
  suggestion_id: string | null;
  suggestion: Record<string, unknown> | null;
  reason: string | null;
  confidence: string | null;
};
type Draft = {
  party_id: string;
  customer_group_id: string;
  category_id: string;
  subcategory_id: string;
  cost_center_id: string;
  movement_kind: string;
  notes: string;
};
type Catalogs = Record<string, RecordData[]>;
type SortField =
  | "date"
  | "account"
  | "description"
  | "amount"
  | "identification"
  | "category"
  | "subcategory";
const states = [
  { value: "pending", label: "Pendentes de identificação" },
  { value: "suggested", label: "Sugestões da IA" },
  { value: "identified", label: "Identificados" },
  { value: "linked", label: "Vinculados" },
  { value: "all", label: "Todos os movimentos" },
];

export function TransactionsPage({
  organizationId,
  mode = "import",
  initialMovement,
  initialFilters,
  editorOnly = false,
}: {
  organizationId: string;
  mode?: "import" | "history";
  initialMovement?: Movement;
  initialFilters?: WorkspaceSeed;
  editorOnly?: boolean;
}) {
  const base = "/organizations/" + organizationId;
  const workspace = useWorkspace(),
    pane = useWorkspacePane();
  const [recordReload, setRecordReload] = useState(0),
    [detailList, setDetailList] = useState(false);
  function openRecord(row: Movement) {
    workspace?.openRecord({
      kind: "movement",
      id: row.id,
      label: `${row.raw_description} · ${brazilDate(row.posted_on)} · ${brl(row.amount, row.direction)}`,
      data: row,
      mode,
    });
  }
  useEffect(() => {
    if (!initialMovement) return;
    const controller = new AbortController();
    api<{ rows: Movement[] }>(
      base + "/transactions?state=all&transaction_id=" + initialMovement.id,
      { signal: controller.signal },
    )
      .then((result) => {
        if (controller.signal.aborted) return;
        const row = result.rows[0];
        if (!row)
          throw new Error("Movimento não está disponível nesta organização.");
        edit(row);
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError((e as Error).message);
      });
    return () => controller.abort();
  }, [base, initialMovement?.id, recordReload]);
  const [catalogs, setCatalogs] = useState<Catalogs>({});
  const [rows, setRows] = useState<Movement[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [sort, setSort] = useState<{ field: SortField; order: "asc" | "desc" }>(
    { field: "date", order: "desc" },
  );
  const [state, setState] = useState(
    initialFilters?.state ?? (mode === "history" ? "all" : "pending"),
  );
  const [linkMode, setLinkMode] = useState(false);
  const [account, setAccount] = useState(initialFilters?.accountId ?? "");
  const [statementId, setStatementId] = useState(
    initialFilters?.statementId ?? "",
  );
  const [statements, setStatements] = useState<
    { id: string; file_name: string; account_label: string }[]
  >([]);
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState("");
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [direction, setDirection] = useState("");
  const [categoryFilter, setCategoryFilter] = useState("");
  const [subcategoryFilter, setSubcategoryFilter] = useState("");
  const [partyFilter, setPartyFilter] = useState("");
  const [costCenterFilter, setCostCenterFilter] = useState("");
  const [centerGroupFilter, setCenterGroupFilter] = useState("");
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    const changed = () => {
      setRefresh((v) => v + 1);
      setNotice(
        "Ensinamentos atualizados. Reavalie as sugestões para aplicar os novos critérios aos movimentos pendentes.",
      );
    };
    window.addEventListener("finare:knowledge-changed", changed);
    return () =>
      window.removeEventListener("finare:knowledge-changed", changed);
  }, []);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [importing, setImporting] = useState(false);
  const [historicalImport, setHistoricalImport] = useState(false);
  const [busyImport, setBusyImport] = useState(false);
  const [aiEnabled, setAiEnabled] = useState(false);
  const [aiBusy, setAiBusy] = useState(false);
  const [selected, setSelected] = useState<Movement | null>(null);
  const [rateioView, setRateioView] = useState<Movement | null>(null);
  const [aiFields, setAiFields] = useState<Set<keyof Draft>>(new Set());
  const [editedFields, setEditedFields] = useState<Set<keyof Draft>>(new Set());
  const [rechecking, setRechecking] = useState(false);
  const [draft, setDraft] = useState<Draft>({
    party_id: "",
    customer_group_id: "",
    category_id: "",
    subcategory_id: "",
    cost_center_id: "",
    movement_kind: "NORMAL",
    notes: "",
  });
  const [saving, setSaving] = useState(false);
  useWorkspaceSignal(false, saving || rechecking || aiBusy);
  useWorkspaceRefresh(() => setRefresh((v) => v + 1));
  useEffect(() => {
    const changed = (event: Event) => {
      if ((event as CustomEvent).detail?.organizationId === organizationId)
        setRefresh((v) => v + 1);
    };
    window.addEventListener("finare:transaction-changed", changed);
    return () =>
      window.removeEventListener("finare:transaction-changed", changed);
  }, [organizationId]);
  const [saveError, setSaveError] = useState("");
  const selectionParams = new URLSearchParams({ state, query: search });
  if (account) selectionParams.set("account_id", account);
  if (statementId) selectionParams.set("statement_id", statementId);
  if (start) selectionParams.set("start", start);
  if (end) selectionParams.set("end", end);
  if (direction) selectionParams.set("direction", direction);
  if (mode === "history") {
    for (const [key, value] of Object.entries({
      category_id: categoryFilter,
      subcategory_id: subcategoryFilter,
      party_id: partyFilter,
      cost_center_id: costCenterFilter,
      cost_center_group_id: centerGroupFilter,
    }))
      if (value) selectionParams.set(key, value);
  }
  const selection = useTransactionSelection(
    base,
    selectionParams.toString(),
    rows,
    total,
    (count) => {
      setNotice(`${count.toLocaleString("pt-BR")} movimentos excluídos.`);
      setPage(1);
      setRefresh((value) => value + 1);
    },
    (count) => {
      setNotice(
        `${count} classificação(ões) desfeita(s). Os movimentos voltaram aos pendentes de identificação. Os filtros atuais foram preservados.`,
      );
      setPage(1);
      setRefresh((value) => value + 1);
      window.dispatchEvent(new Event("finare:planning-changed"));
    },
  );
  useEffect(() => {
    if (!selected || !catalogs.categories) return;
    setDraft((previous) => {
      if (previous.movement_kind === "AUTOMATIC_PROCESS") {
        if (
          [
            previous.party_id,
            previous.customer_group_id,
            previous.category_id,
            previous.subcategory_id,
            previous.cost_center_id,
          ].some(Boolean)
        )
          return {
            ...previous,
            party_id: "",
            customer_group_id: "",
            category_id: "",
            subcategory_id: "",
            cost_center_id: "",
          };
        return previous;
      }
      const nature = categoryNature(selected.direction, previous.movement_kind);
      if (
        previous.category_id &&
        !catalogs.categories.some(
          (row) =>
            row.id === previous.category_id &&
            row.active &&
            row.kind === nature,
        )
      )
        return { ...previous, category_id: "", subcategory_id: "" };
      if (
        previous.subcategory_id &&
        !(catalogs.subcategories ?? []).some(
          (row) =>
            row.id === previous.subcategory_id &&
            row.active &&
            row.category_id === previous.category_id,
        )
      )
        return { ...previous, subcategory_id: "" };
      return previous;
    });
  }, [selected?.id, selected?.direction, draft.movement_kind, catalogs]);

  useEffect(() => {
    const timer = setTimeout(() => {
      setSearch(query);
      setPage(1);
    }, 250);
    return () => clearTimeout(timer);
  }, [query]);
  useEffect(() => {
    const controller = new AbortController();
    api<{ id: string; file_name: string; account_label: string }[]>(
      base + "/statements",
      { signal: controller.signal },
    )
      .then(setStatements)
      .catch(() => {});
    Promise.all(
      [
        "bank-accounts",
        "categories",
        "subcategories",
        "cost-centers",
        "cost-center-groups",
        "parties",
        "customer-groups",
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
      .then((entries) => setCatalogs(Object.fromEntries(entries)))
      .catch(() => {
        if (!controller.signal.aborted)
          setError("Não foi possível carregar os cadastros de identificação.");
      });
    api<{ enabled: boolean }>(base + "/recognition/config", {
      signal: controller.signal,
    })
      .then((value) => setAiEnabled(value.enabled))
      .catch(() => {});
    return () => controller.abort();
  }, [base, refresh]);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError("");
    const params = new URLSearchParams({
      state,
      query: search,
      page: String(page),
      sort_by: sort.field,
      sort_order: sort.order,
    });
    if (account) params.set("account_id", account);
    if (statementId) params.set("statement_id", statementId);
    if (start) params.set("start", start);
    if (end) params.set("end", end);
    if (direction) params.set("direction", direction);
    if (mode === "history") {
      for (const [key, value] of Object.entries({
        category_id: categoryFilter,
        subcategory_id: subcategoryFilter,
        party_id: partyFilter,
        cost_center_id: costCenterFilter,
        cost_center_group_id: centerGroupFilter,
      }))
        if (value) params.set(key, value);
    }
    api<{ rows: Movement[]; total: number }>(base + "/transactions?" + params, {
      signal: controller.signal,
    })
      .then((data) => {
        if (!controller.signal.aborted) {
          setRows(data.rows);
          setTotal(data.total);
        }
      })
      .catch((problem) => {
        if (!controller.signal.aborted) setError((problem as Error).message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [
    base,
    state,
    account,
    statementId,
    start,
    end,
    direction,
    mode,
    categoryFilter,
    subcategoryFilter,
    partyFilter,
    costCenterFilter,
    centerGroupFilter,
    search,
    page,
    sort,
    refresh,
  ]);

  function edit(row: Movement) {
    setLinkMode(false);
    const source = row.state === "identified" ? row : (row.suggestion ?? row);
    setAiFields(
      new Set(
        row.state !== "identified" && row.suggestion
          ? (
              [
                "party_id",
                "customer_group_id",
                "category_id",
                "subcategory_id",
                "cost_center_id",
                "movement_kind",
              ] as (keyof Draft)[]
            ).filter(
              (key) =>
                !!row.suggestion?.[key] &&
                (key !== "movement_kind" || row.suggestion[key] !== "NORMAL"),
            )
          : [],
      ),
    );
    setEditedFields(new Set());
    setDraft({
      party_id: String(source.party_id ?? ""),
      customer_group_id: String(source.customer_group_id ?? ""),
      category_id: String(source.category_id ?? ""),
      subcategory_id: String(source.subcategory_id ?? ""),
      cost_center_id: String(source.cost_center_id ?? ""),
      movement_kind: String(source.movement_kind ?? "NORMAL"),
      notes: row.notes ?? "",
    });
    setSelected(row);
    setSaveError("");
  }
  function manualFields(...keys: (keyof Draft)[]) {
    setEditedFields((previous) => new Set([...previous, ...keys]));
    setAiFields(
      (previous) => new Set([...previous].filter((key) => !keys.includes(key))),
    );
  }
  function aiClass(field: keyof Draft) {
    return selected &&
      selected.state !== "identified" &&
      aiFields.has(field) &&
      !!draft[field] &&
      draft[field] === selected.suggestion?.[field]
      ? fieldConfidence(field) === "HIGH"
        ? " ai-field-high"
        : " ai-field-review"
      : "";
  }
  function fieldConfidence(field: keyof Draft) {
    const fields = selected?.suggestion?.field_confidence;
    const confidence =
      fields && typeof fields === "object"
        ? (fields as Record<string, string>)[field]
        : undefined;
    return confidence ?? overallConfidence();
  }
  function overallConfidence() {
    const suggestion = selected?.suggestion;
    if (
      selected?.confidence === "HIGH" &&
      suggestion?.movement_kind === "NORMAL" &&
      ["category_id", "subcategory_id", "cost_center_id"].some(
        (key) => !suggestion[key],
      )
    )
      return "MEDIUM";
    return selected?.confidence;
  }
  function aiBadge(field: keyof Draft) {
    return aiClass(field) ? (
      <span className="ai-field-badge" aria-hidden="true">
        <Sparkles size={12} aria-hidden="true" />
        {fieldConfidence(field) === "HIGH" ? "IA · Alta" : "IA · Revisar"}
      </span>
    ) : null;
  }
  async function recheckSuggestion() {
    if (!selected || rechecking) return;
    setRechecking(true);
    setSaveError("");
    const changes = new Set(editedFields);
    const previousDraft = draft;
    try {
      const result = await api<{
        updated_suggestions?: {
          transaction_id: string;
          suggestion_id: string;
          suggestion: Movement["suggestion"];
          reason: string;
          confidence: string;
        }[];
      }>(base + "/recognition/run", {
        method: "POST",
        body: JSON.stringify({ transaction_id: selected.id }),
      });
      const update = result.updated_suggestions?.find(
        (item) => item.transaction_id === selected.id,
      );
      if (!update)
        throw new Error(
          "A IA não encontrou evidência suficiente para uma nova sugestão. Revise os campos ou converse com o Fin.",
        );
      edit({ ...selected, ...update });
      setDraft((value) => ({
        ...value,
        ...Object.fromEntries(
          [...changes].map((key) => [key, previousDraft[key]]),
        ),
      }));
      setAiFields(
        (value) => new Set([...value].filter((key) => !changes.has(key))),
      );
      setEditedFields(changes);
      setRefresh((value) => value + 1);
    } catch (error) {
      setSaveError((error as Error).message);
    } finally {
      setRechecking(false);
    }
  }
  async function save(next: boolean) {
    if (!selected) return;
    setSaving(true);
    setSaveError("");
    try {
      let following: Movement | undefined;
      let followingPage = page;
      if (next) {
        const params = new URLSearchParams(selectionParams);
        params.set("after_id", selected.id);
        params.set("sort_by", sort.field);
        params.set("sort_order", sort.order);
        const navigation = await api<{ rows: Movement[]; page: number }>(
          base + "/transactions?" + params,
        );
        following = navigation.rows[0];
        followingPage = navigation.page;
      }
      const result = await api<{ allocation_pending?: string[] }>(
        base + "/transactions/" + selected.id + "/identification",
        {
          method: "PUT",
          body: JSON.stringify({
            ...Object.fromEntries(
              Object.entries(draft).map(([key, value]) => [key, value || null]),
            ),
            expected_version: selected.version,
            suggestion_id: selected.suggestion_id,
          }),
        },
      );
      window.dispatchEvent(
        new CustomEvent("finare:transaction-changed", {
          detail: { organizationId, id: selected.id },
        }),
      );
      setNotice(
        "Identificação salva." +
          (result.allocation_pending?.length
            ? " Rateio pendente: " +
              result.allocation_pending.join(" ") +
              " Revise em Critérios de Rateio."
            : ""),
      );
      setRefresh((value) => value + 1);
      if (next && following) {
        setPage(followingPage);
        edit(following);
      } else {
        setSelected(null);
        if (next)
          setNotice((message) => message + " Fim da sequência nesta seleção.");
      }
    } catch (problem) {
      setSaveError((problem as Error).message);
    } finally {
      setSaving(false);
    }
  }
  async function recognize(testOnly = false) {
    if (aiBusy) return;
    setAiBusy(true);
    setNotice(
      "A IA está analisando os movimentos. Você pode continuar trabalhando.",
    );
    setError("");
    let suggestions = 0;
    const attempted: string[] = [];
    try {
      for (let iteration = 0; iteration < 500; iteration++) {
        const data = await api<{
          automatic: number;
          suggestions: number;
          processed: number;
          analyzed: string[];
          verified?: boolean;
        }>(base + "/recognition/run", {
          method: "POST",
          body: JSON.stringify({ exclude: attempted, test: testOnly }),
        });
        if (data.verified) {
          setNotice("Conexão com a IA verificada.");
          return;
        }
        attempted.push(...data.analyzed);
        suggestions += data.suggestions;
        setRefresh((value) => value + 1);
        if (data.processed < 20) break;
      }
      setNotice(
        suggestions +
          " sugestões para revisar. Nenhum movimento foi aprovado automaticamente.",
      );
    } catch (problem) {
      setError((problem as Error).message);
    } finally {
      setAiBusy(false);
    }
  }
  function options(key: string) {
    return (catalogs[key] ?? [])
      .filter(
        (row) =>
          row.active &&
          (key !== "categories" ||
            row.kind ===
              categoryNature(
                selected?.direction ?? "CREDIT",
                draft.movement_kind,
              )),
      )
      .map((row) => ({
        value: row.id,
        label: String(row.display_name ?? row.label ?? row.name ?? row.code),
      }));
  }
  const showCustomerGroup =
    selected?.direction === "CREDIT" &&
    draft.movement_kind === "NORMAL" &&
    !draft.party_id;
  const fieldLabels = [
    ["party_id", "Cliente / Fornecedor (opcional)", "parties"],
    ["category_id", "Classificação", "categories"],
    ["subcategory_id", "Subclassificação", "subcategories"],
    ["cost_center_id", "Centro de Custos", "cost-centers"],
  ];
  function sortButton(field: SortField, label: string) {
    const active = sort.field === field;
    const nextOrder = active && sort.order === "asc" ? "desc" : "asc";
    const Icon = active
      ? sort.order === "asc"
        ? ArrowUp
        : ArrowDown
      : ArrowUpDown;
    return (
      <button
        type="button"
        className="transaction-sort"
        data-active={active}
        aria-label={`Ordenar por ${label}: ${nextOrder === "asc" ? "crescente" : "decrescente"}`}
        title={`Ordenar por ${label} (${nextOrder === "asc" ? "crescente" : "decrescente"})`}
        onClick={() => {
          setSort({ field, order: nextOrder });
          setPage(1);
        }}
      >
        {label}
        <Icon size={14} aria-hidden="true" />
      </button>
    );
  }
  function ariaSort(
    ...fields: SortField[]
  ): "ascending" | "descending" | "none" {
    return fields.includes(sort.field)
      ? sort.order === "asc"
        ? "ascending"
        : "descending"
      : "none";
  }
  return (
    <>
      {editorOnly && (
        <section className="panel workspace-record-summary">
          <h1>{initialMovement?.raw_description}</h1>
          <p>
            {brazilDate(initialMovement?.posted_on ?? "")} ·{" "}
            {initialMovement?.account_label} ·{" "}
            {brl(initialMovement?.amount ?? "0", initialMovement?.direction)}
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
              onClick={() => {
                setDetailList(false);
                setRecordReload((v) => v + 1);
              }}
            >
              Reabrir transação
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
      <div hidden={editorOnly && !detailList}>
        <div className="page-heading">
          <div>
            <h1>{mode === "history" ? "Histórico" : "Transações"}</h1>
            <p className="page-subtitle">
              {mode === "history"
                ? "Movimentos bancários importados, com identificação e rastreabilidade."
                : "Período de validação: todas as sugestões aguardam sua confirmação."}
            </p>
          </div>
          {mode === "history" && (
            <div className="actions">
              <button
                type="button"
                className="primary"
                onClick={() => setHistoricalImport(true)}
              >
                <Upload size={17} />
                Importar Base Histórica
              </button>
            </div>
          )}
          {mode === "import" && (
            <div className="actions">
              <button
                type="button"
                disabled={aiBusy || !aiEnabled}
                title={
                  !aiEnabled
                    ? "Configure OPENAI_API_KEY no Railway"
                    : "Analisar pendências com IA generativa"
                }
                onClick={() => void recognize(total === 0)}
              >
                <Sparkles size={17} />
                {aiBusy
                  ? "IA analisando…"
                  : total === 0
                    ? "Testar IA"
                    : "Identificar com IA"}
              </button>
              <button
                type="button"
                className="primary"
                onClick={() => setImporting(true)}
              >
                <Upload size={17} />
                Importar Extratos
              </button>
            </div>
          )}
        </div>
        {historicalImport && (
          <HistoricalImport
            organizationId={organizationId}
            onClose={() => setHistoricalImport(false)}
            onDone={(count) => {
              setStatementId("");
              setState("all");
              setPage(1);
              setRefresh((value) => value + 1);
              setNotice(
                `${count.toLocaleString("pt-BR")} movimentos importados da base histórica.`,
              );
            }}
          />
        )}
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
        <section
          className={
            "panel listing" + (mode === "history" ? " history-listing" : "")
          }
        >
          <div className="transaction-toolbar">
            <div className="catalog-toolbar-title">
              <h2>Movimentos</h2>
              <span className="catalog-toolbar-count">{total} resultados</span>
            </div>
            <CatalogSearch value={query} onChange={setQuery} />
            <div className="transaction-state-filter">
              {mode === "history" && (
                <label className="sr-only" htmlFor="transaction-state">
                  Movimento
                </label>
              )}
              <FilterSelect
                id="transaction-state"
                ariaLabel={mode === "history" ? "Movimento" : undefined}
                value={state}
                options={states}
                onChange={(value) => {
                  setState(value);
                  setPage(1);
                }}
              />
            </div>
            <ClearFiltersButton
              onClick={() => {
                setQuery("");
                setSearch("");
                setAccount("");
                setStatementId("");
                setStart("");
                setEnd("");
                setDirection("");
                setCategoryFilter("");
                setSubcategoryFilter("");
                setPartyFilter("");
                setCostCenterFilter("");
                setCenterGroupFilter("");
                setState(mode === "history" ? "all" : "pending");
                setPage(1);
              }}
            />
          </div>
          <div className="transaction-filters">
            <div>
              <label htmlFor="transaction-account">Conta bancária</label>
              <FilterSelect
                id="transaction-account"
                value={account}
                options={[
                  { value: "", label: "Todas as contas" },
                  ...options("bank-accounts"),
                ]}
                onChange={(value) => {
                  setAccount(value);
                  setPage(1);
                }}
              />
            </div>
            {mode === "history" ? (
              <div>
                <label htmlFor="history-filter-cost-centers">
                  Centro de Custos
                </label>
                <FilterSelect
                  id="history-filter-cost-centers"
                  value={costCenterFilter}
                  options={[
                    { value: "", label: "Todos" },
                    ...(catalogs["cost-centers"] ?? [])
                      .filter(
                        (c) =>
                          !centerGroupFilter ||
                          filterIncludes(
                            centerGroupFilter,
                            c.cost_center_group_id,
                          ),
                      )
                      .map((c) => ({ value: c.id, label: String(c.name) })),
                  ]}
                  onChange={(value) => {
                    setCostCenterFilter(value);
                    setPage(1);
                  }}
                />
              </div>
            ) : (
              <div className="statement-filter">
                <label htmlFor="transaction-statement">Extrato</label>
                <FilterSelect
                  id="transaction-statement"
                  value={statementId}
                  options={[
                    { value: "", label: "Todos os extratos" },
                    ...statements.map((item) => ({
                      value: item.id,
                      label: item.account_label + " · " + item.file_name,
                    })),
                  ]}
                  onChange={(value) => {
                    setStatementId(value);
                    setPage(1);
                  }}
                />
              </div>
            )}
            <PeriodSelector
              historyOrganizationId={organizationId}
              historyRevision={refresh}
              historyAccountId={account || undefined}
              start={start}
              end={end}
              onChange={(range) => {
                setStart(range.start);
                setEnd(range.end);
                setPage(1);
              }}
            />
            <div>
              <label htmlFor="transaction-direction">
                {mode === "history" ? "Natureza" : "Movimento"}
              </label>
              <FilterSelect
                id="transaction-direction"
                value={direction}
                options={[
                  { value: "", label: "Créditos e débitos" },
                  { value: "CREDIT", label: "Créditos" },
                  { value: "DEBIT", label: "Débitos" },
                ]}
                onChange={(value) => {
                  setDirection(value);
                  setPage(1);
                }}
              />
            </div>
          </div>
          {mode === "history" && (
            <div className="history-dimension-filters">
              {mode === "history" && (
                <div>
                  <label htmlFor="history-filter-group">
                    Agrupamento de CC
                  </label>
                  <FilterSelect
                    id="history-filter-group"
                    value={centerGroupFilter}
                    options={[
                      { value: "", label: "Todos" },
                      ...options("cost-center-groups"),
                    ]}
                    onChange={(value) => {
                      setCenterGroupFilter(value);
                      setCostCenterFilter("");
                      setPage(1);
                    }}
                  />
                </div>
              )}

              {[
                {
                  key: "categories",
                  label: "Classificação",
                  value: categoryFilter,
                  change: (value: string) => {
                    setCategoryFilter(value);
                    setSubcategoryFilter("");
                  },
                },
                {
                  key: "subcategories",
                  label: "Subclassificação",
                  value: subcategoryFilter,
                  change: setSubcategoryFilter,
                },
                {
                  key: "parties",
                  label: "Cliente / Fornecedor",
                  value: partyFilter,
                  change: setPartyFilter,
                },
              ].map((filter) => (
                <div key={filter.key}>
                  <label htmlFor={"history-filter-" + filter.key}>
                    {filter.label}
                  </label>
                  <FilterSelect
                    id={"history-filter-" + filter.key}
                    value={filter.value}
                    options={[
                      { value: "", label: "Todos" },
                      ...(catalogs[filter.key] ?? [])
                        .filter(
                          (row) =>
                            filter.key !== "subcategories" ||
                            !categoryFilter ||
                            filterIncludes(categoryFilter, row.category_id),
                        )
                        .map((row) => ({
                          value: row.id,
                          label:
                            String(
                              row.name ||
                                row.display_name ||
                                row.label ||
                                row.code,
                            ) +
                            (filter.key === "subcategories" && !categoryFilter
                              ? " · " +
                                String(
                                  (catalogs.categories ?? []).find(
                                    (category) =>
                                      category.id === row.category_id,
                                  )?.name ?? "",
                                )
                              : ""),
                        })),
                    ]}
                    onChange={(value) => {
                      filter.change(value);
                      setPage(1);
                    }}
                  />
                </div>
              ))}
            </div>
          )}
          {mode === "import" && selection.toolbar}
          {loading ? (
            <p className="empty" role="status">
              Carregando movimentos…
            </p>
          ) : !rows.length ? (
            <div className="empty">
              <strong>Nenhum movimento nesta seleção</strong>
              <p>Importe um extrato ou ajuste os filtros para continuar.</p>
            </div>
          ) : (
            <div className="table-scroll">
              <table
                className={
                  "transactions-table" +
                  (mode === "history" ? " history-table" : "")
                }
              >
                {mode === "history" && (
                  <colgroup>
                    <col className="history-col-date" />
                    <col className="history-col-account" />
                    <col className="history-col-description" />
                    <col className="history-col-category" />
                    <col className="history-col-subcategory" />
                    <col className="history-col-amount" />
                    <col className="history-col-state" />
                    <col className="history-col-actions" />
                  </colgroup>
                )}
                <thead>
                  <tr>
                    {mode === "import" && selection.header}
                    {mode === "history" ? (
                      <>
                        <th scope="col" aria-sort={ariaSort("date")}>
                          {sortButton("date", "Data")}
                        </th>
                        <th scope="col" aria-sort={ariaSort("account")}>
                          {sortButton("account", "Conta")}
                        </th>
                      </>
                    ) : (
                      <th scope="col" aria-sort={ariaSort("date", "account")}>
                        <span className="transaction-sort-pair">
                          {sortButton("date", "Data")}
                          <span aria-hidden="true">/</span>
                          {sortButton("account", "Conta")}
                        </span>
                      </th>
                    )}
                    <th scope="col" aria-sort={ariaSort("description")}>
                      {sortButton(
                        "description",
                        mode === "history" ? "Histórico" : "Histórico do Banco",
                      )}
                    </th>
                    {mode === "history" && (
                      <>
                        <th scope="col" aria-sort={ariaSort("category")}>
                          {sortButton("category", "Classificação")}
                        </th>
                        <th scope="col" aria-sort={ariaSort("subcategory")}>
                          {sortButton("subcategory", "Subclassificação")}
                        </th>
                      </>
                    )}
                    <th data-numeric scope="col" aria-sort={ariaSort("amount")}>
                      {sortButton("amount", "Valor")}
                    </th>
                    <th scope="col" aria-sort={ariaSort("identification")}>
                      {sortButton(
                        "identification",
                        mode === "history" ? "Movimento" : "Identificação",
                      )}
                    </th>
                    <th>
                      <span
                        className={mode === "history" ? undefined : "sr-only"}
                      >
                        Ações
                      </span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => (
                    <tr
                      key={
                        row.import_file_id + "/" + row.source_row + "/" + row.id
                      }
                    >
                      {mode === "import" && selection.cell(row)}
                      <td>
                        {brazilDate(row.posted_on)}
                        {mode !== "history" && (
                          <small>{row.account_label}</small>
                        )}
                      </td>
                      {mode === "history" && (
                        <td className="history-account">{row.account_label}</td>
                      )}
                      <td className="transaction-description">
                        {row.raw_description}
                        {row.allocation_count > 0 && (
                          <small>
                            {row.allocation_count} parcelas · Ver distribuição
                            por cliente e centro de custos
                          </small>
                        )}
                        {!row.allocation_count &&
                          row.movement_kind !== "AUTOMATIC_PROCESS" &&
                          (row.party_name ||
                            row.customer_group_name ||
                            row.category_name ||
                            row.cost_center_name) && (
                            <small>
                              {[
                                row.party_name,
                                row.customer_group_name
                                  ? `Grupo: ${row.customer_group_name}`
                                  : null,
                                mode === "history" ? null : row.category_name,
                                row.cost_center_name,
                              ]
                                .filter(Boolean)
                                .join(" · ")}
                            </small>
                          )}
                        {row.notes && <small>{row.notes}</small>}
                        {row.planning_description && (
                          <small>
                            Vinculado a:{" "}
                            {row.allocation_count
                              ? "títulos da distribuição"
                              : row.planning_description}
                          </small>
                        )}
                      </td>
                      {mode === "history" && (
                        <>
                          <td>{row.category_name || "—"}</td>
                          <td>{row.subcategory_name || "—"}</td>
                        </>
                      )}
                      <td
                        data-numeric
                        className={
                          row.direction === "CREDIT"
                            ? "amount-credit"
                            : "amount-debit"
                        }
                      >
                        {brl(row.amount, row.direction)}
                      </td>
                      <td>
                        <div className="transaction-status-badges">
                          <span
                            className={
                              "transaction-state transaction-state-" +
                              (row.planning_description
                                ? "linked"
                                : [
                                      "AUTOMATIC_PROCESS",
                                      "INTERNAL_TRANSFER",
                                    ].includes(row.movement_kind ?? "")
                                  ? "neutral"
                                  : row.state)
                            }
                          >
                            {row.planning_description
                              ? "Vinculado"
                              : row.state === "identified"
                                ? row.movement_kind === "AUTOMATIC_PROCESS"
                                  ? "Processos Automáticos"
                                  : row.movement_kind === "INTERNAL_TRANSFER"
                                    ? "Transferência própria"
                                    : row.method === "PATTERN"
                                      ? "Automático"
                                      : "Identificado"
                                : row.state === "suggested"
                                  ? "Sugestão da IA"
                                  : row.state === "duplicate"
                                    ? "Já existente"
                                    : "Pendente"}
                          </span>
                          {row.rateio_count > 0 && (
                            <span className="transaction-state transaction-state-rateio">
                              Rateio
                            </span>
                          )}
                        </div>
                      </td>
                      <td>
                        <div className="row-actions">
                          <ActionButton
                            label={
                              !row.editable
                                ? "Ver detalhe"
                                : row.state === "identified"
                                  ? "Revisar"
                                  : "Identificar"
                            }
                            icon={
                              !row.editable
                                ? Eye
                                : row.state === "identified"
                                  ? Pencil
                                  : ListChecks
                            }
                            ariaLabel={
                              "Identificar movimento de " +
                              brazilDate(row.posted_on) +
                              " " +
                              row.raw_description
                            }
                            onClick={() =>
                              editorOnly ||
                              workspace?.tabs.some(
                                (t) =>
                                  t.record?.kind === "movement" &&
                                  t.record.id === row.id,
                              )
                                ? openRecord(row)
                                : edit(row)
                            }
                          />
                          {workspace && (
                            <ActionButton
                              label={`Abrir transação em nova aba · ${row.raw_description}`}
                              icon={ExternalLink}
                              onClick={() => openRecord(row)}
                            />
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {total > 100 && (
            <footer className="transaction-pagination">
              <button disabled={page === 1} onClick={() => setPage(page - 1)}>
                Anterior
              </button>
              <span>
                Página {page} de {Math.ceil(total / 100)}
              </span>
              <button
                disabled={page * 100 >= total}
                onClick={() => setPage(page + 1)}
              >
                Próxima
              </button>
            </footer>
          )}
        </section>
        {importing && (
          <Modal
            title="Importar Extratos"
            busy={busyImport}
            onClose={() => setImporting(false)}
          >
            <StatementImport
              organizationId={organizationId}
              onBusyChange={setBusyImport}
              onDone={(count, fileIds) => {
                setImporting(false);
                setState("pending");
                setPage(1);
                setQuery("");
                setAccount("");
                setStatementId(
                  count > 0 && fileIds.length === 1 ? fileIds[0] : "",
                );
                setStart("");
                setEnd("");
                setDirection("");
                setNotice(
                  count
                    ? count +
                        " movimentos importados. Prontos para identificar."
                    : "Nenhum movimento novo. Os registros existentes foram preservados.",
                );
                setRefresh((value) => value + 1);
                if (aiEnabled && count > 0) void recognize();
              }}
            />
          </Modal>
        )}
      </div>
      {selected && (
        <Modal
          key={selected.id}
          title={
            selected.state === "identified"
              ? "Revisar Identificação"
              : "Identificar Movimento"
          }
          busy={saving}
          onClose={() => setSelected(null)}
        >
          <div
            className={
              "transaction-original" + (linkMode ? " settlement-original" : "")
            }
          >
            <button
              type="button"
              disabled={!selected.editable}
              className="text-button"
              onClick={() =>
                askAssistant({
                  id: selected.id,
                  label: selected.raw_description,
                })
              }
            >
              Conversar sobre este lançamento
            </button>
            <div className="transaction-overview-actions">
              <button
                type="button"
                className="text-button transaction-overview"
                onClick={() => {
                  if (
                    editorOnly &&
                    pane?.record?.parentId &&
                    workspace?.tabs.some((t) => t.id === pane.record!.parentId)
                  ) {
                    workspace.activate(pane.record.parentId);
                    return;
                  }
                  setDetailList(true);
                  setSelected(null);
                }}
              >
                ← Voltar à visão geral
              </button>
              <button
                type="button"
                className="text-button"
                onClick={() => {
                  if (editorOnly && workspace) {
                    workspace.navigate("import", true, {
                      statementId: selected.import_file_id,
                      state: "all",
                    });
                    return;
                  }
                  setDetailList(true);
                  setStatementId(selected.import_file_id);
                  setState("all");
                  setAccount("");
                  setStart("");
                  setEnd("");
                  setDirection("");
                  setQuery("");
                  setPage(1);
                  setSelected(null);
                }}
              >
                Ver extrato completo
              </button>
            </div>
            <span>
              {brazilDate(selected.posted_on)} · {selected.account_label}
            </span>
            <strong>{selected.raw_description}</strong>
            <small>
              {selected.file_name} · Linha {selected.source_row}
            </small>
            <strong
              className={
                selected.direction === "CREDIT"
                  ? "amount-credit"
                  : "amount-debit"
              }
            >
              {brl(selected.amount, selected.direction)}
            </strong>
            <div className="transaction-header-footer">
              <small>
                Documento: {selected.raw_payload.documento || "Não informado"} ·
                Saldo informado:{" "}
                {selected.raw_payload.saldo == null
                  ? "Não informado"
                  : brl(selected.raw_payload.saldo)}
              </small>
              {selected.rateio_count > 0 && (
                <div className="transaction-header-action">
                  <button
                    type="button"
                    className="primary"
                    onClick={() => setRateioView(selected)}
                  >
                    Visualizar Rateio
                  </button>
                </div>
              )}
              {!linkMode &&
                selected.editable &&
                draft.movement_kind === "NORMAL" && (
                  <div className="transaction-header-action">
                    <button
                      type="button"
                      className="primary"
                      aria-expanded={linkMode}
                      aria-controls="previous-entry-panel"
                      onClick={() => setLinkMode(true)}
                    >
                      Identificar com Lançamento Prévio
                    </button>
                  </div>
                )}
            </div>
          </div>
          {selected.editable && (
            <EntryLinker
              key={selected.id}
              organizationId={organizationId}
              movement={selected}
              partyId={draft.party_id}
              initialFields={draft}
              catalogs={catalogs}
              enabled={linkMode}
              notes={draft.notes}
              onNotesChange={(value) =>
                setDraft((previous) => ({ ...previous, notes: value }))
              }
              onModeChange={setLinkMode}
              onDone={(message) => {
                window.dispatchEvent(
                  new CustomEvent("finare:transaction-changed", {
                    detail: { organizationId, id: selected.id },
                  }),
                );
                setNotice(message);
                setRefresh((value) => value + 1);
                setSelected(null);
              }}
            />
          )}
          {!linkMode &&
            selected.state !== "identified" &&
            selected.suggestion && (
              <div
                className={
                  "transaction-ai " +
                  (overallConfidence() === "HIGH"
                    ? "ai-confidence-high"
                    : "ai-confidence-review")
                }
              >
                <strong>
                  <Sparkles size={17} /> Sugestão da IA · Confiança{" "}
                  {overallConfidence() === "HIGH"
                    ? "alta"
                    : overallConfidence() === "MEDIUM"
                      ? "média"
                      : "baixa"}
                </strong>
                <p>{selected.reason}</p>
                <small>Confira os vínculos abaixo antes de salvar.</small>
                <div
                  className="ai-confidence-legend"
                  aria-label="Legenda das sugestões da IA"
                >
                  <span className="ai-legend-high">Azul · Alta confiança</span>
                  <span className="ai-legend-review">Amarelo · Revisar</span>
                </div>
                <button
                  type="button"
                  className="ai-recheck"
                  disabled={rechecking || saving}
                  onClick={() => void recheckSuggestion()}
                >
                  {rechecking ? "Analisando histórico…" : "Reavaliar sugestão"}
                </button>
              </div>
            )}
          {selected.editable ? (
            !linkMode && (
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  void save(!editorOnly);
                }}
              >
                <fieldset disabled={saving || rechecking}>
                  <div
                    className={
                      draft.movement_kind === "AUTOMATIC_PROCESS"
                        ? "fields automatic-process-fields"
                        : "fields"
                    }
                  >
                    <div className={"field" + aiClass("movement_kind")}>
                      <label htmlFor="movement-kind">
                        Tratamento do movimento
                        {aiBadge("movement_kind")}
                      </label>
                      <SearchSelect
                        id="movement-kind"
                        ariaLabel="Tratamento do movimento"
                        description={
                          aiClass("movement_kind")
                            ? "Sugestão da IA. Confira a confiança indicada na legenda antes de confirmar."
                            : undefined
                        }
                        value={draft.movement_kind}
                        options={[
                          {
                            value: "NORMAL",
                            label:
                              selected.direction === "CREDIT"
                                ? "Receita"
                                : "Despesa",
                          },
                          {
                            value: "AUTOMATIC_PROCESS",
                            label: "Processos Automáticos",
                          },
                          {
                            value: "INTERNAL_TRANSFER",
                            label: "Transferência entre contas próprias",
                          },
                        ]}
                        onChange={(value) => {
                          manualFields(
                            "movement_kind",
                            "category_id",
                            "subcategory_id",
                            ...(value === "AUTOMATIC_PROCESS"
                              ? ([
                                  "party_id",
                                  "cost_center_id",
                                ] as (keyof Draft)[])
                              : []),
                          );
                          setDraft((previous) => ({
                            ...previous,
                            movement_kind: value,
                            customer_group_id: "",
                            category_id: "",
                            subcategory_id: "",
                            ...(value === "AUTOMATIC_PROCESS"
                              ? { party_id: "", cost_center_id: "" }
                              : {}),
                          }));
                        }}
                      />
                    </div>
                    {draft.movement_kind !== "NORMAL" && (
                      <p className="transaction-neutral">
                        {draft.movement_kind === "AUTOMATIC_PROCESS"
                          ? "Processo automático neutro. Não exige classificação, subclassificação, centro de custos ou cliente/fornecedor. O registro original permanece no extrato, sem receita ou despesa gerencial."
                          : "Transferência entre contas próprias: tratamento neutro no consolidado. A classificação, se informada, deve ser neutra; os demais vínculos são opcionais."}
                      </p>
                    )}
                    {(draft.movement_kind === "AUTOMATIC_PROCESS"
                      ? []
                      : fieldLabels
                    ).map(([field, label, key]) => (
                      <div
                        className={"field" + aiClass(field as keyof Draft)}
                        key={field}
                      >
                        <label
                          className="identification-label"
                          htmlFor={"identify-" + field}
                        >
                          {label}
                          {aiBadge(field as keyof Draft)}
                        </label>
                        <SearchSelect
                          id={"identify-" + field}
                          ariaLabel={label}
                          description={
                            aiClass(field as keyof Draft)
                              ? "Sugestão da IA. Confira a confiança indicada na legenda antes de confirmar."
                              : undefined
                          }
                          value={draft[field as keyof Draft]}
                          required={
                            draft.movement_kind === "NORMAL" &&
                            field !== "party_id"
                          }
                          options={[
                            { value: "", label: "Selecione" },
                            ...(key === "subcategories"
                              ? (catalogs[key] ?? [])
                                  .filter(
                                    (row) =>
                                      row.active &&
                                      row.category_id === draft.category_id,
                                  )
                                  .map((row) => ({
                                    value: row.id,
                                    label: String(row.name),
                                  }))
                              : options(key)),
                          ]}
                          onChange={(value) => {
                            manualFields(
                              field as keyof Draft,
                              ...(field === "category_id"
                                ? (["subcategory_id"] as (keyof Draft)[])
                                : []),
                            );
                            setDraft((previous) => ({
                              ...previous,
                              [field]: value,
                              ...(field === "party_id" && value
                                ? { customer_group_id: "" }
                                : {}),
                              ...(field === "category_id"
                                ? { subcategory_id: "" }
                                : {}),
                            }));
                          }}
                        />
                      </div>
                    ))}
                    <div className="field complementary-field">
                      <label htmlFor="identification-complementary">
                        Descrição Complementar (opcional)
                      </label>
                      <textarea
                        id="identification-complementary"
                        aria-label="Descrição Complementar"
                        value={draft.notes}
                        onChange={(event) => {
                          manualFields("notes");
                          setDraft({ ...draft, notes: event.target.value });
                        }}
                        maxLength={4000}
                        rows={1}
                      />
                    </div>
                    {showCustomerGroup && (
                      <div
                        style={{ gridColumn: "1 / -1" }}
                        className={"field" + aiClass("customer_group_id")}
                      >
                        <label htmlFor="identify-customer-group">
                          Grupo de Clientes (opcional)
                          {aiBadge("customer_group_id")}
                        </label>
                        <SearchSelect
                          id="identify-customer-group"
                          ariaLabel="Grupo de Clientes (opcional)"
                          value={draft.customer_group_id}
                          options={[
                            { value: "", label: "Sem grupo" },
                            ...(catalogs["customer-groups"] ?? [])
                              .filter((g) => g.active)
                              .map((g) => ({
                                value: g.id,
                                label: String(g.name),
                              })),
                          ]}
                          onChange={(value) => {
                            manualFields("customer_group_id");
                            setDraft({ ...draft, customer_group_id: value });
                          }}
                        />
                        {draft.customer_group_id && (
                          <small>
                            Cliente/loja não identificado. Vinculado somente ao
                            grupo.
                          </small>
                        )}
                      </div>
                    )}
                  </div>
                  <div className="actions transaction-save">
                    <button className="primary" type="submit">
                      {saving
                        ? "Salvando…"
                        : editorOnly
                          ? "Salvar"
                          : "Salvar e próximo"}
                      <ArrowRight size={17} />
                    </button>
                    {!editorOnly && (
                      <button type="button" onClick={() => void save(false)}>
                        Salvar e fechar
                      </button>
                    )}
                  </div>
                </fieldset>
              </form>
            )
          ) : (
            <p className="notice">
              Esta linha foi desconsiderada na importação para evitar
              duplicidade. Os dados originais permanecem disponíveis para
              consulta.
            </p>
          )}
          {saveError && (
            <p className="error" role="alert">
              {saveError}
            </p>
          )}
        </Modal>
      )}
      {rateioView && (
        <AllocationMovementDetails
          key={organizationId + ":" + rateioView.id}
          organizationId={organizationId}
          transactionId={rateioView.id}
          onClose={() => setRateioView(null)}
        />
      )}
    </>
  );
}
