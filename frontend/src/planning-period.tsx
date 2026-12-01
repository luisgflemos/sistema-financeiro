import "./period-selector.css";
import { useId, useState } from "react";
import { ChevronLeft, ChevronRight, ChevronDown } from "lucide-react";

import {
  planningPreset,
  shiftPlanningPeriod,
  type PlanningPeriod,
} from "./planning-period-model";
export { allPlanningDates } from "./planning-period-model";
export type { PlanningPeriod } from "./planning-period-model";

const display = (s: string) => s.split("-").reverse().join("/");
export function PlanningPeriodPicker({
  value,
  onChange,
  label = "Período",
  minDate,
  maxDate,
  readOnly = false,
  allowAll = true,
  openEnded = false,
}: {
  value: PlanningPeriod;
  onChange: (value: PlanningPeriod) => void;
  label?: string;
  minDate?: string;
  maxDate?: string;
  readOnly?: boolean;
  allowAll?: boolean;
  openEnded?: boolean;
}) {
  const menuId = useId();
  function bound(p: PlanningPeriod): PlanningPeriod | null {
    if (p.mode === "all") return p;
    let start = p.start,
      end = p.end;
    if (minDate && start && start < minDate) start = minDate;
    if (maxDate && end && end > maxDate) end = maxDate;
    return start && end && start > end ? null : { ...p, start, end };
  }
  function choose(p: PlanningPeriod) {
    const next = bound(p);
    if (next && !readOnly) {
      onChange(next);
      setOpen(false);
    }
  }
  const previous = bound(shiftPlanningPeriod(value, -1)),
    next = bound(shiftPlanningPeriod(value, 1));
  const blocked = (p: PlanningPeriod | null) =>
    readOnly ||
    value.mode === "all" ||
    !p ||
    (p.start === value.start && p.end === value.end);
  const [open, setOpen] = useState(false),
    [start, setStart] = useState(""),
    [end, setEnd] = useState("");
  const title =
    value.mode === "all"
      ? allowAll
        ? "Todo Período"
        : "Selecione o período"
      : value.mode === "month"
        ? new Date(value.start + "T12:00:00Z").toLocaleDateString("pt-BR", {
            month: "long",
            year: "numeric",
            timeZone: "UTC",
          })
        : !value.start
          ? "Até " + display(value.end)
          : !value.end
            ? "A partir de " + display(value.start)
            : value.start === value.end
              ? display(value.start)
              : display(value.start) + " – " + display(value.end);
  return (
    <div
      className="planning-period"
      role="group"
      aria-label={label}
      onKeyDown={(event) => {
        if (event.key === "Escape" && open) {
          event.preventDefault();
          event.stopPropagation();
          setOpen(false);
        }
      }}
    >
      <span>{label}</span>
      <div className="planning-period-controls">
        <button
          type="button"
          aria-label="Período anterior"
          title="Período anterior"
          disabled={blocked(previous)}
          onClick={() => previous && choose(previous)}
        >
          <ChevronLeft size={20} />
        </button>
        <button
          type="button"
          className="planning-period-trigger"
          aria-expanded={open}
          aria-controls={menuId}
          disabled={readOnly}
          onClick={() => {
            setOpen(!open);
            setStart(value.start);
            setEnd(value.end);
          }}
        >
          {title}
          <ChevronDown size={16} />
        </button>
        <button
          type="button"
          aria-label="Próximo período"
          title="Próximo período"
          disabled={blocked(next)}
          onClick={() => next && choose(next)}
        >
          <ChevronRight size={20} />
        </button>
      </div>
      {open && (
        <>
          <button
            type="button"
            className="planning-period-dismiss"
            aria-label="Fechar seleção de período"
            onClick={() => setOpen(false)}
          />
          <div
            id={menuId}
            className="planning-period-menu"
            role="dialog"
            aria-label="Escolher período"
          >
            <div className="planning-period-presets">
              {[
                ["today", "Hoje"],
                ["week", "Esta semana"],
                ["month", "Este mês"],
                ["year", "Este ano"],
                ["last30", "Últimos 30 dias"],
                ["last12", "Últimos 12 meses"],
                ["all", "Todo Período"],
              ]
                .filter(([mode]) => mode !== "all" || allowAll)
                .map(([mode, label]) => (
                  <button
                    type="button"
                    key={mode}
                    disabled={!bound(planningPreset(mode))}
                    onClick={() => choose(planningPreset(mode))}
                  >
                    {label}
                  </button>
                ))}
            </div>
            <label>
              Escolher mês
              <input
                type="month"
                min={minDate?.slice(0, 7)}
                max={maxDate?.slice(0, 7)}
                aria-label="Escolher mês do período"
                value={value.start.slice(0, 7)}
                onChange={(e) => {
                  if (e.target.value) {
                    choose(planningPreset("month", e.target.value + "-01"));
                    setOpen(false);
                  }
                }}
              />
            </label>
            <strong>Período personalizado</strong>
            <div className="planning-period-dates">
              <label>
                De
                <input
                  type="date"
                  min={minDate}
                  max={end || maxDate}
                  value={start}
                  onChange={(e) => setStart(e.target.value)}
                />
              </label>
              <label>
                Até
                <input
                  type="date"
                  min={start || minDate}
                  max={maxDate}
                  value={end}
                  onChange={(e) => setEnd(e.target.value)}
                />
              </label>
            </div>
            {start && end && start > end && (
              <small className="error">
                A data inicial deve vir antes da final.
              </small>
            )}
            <button
              type="button"
              className="primary"
              disabled={
                (openEnded ? !start && !end : !start || !end) ||
                Boolean(start && end && start > end) ||
                Boolean(minDate && start && start < minDate) ||
                Boolean(maxDate && end && end > maxDate)
              }
              onClick={() => {
                choose({ mode: "custom", start, end });
                setOpen(false);
              }}
            >
              Aplicar Período
            </button>
          </div>
        </>
      )}
    </div>
  );
}
