import { CenterGroupFilter, useCenterGroups } from "./cost-center-scope";
import { filterIncludes } from "./filter-select";
import { ClearFiltersButton } from "./clear-filters";
import { PeriodSelector } from "./period-selector";
import { planningToday } from "./planning-period-model";
import {
  AllocationResolutionCard,
  type AllocationResolution,
  type AllocationIssue,
} from "./allocation-resolution";
import { useEffect, useState } from "react";
import { Eye, Pencil, RotateCcw } from "lucide-react";
import { api } from "./api";
import { SearchSelect } from "./search-select";
import { ActionButton } from "./action-button";
import { Modal } from "./modal";
import { SortHeader, useTableSort } from "./table-sort";
import { brl } from "./currency";
import { brazilDate } from "./statement-import";
import "./allocation-rules.css";
import {
  AllocationScopePicker,
  type AllocationScope,
  type SourceRelation,
} from "./allocation-scope-picker";

type Catalog = {
  id: string;
  name: string;
  active: boolean;
  category_id?: string;
};
type Config = {
  id?: string;
  expected_version?: number;
  name: string;
  source_center_id: string;
  category_id: string;
  subcategory_id: string | null;
  scopes?: AllocationScope[];
  method: "EQUAL" | "CUSTOM" | "BASIS";
  targets: { center_id: string; percentage: string }[];
  explanation: string;
  window: number;
  basis_kind: "REVENUE" | "EXPENSE" | "SELECTED";
  basis_categories: string[];
  basis_subcategories: string[];
  active: boolean;
};
type Rule = { id: string; version: number; active: boolean; config: Config };
type Share = { center_id: string; amount: string; percentage: string };
type Example = {
  date: string;
  description?: string;
  amount: string;
  direction?: string;
  rule: Config;
  shares: Share[];
  resolution?: AllocationResolution;
  basis: {
    start: string;
    end: string;
    kind: string;
    values: Record<string, string>;
  } | null;
};
type Application = {
  id: string;
  created_at: string;
  amount: string;
  snapshot: Example;
  shares: Share[];
  reversed: boolean;
  latest: boolean;
};
type Data = {
  bounds?: { first: string | null; last: string | null };
  catalogs: {
    categories: Catalog[];
    subcategories: Catalog[];
    cost_centers: Catalog[];
    source_relations: SourceRelation[];
  };
  rules: Rule[];
  applications: Application[];
};
type Preview = {
  count: number;
  skipped: number;
  token: string;
  ready: boolean;
  total: string;
  destinations: Record<string, string>;
  examples: Example[];
  blocked: AllocationIssue[];
  resolved: Example[];
};
const METHODS = {
  EQUAL: "Divisão Igual",
  CUSTOM: "Percentuais Definidos",
  BASIS: "Base Histórica",
};
const normalized = (v: string) =>
  v
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
const fresh = (): Config => ({
  name: "",
  source_center_id: "",
  category_id: "",
  subcategory_id: null,
  method: "EQUAL",
  targets: [],
  explanation: "",
  window: 3,
  basis_kind: "REVENUE",
  basis_categories: [],
  basis_subcategories: [],
  active: true,
});

