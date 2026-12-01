import { PlanningPeriodPicker } from "./planning-period";
export function PeriodSelector({
  start = "",
  end = "",
  onChange,
  label = "Período",
  minDate,
  maxDate,
  readOnly = false,
  allowAll = true,
  openEnded = true,
}: {
  start?: string | null;
  end?: string | null;
  onChange: (range: { start: string; end: string }) => void;
  label?: string;
  minDate?: string;
  maxDate?: string;
  readOnly?: boolean;
  allowAll?: boolean;
  openEnded?: boolean;
}) {
  let mode = !start && !end ? "all" : "custom";
  if (
    start &&
    end &&
    start.slice(0, 7) === end.slice(0, 7) &&
    start.endsWith("-01")
  ) {
    const d = new Date(start + "T12:00:00Z");
    if (
      new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0, 12))
        .toISOString()
        .slice(0, 10) === end
    )
      mode = "month";
  }
  return (
    <div className="period-selector">
      <PlanningPeriodPicker
        label={label}
        value={{ mode, start: start ?? "", end: end ?? "" }}
        onChange={(period) =>
          onChange({ start: period.start, end: period.end })
        }
        minDate={minDate}
        maxDate={maxDate}
        readOnly={readOnly}
        allowAll={allowAll}
        openEnded={openEnded}
      />
    </div>
  );
}
