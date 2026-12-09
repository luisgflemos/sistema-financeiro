import { RotateCcw } from "lucide-react";
import "./clear-filters.css";

export function ClearFiltersButton({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" className="clear-filters-shortcut" onClick={onClick}>
      <RotateCcw size={15} aria-hidden="true" />
      Limpar Filtros
    </button>
  );
}