export function AllocationRulesPage({
  organizationId,
}: {
  organizationId: string;
}) {
  const path = "/organizations/" + organizationId + "/allocation-rules";
  const { groups: centerGroups, error: groupError } =
    useCenterGroups(organizationId);
  const [centerGroupFilter, setCenterGroupFilter] = useState("");
  const [sourceGroup, setSourceGroup] = useState("");
  const [targetGroup, setTargetGroup] = useState("");
  const [data, setData] = useState<Data | null>(null);
  const [form, setForm] = useState<Config | null>(null);
  useEffect(() => {
    setSourceGroup("");
    setTargetGroup("");
  }, [form?.id, !!form]);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [search, setSearch] = useState("");
  const [targetSearch, setTargetSearch] = useState("");
  const [basisSearch, setBasisSearch] = useState("");
  const [period, setPeriod] = useState({
    start: "",
    end: "",
    rule_id: "",
    replace_existing: false,
  });
  const [applying, setApplying] = useState(false);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [resolutions, setResolutions] = useState<AllocationResolution[]>([]);
  const [detail, setDetail] = useState<Application | null>(null);
  const [reversal, setReversal] = useState<Application | null>(null);
  const [reason, setReason] = useState("");
  const ruleSort = useTableSort("name");
  const appSort = useTableSort("created_at", "desc");
  async function load() {
    setData(
      await api<Data>(
        path +
          "?application_sort=" +
          appSort.order.field +
          "&application_order=" +
          appSort.order.direction,
      ),
    );
  }
  useEffect(() => {
    let active = true;
    api<Data>(
      path +
        "?application_sort=" +
        appSort.order.field +
        "&application_order=" +
        appSort.order.direction,
    )
      .then((v) => {
        if (active) setData(v);
      })
      .catch((e) => {
        if (active) setError((e as Error).message);
      });
    return () => {
      active = false;
    };
  }, [path, appSort.order.field, appSort.order.direction]);
  const name = (
    table: Exclude<keyof Data["catalogs"], "source_relations">,
    id: string | null,
  ) => data?.catalogs[table].find((r) => r.id === id)?.name ?? "—";
  const centerName = (id: string) => name("cost_centers", id);
  const scopeNames = (config: Config) =>
    [
      ...new Set(
        (config.scopes ?? [{ category_id: config.category_id }]).map((s) =>
          name("categories", s.category_id),
        ),
      ),
    ].join(" · ");
  function change(value: Config) {
    setForm(value);
    setError("");
  }
  function selectTarget(id: string) {
    if (!form) return;
    change({
      ...form,
      targets: form.targets.some((t) => t.center_id === id)
        ? form.targets.filter((t) => t.center_id !== id)
        : [...form.targets, { center_id: id, percentage: "0" }],
    });
  }
  async function save() {
    if (!form) return;
    setBusy(true);
    setError("");
    try {
      await api(path, {
        method: "POST",
        body: JSON.stringify({
          ...form,
          targets: form.targets.map((t) => ({
            ...t,
            percentage: t.percentage || "0",
          })),
        }),
      });
      setForm(null);
      setNotice("Critério salvo. Aplicações anteriores foram preservadas.");
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const periodPayload = (choices: AllocationResolution[] = resolutions) => ({
    ...period,
    start: period.start || data?.bounds?.first || planningToday(),
    end:
      period.end && period.end < planningToday() ? period.end : planningToday(),
    rule_id: period.rule_id || null,
    resolutions: choices,
  });
  async function simulate(choices: AllocationResolution[] = resolutions) {
    setBusy(true);
    setError("");
    setPreview(null);
    try {
      setPreview(
        await api<Preview>(path + "/preview", {
          method: "POST",
          body: JSON.stringify(periodPayload(choices)),
        }),
      );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function resolve(value: AllocationResolution) {
    const choices = [...resolutions.filter((r) => r.key !== value.key), value];
    setResolutions(choices);
    await simulate(choices);
  }
  async function apply() {
    if (!preview) return;
    setBusy(true);
    setError("");
    try {
      const result = await api<{ count: number }>(path + "/apply", {
        method: "POST",
        body: JSON.stringify({
          ...periodPayload(),
          token: preview.token,
          request_key: crypto.randomUUID(),
        }),
      });
      setApplying(false);
      setPreview(null);
      setNotice(
        result.count +
          " parcela(s) distribuída(s). O extrato original foi preservado.",
      );
      await load();
    } catch (e) {
      setError((e as Error).message);
      setPreview(null);
    } finally {
      setBusy(false);
    }
  }
  async function reverse() {
    if (!reversal) return;
    setBusy(true);
    setError("");
    try {
      await api(path + "/applications/" + reversal.id + "/reverse", {
        method: "POST",
        body: JSON.stringify({ reason }),
      });
      setReversal(null);
      setNotice("Aplicação revertida. O registro de auditoria foi preservado.");
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const head = (field: string, label: string, history = false) => (
    <SortHeader
      field={field}
      label={label}
      order={history ? appSort.order : ruleSort.order}
      onChange={history ? appSort.change : ruleSort.change}
    />
  );
  const selector = (
    id: string,
    label: string,
    value: string,
    options: { value: string; label: string }[],
    onChange: (value: string) => void,
  ) => (
    <div className="allocation-field">
      <label htmlFor={id}>{label}</label>
      <SearchSelect
        id={id}
        value={value}
        options={options}
        onChange={onChange}
      />
    </div>
  );
  const options = (
    table: Exclude<keyof Data["catalogs"], "source_relations">,
  ) =>
    data?.catalogs[table].map((r) => ({
      value: r.id,
      label: r.name + (r.active ? "" : " (inativo)"),
    })) ?? [];
  const percentTotal =
    form?.targets.reduce((sum, t) => sum + Number(t.percentage || 0), 0) ?? 0;
  const targetRows =
    data?.catalogs.cost_centers.filter(
      (c) =>
        (c.active || form?.targets.some((t) => t.center_id === c.id)) &&
        (!targetGroup ||
          centerGroups.some(
            (g) =>
              filterIncludes(targetGroup, g.id) && g.member_ids.includes(c.id),
          )) &&
        normalized(c.name).includes(normalized(targetSearch)),
    ) ?? [];
  const canSave =
    form &&
    form.name.trim() &&
    form.source_center_id &&
    form.category_id &&
    (!form.active ||
      (
        form.scopes ?? [
          {
            category_id: form.category_id,
            subcategory_id: form.subcategory_id,
          },
        ]
      ).every((s) =>
        data?.catalogs.source_relations.some(
          (r) =>
            r.source_center_id === form.source_center_id &&
            r.category_id === s.category_id &&
            (!s.subcategory_id || r.subcategory_id === s.subcategory_id),
        ),
      )) &&
    form.targets.length &&
    (form.method !== "CUSTOM" ||
      (Math.abs(percentTotal - 100) < 0.00001 && form.explanation.trim())) &&
    (form.method !== "BASIS" ||
      form.basis_kind !== "SELECTED" ||
      form.basis_categories.length ||
      form.basis_subcategories.length);
  function examples(rows: Example[]) {
    return rows.map((example, index) => (
      <details key={index} className="allocation-example">
        <summary>
          {brazilDate(example.date)} ·{" "}
          {example.description ?? example.rule.name} ·{" "}
          {brl(
            String(
              Number(example.amount) * (example.direction === "DEBIT" ? -1 : 1),
            ),
          )}
        </summary>
        {example.basis && (
          <p>
            Base: {brazilDate(example.basis.start)} a{" "}
            {brazilDate(example.basis.end)} ·{" "}
            {example.resolution?.method === "CURRENT_MONTH"
              ? "mês do lançamento, confirmado pelo operador"
              : "meses completos anteriores ao movimento"}
            .
          </p>
        )}
        <div className="allocation-share-grid">
          {example.shares.map((s) => (
            <div key={s.center_id}>
              <strong>{centerName(s.center_id)}</strong>
              <span>
                {Number(s.percentage).toLocaleString("pt-BR", {
                  maximumFractionDigits: 2,
                })}
                % ·{" "}
                {brl(
                  String(
                    Number(s.amount) * (example.direction === "DEBIT" ? -1 : 1),
                  ),
                )}
              </span>
              {example.basis && (
                <small>
                  Base: {brl(example.basis.values[s.center_id] ?? "0")}
                </small>
              )}
            </div>
          ))}
        </div>
        {example.resolution && (
          <p>
            Exceção confirmada pelo operador:{" "}
            {example.resolution.method === "CURRENT_MONTH"
              ? "usar base do mês do lançamento"
              : "percentuais manuais"}
            . {example.resolution.explanation}
          </p>
        )}
        {example.rule.explanation && <p>{example.rule.explanation}</p>}
      </details>
    ));
  }
  return (
    <section className="allocation-page">
      <header className="page-heading">
        <div>
          <h1>Critérios de Rateio</h1>
          <p>
            Defina a origem, os destinos e como distribuir os valores
            realizados.
          </p>
        </div>
        <div className="actions">
          <button
            className="primary"
            disabled={!data || busy}
            onClick={() => {
              setForm(fresh());
              void load().catch((e) => setError((e as Error).message));
              setTargetSearch("");
              setBasisSearch("");
              setError("");
            }}
          >
            Novo Critério
          </button>
          <button
            className="primary"
            disabled={!data?.rules.some((r) => r.active) || busy}
            onClick={() => {
              setResolutions([]);
              setApplying(true);
              setPreview(null);
              setError("");
            }}
          >
            Aplicar ao Histórico
          </button>
        </div>
      </header>
      {groupError && (
        <p className="error" role="alert">
          {groupError}
        </p>
      )}
      {notice && (
        <p className="statement-layout-note" role="status">
          {notice}
        </p>
      )}
      {!form && !applying && !reversal && error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <div className="panel">
        <div className="allocation-toolbar">
          <strong>Critérios Cadastrados</strong>
          <input
            aria-label="Pesquisar critérios"
            placeholder="Pesquisar critério, origem ou classificação…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <CenterGroupFilter
            groups={centerGroups}
            value={centerGroupFilter}
            onChange={setCenterGroupFilter}
          />
          <ClearFiltersButton
            onClick={() => {
              setSearch("");
              setCenterGroupFilter("");
            }}
          />
        </div>
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                {head("name", "Critério")}
                {head("source", "Origem")}
                {head("category", "Classificação / Subclassificação")}
                {head("method", "Distribuição")}
                {head("active", "Situação")}
                <th>Ações</th>
              </tr>
            </thead>
            <tbody>
              {ruleSort
                .sorted(
                  (data?.rules ?? []).filter(
                    (r) =>
                      (!centerGroupFilter ||
                        centerGroups.some(
                          (g) =>
                            filterIncludes(centerGroupFilter, g.id) &&
                            g.member_ids.includes(r.config.source_center_id),
                        )) &&
                      normalized(
                        r.config.name +
                          centerName(r.config.source_center_id) +
                          scopeNames(r.config),
                      ).includes(normalized(search)),
                  ),
                  (r, field) =>
                    field === "source"
                      ? centerName(r.config.source_center_id)
                      : field === "category"
                        ? scopeNames(r.config)
                        : field === "method"
                          ? METHODS[r.config.method]
                          : field === "active"
                            ? r.active
                            : r.config.name,
                )
                .map((r) => (
                  <tr key={r.id}>
                    <td>
                      <strong>{r.config.name}</strong>
                      <small>Versão {r.version}</small>
                    </td>
                    <td>{centerName(r.config.source_center_id)}</td>
                    <td>
                      <span title={scopeNames(r.config)}>
                        {new Set(
                          (
                            r.config.scopes ?? [
                              { category_id: r.config.category_id },
                            ]
                          ).map((s) => s.category_id),
                        ).size > 1
                          ? new Set(r.config.scopes?.map((s) => s.category_id))
                              .size + " classificações"
                          : scopeNames(r.config)}
                      </span>
                      <small>
                        {r.config.scopes && r.config.scopes.length > 1
                          ? r.config.scopes.length + " seleções"
                          : r.config.subcategory_id
                            ? name("subcategories", r.config.subcategory_id)
                            : "Toda a classificação"}
                      </small>
                    </td>
                    <td>
                      {METHODS[r.config.method]}
                      <small>
                        {r.config.targets.length} destino(s)
                        {r.config.method === "BASIS"
                          ? " · " + r.config.window + " mês(es) anteriores"
                          : ""}
                      </small>
                    </td>
                    <td>{r.active ? "Ativo" : "Inativo"}</td>
                    <td>
                      <ActionButton
                        label="Editar critério"
                        ariaLabel={"Editar " + r.config.name}
                        icon={Pencil}
                        onClick={() => {
                          setForm({
                            ...r.config,
                            id: r.id,
                            expected_version: r.version,
                          });
                          setTargetSearch("");
                          setError("");
                        }}
                      />
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
        {data && !data.rules.length && (
          <p className="allocation-empty">
            Nenhum critério cadastrado. Escolha um centro de origem e os
            destinos para começar.
          </p>
        )}
      </div>
      <p className="muted">
        A regra específica da subclassificação prevalece sobre a classificação
        inteira na mesma origem. Alterar um critério não recalcula o histórico.
      </p>
      <details className="panel">
        <summary>Aplicações e Auditoria</summary>
        <p>
          Até 100 aplicações, ordenadas conforme o cabeçalho. A reversão mantém
          o registro original.
        </p>
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                {head("created_at", "Aplicação", true)}
                {head("name", "Critério", true)}
                {head("amount", "Valor Distribuído", true)}
                {head("reversed", "Situação", true)}
                <th>Ações</th>
              </tr>
            </thead>
            <tbody>
              {data?.applications.map((a) => (
                <tr key={a.id}>
                  <td>{new Date(a.created_at).toLocaleString("pt-BR")}</td>
                  <td>
                    {a.snapshot.rule.name}
                    <small>Movimento de {brazilDate(a.snapshot.date)}</small>
                  </td>
                  <td data-numeric>
                    {brl(
                      String(
                        Number(a.amount) *
                          (a.snapshot.direction === "DEBIT" ? -1 : 1),
                      ),
                    )}
                  </td>
                  <td>
                    {a.reversed
                      ? "Revertida"
                      : a.latest
                        ? "Aplicada"
                        : "Substituída"}
                  </td>
                  <td>
                    <div className="actions">
                      <ActionButton
                        label="Ver distribuição"
                        icon={Eye}
                        onClick={() => setDetail(a)}
                      />
                      <ActionButton
                        label="Reverter aplicação"
                        icon={RotateCcw}
                        disabled={a.reversed || !a.latest}
                        onClick={() => {
                          setReversal(a);
                          setReason("");
                          setError("");
                        }}
                      />
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
      {form && data && (
        <Modal
          title={
            form.id ? "Editar Critério de Rateio" : "Novo Critério de Rateio"
          }
          busy={busy}
          onClose={() => setForm(null)}
        >
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void save();
            }}
          >
            <fieldset disabled={busy} className="allocation-form">
              <CenterGroupFilter
                groups={centerGroups}
                value={sourceGroup}
                onChange={(v) => {
                  setSourceGroup(v);
                  change({
                    ...form,
                    source_center_id: "",
                    category_id: "",
                    subcategory_id: null,
                    scopes: [],
                  });
                }}
              />
              <div className="allocation-form-grid">
                {selector(
                  "allocation-source",
                  "Centro de Custos de Origem",
                  form.source_center_id,
                  options("cost_centers").filter(
                    (c) =>
                      !sourceGroup ||
                      centerGroups.some(
                        (g) =>
                          filterIncludes(sourceGroup, g.id) &&
                          g.member_ids.includes(c.value),
                      ),
                  ),
                  (v) =>
                    change({
                      ...form,
                      source_center_id: v,
                      category_id: "",
                      subcategory_id: null,
                      scopes: [],
                    }),
                )}
                <label>
                  Nome do critério
                  <input
                    required
                    maxLength={100}
                    value={form.name}
                    onChange={(e) => change({ ...form, name: e.target.value })}
                  />
                </label>
              </div>
              <AllocationScopePicker
                key={(form.id ?? "new") + ":" + form.source_center_id}
                origin={form.source_center_id}
                occupied={data.rules
                  .filter(
                    (r) =>
                      r.active &&
                      r.id !== form.id &&
                      r.config.source_center_id === form.source_center_id,
                  )
                  .flatMap((r) =>
                    (
                      r.config.scopes ?? [
                        {
                          category_id: r.config.category_id,
                          subcategory_id: r.config.subcategory_id,
                        },
                      ]
                    ).map((scope) => ({ ...scope, name: r.config.name })),
                  )}
                categories={data.catalogs.categories}
                subcategories={data.catalogs.subcategories}
                relations={data.catalogs.source_relations}
                value={
                  form.scopes ??
                  (form.category_id
                    ? [
                        {
                          category_id: form.category_id,
                          subcategory_id: form.subcategory_id,
                        },
                      ]
                    : [])
                }
                onChange={(scopes) =>
                  change({
                    ...form,
                    scopes,
                    category_id: scopes[0]?.category_id ?? "",
                    subcategory_id: scopes[0]?.subcategory_id ?? null,
                  })
                }
              />
              <section className="allocation-targets">
                <strong>Centros de Custos de Destino</strong>
                <CenterGroupFilter
                  groups={centerGroups}
                  value={targetGroup}
                  onChange={setTargetGroup}
                />
                <div className="allocation-toolbar">
                  <input
                    aria-label="Pesquisar centros de destino"
                    placeholder="Pesquisar centros de custos…"
                    value={targetSearch}
                    onChange={(e) => setTargetSearch(e.target.value)}
                  />
                  <button
                    type="button"
                    onClick={() =>
                      change({
                        ...form,
                        targets: [
                          ...form.targets,
                          ...targetRows
                            .filter(
                              (c) =>
                                !form.targets.some((t) => t.center_id === c.id),
                            )
                            .map((c) => ({ center_id: c.id, percentage: "0" })),
                        ],
                      })
                    }
                  >
                    Selecionar Filtrados
                  </button>
                  <button
                    type="button"
                    onClick={() => change({ ...form, targets: [] })}
                  >
                    Limpar Seleção
                  </button>
                </div>
                <div
                  className="allocation-target-list"
                  data-custom={form.method === "CUSTOM"}
                >
                  {targetRows.map((c) => {
                    const selected = form.targets.find(
                      (t) => t.center_id === c.id,
                    );
                    return (
                      <div key={c.id} className="allocation-target">
                        <label>
                          <input
                            type="checkbox"
                            checked={!!selected}
                            onChange={() => selectTarget(c.id)}
                          />
                          <span>{c.name}</span>
                        </label>
                        {form.method === "CUSTOM" && selected && (
                          <input
                            aria-label={"Percentual para " + c.name}
                            type="number"
                            min="0"
                            max="100"
                            step="0.0001"
                            value={selected.percentage}
                            onClick={(e) => e.stopPropagation()}
                            onChange={(e) =>
                              change({
                                ...form,
                                targets: form.targets.map((t) =>
                                  t.center_id === c.id
                                    ? { ...t, percentage: e.target.value }
                                    : t,
                                ),
                              })
                            }
                          />
                        )}
                        {form.method === "CUSTOM" && selected && <span>%</span>}
                      </div>
                    );
                  })}
                </div>
                <small>
                  {form.targets.length} destino(s) selecionado(s)
                  {form.method === "CUSTOM"
                    ? " · Total: " + percentTotal.toLocaleString("pt-BR") + "%"
                    : ""}
                </small>
              </section>
              {selector(
                "allocation-method",
                "Critério de Distribuição",
                form.method,
                Object.entries(METHODS).map(([value, label]) => ({
                  value,
                  label,
                })),
                (v) => change({ ...form, method: v as Config["method"] }),
              )}
              {form.method === "EQUAL" && (
                <p>
                  O valor será dividido igualmente entre os destinos. Diferenças
                  de centavos serão distribuídas sem alterar o total.
                </p>
              )}
              {form.method === "BASIS" && (
                <>
                  <div className="allocation-form-grid">
                    {selector(
                      "allocation-window",
                      "Período da Base",
                      String(form.window),
                      [1, 3, 6, 9, 12].map((v) => ({
                        value: String(v),
                        label:
                          v === 1
                            ? "Mês anterior"
                            : "Últimos " + v + " meses completos",
                      })),
                      (v) => change({ ...form, window: Number(v) }),
                    )}
                    {selector(
                      "allocation-basis",
                      "Base de Distribuição",
                      form.basis_kind,
                      [
                        { value: "REVENUE", label: "Receitas Totais" },
                        { value: "EXPENSE", label: "Despesas Totais" },
                        {
                          value: "SELECTED",
                          label: "Classificações / Subclassificações",
                        },
                      ],
                      (v) =>
                        change({
                          ...form,
                          basis_kind: v as Config["basis_kind"],
                        }),
                    )}
                  </div>
                  <p>
                    A participação de cada destino será calculada pelos valores
                    realizados nesse centro, nos meses completos anteriores ao
                    mês do movimento. Bases zeradas exigem revisão e não são
                    presumidas.
                  </p>
                  {form.basis_kind === "SELECTED" && (
                    <section className="allocation-basis">
                      <input
                        aria-label="Pesquisar base de distribuição"
                        placeholder="Pesquisar classificação ou subclassificação…"
                        value={basisSearch}
                        onChange={(e) => setBasisSearch(e.target.value)}
                      />
                      {data.catalogs.categories
                        .filter((c) =>
                          normalized(
                            c.name +
                              data.catalogs.subcategories
                                .filter((s) => s.category_id === c.id)
                                .map((s) => s.name)
                                .join(" "),
                          ).includes(normalized(basisSearch)),
                        )
                        .map((c) => (
                          <details key={c.id} open={!!basisSearch}>
                            <summary>{c.name}</summary>
                            <label>
                              <input
                                type="checkbox"
                                checked={form.basis_categories.includes(c.id)}
                                onChange={() =>
                                  change({
                                    ...form,
                                    basis_categories:
                                      form.basis_categories.includes(c.id)
                                        ? form.basis_categories.filter(
                                            (id) => id !== c.id,
                                          )
                                        : [...form.basis_categories, c.id],
                                  })
                                }
                              />
                              Toda a classificação
                            </label>
                            {data.catalogs.subcategories
                              .filter((s) => s.category_id === c.id)
                              .map((s) => (
                                <label
                                  className="allocation-basis-child"
                                  key={s.id}
                                >
                                  <input
                                    type="checkbox"
                                    disabled={form.basis_categories.includes(
                                      c.id,
                                    )}
                                    checked={
                                      form.basis_categories.includes(c.id) ||
                                      form.basis_subcategories.includes(s.id)
                                    }
                                    onChange={() =>
                                      change({
                                        ...form,
                                        basis_subcategories:
                                          form.basis_subcategories.includes(
                                            s.id,
                                          )
                                            ? form.basis_subcategories.filter(
                                                (id) => id !== s.id,
                                              )
                                            : [
                                                ...form.basis_subcategories,
                                                s.id,
                                              ],
                                      })
                                    }
                                  />
                                  {s.name}
                                </label>
                              ))}
                          </details>
                        ))}
                    </section>
                  )}
                </>
              )}
              <label>
                Explicação do Critério
                {form.method === "CUSTOM" ? " (obrigatória)" : " (opcional)"}
                <textarea
                  value={form.explanation}
                  maxLength={2000}
                  required={form.method === "CUSTOM"}
                  onChange={(e) =>
                    change({ ...form, explanation: e.target.value })
                  }
                />
              </label>
              <label className="allocation-check">
                <input
                  type="checkbox"
                  checked={form.active}
                  onChange={(e) =>
                    change({ ...form, active: e.target.checked })
                  }
                />
                Critério Ativo
              </label>
              <p className="muted">
                Aplica-se às futuras identificações confirmadas pelo operador.
                Para movimentos já identificados, use Aplicar ao Histórico.
              </p>
              {error && (
                <p className="error" role="alert">
                  {error}
                </p>
              )}
              <div className="actions">
                <button className="primary" disabled={!canSave || busy}>
                  Salvar Critério
                </button>
                <button type="button" onClick={() => setForm(null)}>
                  Cancelar
                </button>
              </div>
            </fieldset>
          </form>
        </Modal>
      )}
      {applying && data && (
        <Modal
          title="Aplicar Rateio ao Histórico"
          busy={busy}
          onClose={() => setApplying(false)}
        >
          <div className="allocation-form">
            <PeriodSelector
              historyOrganizationId={organizationId}
              minDate={data.bounds?.first ?? undefined}
              maxDate={planningToday()}
              start={period.start}
              end={period.end}
              onChange={(range) => {
                setPeriod({ ...period, ...range });
                setResolutions([]);
                setPreview(null);
              }}
            />
            <ClearFiltersButton
              onClick={() => {
                setPeriod((old) => ({
                  ...old,
                  start: "",
                  end: "",
                  rule_id: "",
                }));
                setResolutions([]);
                setPreview(null);
              }}
            />
            <small>
              Todo Período considera o histórico disponível. Somente movimentos
              realizados até hoje são incluídos.
            </small>
            {selector(
              "allocation-rule-filter",
              "Critério",
              period.rule_id,
              [
                { value: "", label: "Todos os Critérios Ativos" },
                ...data.rules
                  .filter((r) => r.active)
                  .map((r) => ({ value: r.id, label: r.config.name })),
              ],
              (v) => {
                setResolutions([]);
                setPeriod({ ...period, rule_id: v });
                setPreview(null);
              },
            )}
            <label className="allocation-check">
              <input
                type="checkbox"
                checked={period.replace_existing}
                onChange={(e) => {
                  setResolutions([]);
                  setPeriod({ ...period, replace_existing: e.target.checked });
                  setPreview(null);
                }}
              />
              Reaplicar também aos movimentos já distribuídos
            </label>
            <button
              className="primary"
              disabled={busy}
              onClick={() => void simulate()}
            >
              Simular Distribuição
            </button>
            {preview && (
              <>
                <div className="statement-layout-note">
                  <strong>
                    {preview.count} parcela(s) · {brl(preview.total)}
                  </strong>
                  <p>
                    {preview.skipped} já aplicada(s) preservada(s).{" "}
                    {preview.blocked.filter((b) => !b.deferred).length} para
                    resolver ·{" "}
                    {preview.blocked.filter((b) => b.deferred).length}{" "}
                    deixada(s) pendente(s).
                  </p>
                </div>
                <div className="allocation-share-grid">
                  {Object.entries(preview.destinations).map(([id, value]) => (
                    <div key={id}>
                      <strong>{centerName(id)}</strong>
                      <span>{brl(value)}</span>
                    </div>
                  ))}
                </div>
                {!!preview.blocked.length && (
                  <section aria-label="Resolver Pendências de Rateio">
                    <h3>Como deseja tratar estes lançamentos?</h3>
                    <p>
                      Escolha uma solução por caso. Para continuar com os
                      demais, deixe os casos sem definição pendentes.
                    </p>
                    <button
                      disabled={
                        busy || preview.blocked.every((b) => b.deferred)
                      }
                      onClick={() => {
                        const keys = new Set(preview.blocked.map((b) => b.key));
                        const choices = [
                          ...resolutions.filter((r) => !keys.has(r.key)),
                          ...preview.blocked.map((b) => ({
                            key: b.key,
                            method: "SKIP" as const,
                          })),
                        ];
                        setResolutions(choices);
                        void simulate(choices);
                      }}
                    >
                      Deixar Todos Estes Casos Pendentes
                    </button>
                    {preview.blocked.map((b) => (
                      <AllocationResolutionCard
                        key={b.key}
                        issue={b}
                        centerName={centerName}
                        busy={busy}
                        onResolve={(value) => void resolve(value)}
                      />
                    ))}
                  </section>
                )}
                {!!preview.resolved?.length && (
                  <details>
                    <summary>
                      {preview.resolved.length} exceção(ões) definida(s) para
                      este lote
                    </summary>
                    {preview.resolved.map((r, i) => (
                      <div key={i}>
                        <strong>
                          {brazilDate(r.date)} · {r.description}
                        </strong>
                        <p>
                          {r.resolution?.method === "CURRENT_MONTH"
                            ? "Base do mês do lançamento"
                            : "Percentuais informados pelo operador"}
                        </p>
                        <button
                          disabled={busy}
                          onClick={() => {
                            const choices = resolutions.filter(
                              (v) => v.key !== r.resolution?.key,
                            );
                            setResolutions(choices);
                            void simulate(choices);
                          }}
                        >
                          Rever Solução
                        </button>
                      </div>
                    ))}
                  </details>
                )}
                {!preview.count && !preview.blocked.length && (
                  <p>
                    Nenhum movimento elegível neste período. Confira origem,
                    classificação e identificação.
                  </p>
                )}
                <details>
                  <summary>Conferir Exemplos e Bases de Cálculo</summary>
                  {examples(preview.examples)}
                </details>
                <p>
                  Somente a distribuição gerencial será alterada. Os movimentos
                  e saldos bancários permanecem preservados.
                </p>
                <button
                  className="primary"
                  disabled={busy || !preview.ready}
                  onClick={() => void apply()}
                >
                  Confirmar Aplicação
                </button>
              </>
            )}
            {error && (
              <p className="error" role="alert">
                {error}
              </p>
            )}
          </div>
        </Modal>
      )}
      {detail && (
        <Modal title="Distribuição Aplicada" onClose={() => setDetail(null)}>
          <p>
            {detail.snapshot.rule.name} ·{" "}
            {detail.reversed ? "Revertida" : "Registro preservado"}
          </p>
          {examples([{ ...detail.snapshot, shares: detail.shares }])}
        </Modal>
      )}
      {reversal && (
        <Modal
          title="Reverter Aplicação"
          busy={busy}
          onClose={() => setReversal(null)}
        >
          <div className="allocation-form">
            <p>
              A distribuição deste movimento voltará aos dados de origem. A
              auditoria será preservada.
            </p>
            <label>
              Motivo
              <textarea
                value={reason}
                maxLength={2000}
                onChange={(e) => setReason(e.target.value)}
              />
            </label>
            {error && (
              <p className="error" role="alert">
                {error}
              </p>
            )}
            <button
              className="primary"
              disabled={busy || !reason.trim()}
              onClick={() => void reverse()}
            >
              Confirmar Reversão
            </button>
          </div>
        </Modal>
      )}
    </section>
  );
}
