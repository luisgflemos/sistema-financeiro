import { useWorkspaceActive } from "./workspace-tabs";
import { ChevronDown } from "lucide-react";
import { useEffect, useId, useRef, useState, useLayoutEffect } from "react";
import type { Option } from "./catalogs";
import "./filter-select.css";

export const filterValues = (value: string | undefined) =>
  value ? value.split(",") : [];
export const filterIncludes = (value: string | undefined, item: unknown) =>
  !value || filterValues(value).includes(String(item));
const normalized = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();

export function FilterSelect({
  id,
  value,
  options,
  onChange,
  ariaLabel,
  disabled,
  className,
}: {
  id?: string;
  value: string;
  options: Option[];
  onChange: (value: string) => void;
  ariaLabel?: string;
  disabled?: boolean;
  className?: string;
}) {
  const active = useWorkspaceActive();
  useLayoutEffect(() => {
    if (!active) setOpen(false);
  }, [active]);
  const generated = useId();
  const root = useRef<HTMLDivElement>(null);
  const popupRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [draft, setDraft] = useState<string[]>([]);
  const [allRequested, setAllRequested] = useState(false);
  const [up, setUp] = useState(false);
  const [popup, setPopup] = useState({
    left: 0,
    top: 0,
    width: 320,
    height: 240,
  });
  const all = options.find(
    (o) => ["", "all", "ALL"].includes(o.value) || o.value.startsWith("all:"),
  );
  const records = options.filter((o) => o !== all);
  const selected =
    all && value === all.value
      ? records.map((o) => o.value)
      : filterValues(value);
  const label =
    all && value === all.value
      ? all.label
      : selected.length === 1
        ? (options.find((o) => o.value === selected[0])?.label ?? "Selecione")
        : `${selected.length} selecionados`;
  const visible = records.filter((o) =>
    normalized(query)
      .split(/\s+/)
      .every((word) => normalized(o.label).includes(word)),
  );
  const toggle = (v: string) => {
    setAllRequested(false);
    setDraft((old) =>
      old.includes(v) ? old.filter((x) => x !== v) : [...old, v],
    );
  };
  function show() {
    setAllRequested(!!all && value === all.value);
    setDraft(selected);
    setQuery("");
    setOpen(true);
  }
  useEffect(() => {
    if (!open) return;
    const close = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [open]);
  useLayoutEffect(() => {
    if (!open) return;
    function position() {
      const rect = root.current?.getBoundingClientRect();
      if (!rect) return;
      const modal = root.current?.closest("dialog")?.getBoundingClientRect();
      const top = Math.max(8, modal?.top ?? 8);
      const bottom = Math.min(
        window.innerHeight - 8,
        modal?.bottom ?? window.innerHeight - 8,
      );
      const above = rect.top - top - 6,
        below = bottom - rect.bottom - 6;
      const upwards = below < 390 && above > below;
      setUp(upwards);
      const width = Math.max(
        rect.width,
        Math.min(320, window.innerWidth * 0.88),
      );
      const height = Math.max(
        40,
        Math.min(240, (upwards ? above : below) - 145),
      );
      setPopup({
        left: Math.max(8, Math.min(rect.left, window.innerWidth - 12 - width)),
        top: upwards ? rect.top - height - 150 : rect.bottom + 5,
        width,
        height,
      });
      if (popupRef.current && !popupRef.current.matches(":popover-open"))
        popupRef.current.showPopover();
    }
    position();
    window.addEventListener("resize", position);
    window.addEventListener("scroll", position, true);
    return () => {
      window.removeEventListener("resize", position);
      window.removeEventListener("scroll", position, true);
    };
  }, [open]);
  return (
    <div
      ref={root}
      className={"search-select multi-filter " + (className ?? "")}
      onKeyDown={(e) => {
        if (e.key === "Escape" && open) {
          e.preventDefault();
          setOpen(false);
          root.current
            ?.querySelector<HTMLInputElement>(".multi-filter-trigger")
            ?.focus();
          e.stopPropagation();
        }
      }}
    >
      <input
        id={id ?? generated}
        className="multi-filter-trigger"
        role="combobox"
        data-selected-value={value}
        aria-label={ariaLabel}
        aria-expanded={open}
        aria-haspopup="dialog"
        disabled={disabled}
        title={selected
          .map((v) => options.find((o) => o.value === v)?.label)
          .join(", ")}
        value={open ? query : label}
        placeholder={label}
        onClick={() => {
          if (!open) show();
        }}
        onKeyDown={(e) => {
          if (!open && ["ArrowDown", "Enter", " "].includes(e.key)) {
            e.preventDefault();
            show();
          }
        }}
        onChange={(e) => {
          if (!open) show();
          setQuery(e.target.value);
        }}
      />
      <ChevronDown className="search-select-chevron" size={17} />
      {open && (
        <div
          role="dialog"
          ref={popupRef}
          popover="manual"
          aria-label={ariaLabel ? "Filtrar " + ariaLabel : "Selecionar filtros"}
          className={"multi-filter-popup " + (up ? "multi-filter-up" : "")}
          style={{ left: popup.left, top: popup.top, width: popup.width }}
        >
          <input
            autoFocus
            aria-label="Pesquisar opções"
            placeholder="Digite para buscar"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <div className="multi-filter-tools">
            <button
              type="button"
              onClick={() => {
                setAllRequested(true);
                setDraft(records.map((o) => o.value));
              }}
            >
              Selecionar todos
            </button>
            <button
              type="button"
              onClick={() => {
                setAllRequested(false);
                setDraft([]);
              }}
            >
              Limpar seleção
            </button>
          </div>
          <div
            role="listbox"
            aria-label="Opções do filtro"
            aria-multiselectable="true"
            className="multi-filter-list"
            style={{ maxHeight: popup.height }}
          >
            {all && normalized(all.label).includes(normalized(query)) && (
              <button
                type="button"
                role="option"
                aria-selected={draft.length === records.length}
                data-filter-all="true"
                onClick={() => {
                  setAllRequested(draft.length !== records.length);
                  setDraft(
                    draft.length === records.length
                      ? []
                      : records.map((o) => o.value),
                  );
                }}
              >
                <input
                  type="checkbox"
                  tabIndex={-1}
                  readOnly
                  checked={draft.length === records.length}
                />
                <strong>{all.label}</strong>
              </button>
            )}
            {visible.map((o) => (
              <button
                key={o.value}
                type="button"
                role="option"
                aria-selected={draft.includes(o.value)}
                onClick={() => toggle(o.value)}
              >
                <input
                  type="checkbox"
                  readOnly
                  tabIndex={-1}
                  checked={draft.includes(o.value)}
                />
                <span>{o.label}</span>
              </button>
            ))}
            {!visible.length && <p>Nenhuma opção encontrada.</p>}
          </div>
          <div className="multi-filter-footer">
            <small>{draft.length} selecionados</small>
            <button type="button" onClick={() => setOpen(false)}>
              Cancelar
            </button>
            <button
              type="button"
              className="primary multi-filter-apply"
              disabled={!draft.length}
              onClick={() => {
                const canonical =
                  all &&
                  (allRequested || records.length > 1) &&
                  records.every((o) => draft.includes(o.value))
                    ? all.value
                    : records
                        .filter((o) => draft.includes(o.value))
                        .map((o) => o.value)
                        .join(",");
                onChange(canonical);
                setOpen(false);
              }}
            >
              Aplicar
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
