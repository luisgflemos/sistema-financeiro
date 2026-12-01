import { useState } from "react";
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
}: {
  value: PlanningPeriod;
  onChange: (value: PlanningPeriod) => void;
}) {
  const [open, setOpen] = useState(false),
    [start, setStart] = useState(""),
    [end, setEnd] = useState("");
  const title =
    value.mode === "all"
      ? "Todo o período"
      : value.mode === "month"
        ? new Date(value.start + "T12:00:00Z").toLocaleDateString("pt-BR", {
            month: "long",
            year: "numeric",
            timeZone: "UTC",
          })
        : value.start === value.end
          ? display(value.start)
          : display(value.start) + " – " + display(value.end);
  return (
    <div
      className="planning-period"
      onKeyDown={(event) => {
        if (event.key === "Escape") setOpen(false);
      }}
    >
      <span>Período</span>
      <div className="planning-period-controls">
        <button
          type="button"
          aria-label="Período anterior"
          title="Período anterior"
          disabled={value.mode === "all"}
          onClick={() => onChange(shiftPlanningPeriod(value, -1))}
        >
          <ChevronLeft size={20} />
        </button>
        <button
          type="button"
          className="planning-period-trigger"
          aria-expanded={open}
          aria-controls="planning-period-menu"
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
          disabled={value.mode === "all"}
          onClick={() => onChange(shiftPlanningPeriod(value, 1))}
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
            id="planning-period-menu"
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
                ["all", "Todo o período"],
              ].map(([mode, label]) => (
                <button
                  type="button"
                  key={mode}
                  onClick={() => {
                    onChange(planningPreset(mode));
                    setOpen(false);
                  }}
                >
                  {label}
                </button>
              ))}
            </div>
            <label>
              Escolher mês
              <input
                type="month"
                aria-label="Escolher mês do período"
                value={value.start.slice(0, 7)}
                onChange={(e) => {
                  if (e.target.value) {
                    onChange(planningPreset("month", e.target.value + "-01"));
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
                  value={start}
                  onChange={(e) => setStart(e.target.value)}
                />
              </label>
              <label>
                Até
                <input
                  type="date"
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
              disabled={!start || !end || start > end}
              onClick={() => {
                onChange({ mode: "custom", start, end });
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
