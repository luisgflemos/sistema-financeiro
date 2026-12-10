import { SearchSelect } from "./search-select";
import { FilterSelect, filterIncludes } from "./filter-select";
import { useState } from "react";
import { SlidersHorizontal, RotateCcw } from "lucide-react";
import { CatalogSearch } from "./catalog-search";
import { brl } from "./currency";
import { PlanningPeriodPicker, type PlanningPeriod } from "./planning-period";
import type { RecordData } from "./catalogs";

export type PlanningFilters = {
  account_id: string;
  category_id: string;
  subcategory_id: string;
  cost_center_id: string;
  cost_center_group_id: string;
  party_id: string;
  date_basis: string;
  estimated_value: string;
  import_source: string;
};
export const emptyPlanningFilters: PlanningFilters = {
  account_id: "",
  category_id: "",
  subcategory_id: "",
  cost_center_id: "",
  cost_center_group_id: "",
  party_id: "",
  date_basis: "due_on",
  estimated_value: "",
  import_source: "",
};
export type PlanningOverview = Record<
  string,
  { count: number; receivable: string; payable: string; net: string }
>;
export function PlanningHeader({
  period,
  onPeriod,
  query,
  onQuery,
  filters,
  onFilters,
  state,
  onState,
  direction,
  onDirection,
  catalogs,
  overview,
  total,
  loading,
  onClear,
}: {
  period: PlanningPeriod;
  onPeriod: (value: PlanningPeriod) => void;
  query: string;
  onQuery: (value: string) => void;
  filters: PlanningFilters;
  onFilters: (value: PlanningFilters) => void;
  state: string;
  onState: (value: string) => void;
  direction: string;
  onDirection: (value: string) => void;
  catalogs: Record<string, RecordData[]>;
  overview: PlanningOverview;
  total: number;
  loading: boolean;
  onClear: () => void;
}) {
  const [more, setMore] = useState(false);
  const opts = (key: string) => [
    { value: "", label: "Todas" },
    ...(catalogs[key] ?? [])
      .filter(
        (r) =>
          (key !== "cost-centers" ||
            !filters.cost_center_group_id ||
            filterIncludes(
              filters.cost_center_group_id,
              r.cost_center_group_id,
            )) &&
          (key !== "subcategories" ||
            !filters.category_id ||
            filterIncludes(filters.category_id, r.category_id)),
      )
      .map((r) => ({
        value: r.id,
        label:
          String(r.label ?? r.display_name ?? r.name) +
          (r.active === false ? " (inativo)" : ""),
      })),
  ];
  const select = (
    label: string,
    value: string,
    options: { value: string; label: string }[],
    onChange: (v: string) => void,
  ) => {
    const FilterControl =
      label === "Data do Período" ? SearchSelect : FilterSelect;
    return (
      <div className="planning-header-field">
        <label>{label}</label>
        <FilterControl
          ariaLabel={label}
          value={value}
          options={options}
          onChange={onChange}
        />
      </div>
    );
  };
  const titles = [
    { key: "overdue", label: "Vencidos", state: "overdue" },
    { key: "due_today", label: "Vencem Hoje", state: "due_today" },
    { key: "upcoming", label: "A Vencer", state: "upcoming" },
    {
      key: "realized",
      label:
        direction === "CREDIT"
          ? "Recebidos"
          : direction === "DEBIT"
            ? "Pagos"
            : "Realizados",
      state: "with_payments",
    },
    { key: "total", label: "Total do Período", state: "active" },
  ];
  return (
    <header className="planning-header">
      <div className="planning-header-main">
        <PlanningPeriodPicker value={period} onChange={onPeriod} />
        <div className="planning-header-field">
          <label>Pesquisar no período</label>
          <CatalogSearch value={query} onChange={onQuery} />
        </div>
        {select(
          "Situação dos lançamentos",
          state,
          [
            { value: "active", label: "Sem cancelados" },
            { value: "operational", label: "Sem cancelados e perdas" },
            { value: "all", label: "Todas as situações" },
            { value: "overdue", label: "Vencido" },
            { value: "due_today", label: "Vencem hoje" },
            { value: "upcoming", label: "A vencer" },
            { value: "paid", label: "Baixado" },
            {
              value: "with_payments",
              label: "Com pagamentos / recebimentos",
            },
            { value: "partial", label: "Com baixa parcial" },
            { value: "loss", label: "Perda" },
            { value: "cancelled", label: "Cancelado" },
          ],
          onState,
        )}
        {select(
          "Natureza dos lançamentos",
          direction,
          [
            { value: "", label: "Receitas e despesas" },
            { value: "CREDIT", label: "Receitas" },
            { value: "DEBIT", label: "Despesas" },
          ],
          onDirection,
        )}
        <button
          className="planning-more-button"
          type="button"
          aria-expanded={more}
          aria-controls="planning-more-filters"
          onClick={() => setMore(!more)}
        >
          <SlidersHorizontal size={17} />
          {more ? "Menos Filtros" : "Mais Filtros"}
        </button>
      </div>
      <div className="planning-header-secondary">
        <button type="button" className="planning-clear" onClick={onClear}>
          <RotateCcw size={15} />
          Limpar Filtros
        </button>
        <span>
          {loading ? "Atualizando lançamentos…" : total + " registros"}
        </span>
      </div>
      {more && (
        <div className="planning-more-filters" id="planning-more-filters">
          {select(
            "Conta Bancária",
            filters.account_id,
            opts("bank-accounts"),
            (v) => onFilters({ ...filters, account_id: v }),
          )}
          {select(
            "Classificação",
            filters.category_id,
            opts("categories"),
            (v) =>
              onFilters({ ...filters, category_id: v, subcategory_id: "" }),
          )}
          {select(
            "Subclassificação",
            filters.subcategory_id,
            opts("subcategories"),
            (v) => onFilters({ ...filters, subcategory_id: v }),
          )}
          {select(
            "Agrupamento de Centros de Custos",
            filters.cost_center_group_id,
            opts("cost-center-groups"),
            (v) =>
              onFilters({
                ...filters,
                cost_center_group_id: v,
                cost_center_id: "",
              }),
          )}
          {select(
            "Centro de Custos",
            filters.cost_center_id,
            opts("cost-centers"),
            (v) => onFilters({ ...filters, cost_center_id: v }),
          )}
          {select(
            "Cliente / Fornecedor",
            filters.party_id,
            opts("parties"),
            (v) => onFilters({ ...filters, party_id: v }),
          )}
          {select(
            "Data do Período",
            filters.date_basis,
            [
              { value: "due_on", label: "Vencimento Original" },
              { value: "expected_on", label: "Data Prevista (com revisão)" },
            ],
            (v) => onFilters({ ...filters, date_basis: v }),
          )}
          {select(
            "Origem dos Títulos",
            filters.import_source,
            [
              { value: "", label: "Todas" },
              { value: "Conta Azul", label: "Conta Azul" },
              { value: "Sem Conta Azul", label: "Sem Conta Azul" },
            ],
            (v) => onFilters({ ...filters, import_source: v }),
          )}
          {select(
            "Precisão do Valor",
            filters.estimated_value,
            [
              { value: "", label: "Todos" },
              { value: "true", label: "Valores Estimados" },
              { value: "false", label: "Valores Corretos" },
            ],
            (v) => onFilters({ ...filters, estimated_value: v }),
          )}
        </div>
      )}
      <div
        className="planning-summary planning-overview"
        aria-label="Resumo do período"
      >
        {titles.map((t) => {
          const value = overview[t.key] ?? {
            count: 0,
            receivable: "0.00",
            payable: "0.00",
            net: "0.00",
          };
          const realized = t.key === "realized";
          return (
            <button
              type="button"
              key={t.key}
              className={"planning-overview-card planning-overview-" + t.key}
              aria-pressed={state === t.state}
              disabled={loading}
              title={
                (t.key === "total"
                  ? "Recebido/pago mais saldo em aberto. Exclui cancelados e o saldo declarado como perda; preserva recebimentos anteriores à perda. "
                  : realized
                    ? "Valores efetivamente baixados, incluindo baixas parciais. "
                    : "Saldo em aberto conforme o vencimento original. ") +
                "Clique para filtrar a tabela."
              }
              onClick={() => onState(t.state)}
            >
              <span>{t.label}</span>
              <strong>
                {brl(
                  direction === "CREDIT"
                    ? value.receivable
                    : direction === "DEBIT"
                      ? value.payable
                      : value.net,
                  direction === "DEBIT" ? "DEBIT" : undefined,
                )}
              </strong>
              {!direction && (
                <small>
                  <span>
                    {realized ? "Recebido" : "Receber"}: {brl(value.receivable)}
                  </span>
                  <span>
                    {realized ? "Pago" : "Pagar"}: {brl(value.payable, "DEBIT")}
                  </span>
                </small>
              )}
              <small>{value.count} título(s)</small>
            </button>
          );
        })}
      </div>
    </header>
  );
}
