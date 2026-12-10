import { ClearFiltersButton } from "./clear-filters";
import { FilterSelect } from "./filter-select";
import type { ReactNode } from "react";
import { CatalogSearch } from "./catalog-search";

export function CatalogToolbar({
  title,
  headingId,
  shown,
  total,
  query,
  onQueryChange,
  filter,
  onFilterChange,
  children,
  onClear,
}: {
  title: string;
  headingId?: string;
  shown: number;
  total: number;
  query: string;
  onQueryChange: (value: string) => void;
  filter: string;
  onFilterChange: (value: string) => void;
  children?: ReactNode;
  onClear?: () => void;
}) {
  return (
    <div className="catalog-toolbar">
      <div className="catalog-toolbar-title">
        <h2 id={headingId}>{title}</h2>
        <span className="catalog-toolbar-count" role="status">
          {shown} de {total}
        </span>
      </div>
      <CatalogSearch value={query} onChange={onQueryChange} />
      <div className="catalog-toolbar-actions">
        {children}
        <ClearFiltersButton
          onClick={() => {
            onClear?.();
            onQueryChange("");
            onFilterChange("all");
          }}
        />
      </div>
      <FilterSelect
        ariaLabel="Filtrar por situação"
        value={filter}
        onChange={onFilterChange}
        options={[
          { value: "all", label: "Todas as situações" },
          { value: "active", label: "Ativos" },
          { value: "inactive", label: "Inativos" },
        ]}
      />
    </div>
  );
}
