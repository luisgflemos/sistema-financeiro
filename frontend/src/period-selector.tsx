import { PlanningPeriodPicker } from "./planning-period";
import { useEffect, useState } from "react";
import { api } from "./api";
import { planningToday } from "./planning-period-model";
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
  historyOrganizationId,
  historyAccountId,
  historyRevision = 0,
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
  historyOrganizationId?: string;
  historyAccountId?: string;
  historyRevision?: number;
}) {
  const historyPath = historyOrganizationId
    ? "/organizations/" +
      historyOrganizationId +
      "/transactions/periods" +
      (historyAccountId ? "?account_id=" + historyAccountId : "")
    : "";
  const [history, setHistory] = useState<{
    path: string;
    last: string | null;
  } | null>(null);
  useEffect(() => {
    if (!historyPath) return;
    const controller = new AbortController();
    api<{ last: string | null }>(historyPath, { signal: controller.signal })
      .then((data) => setHistory({ path: historyPath, last: data.last }))
      .catch(() => {
        if (!controller.signal.aborted)
          setHistory({ path: historyPath, last: null });
      });
    return () => controller.abort();
  }, [historyPath, historyRevision]);
  const historicalMax = historyPath
    ? history?.path === historyPath
      ? (history.last ?? planningToday())
      : planningToday()
    : undefined;
  const effectiveMax = [maxDate, historicalMax]
    .filter((d): d is string => Boolean(d))
    .sort()[0];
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
        maxDate={effectiveMax}
        readOnly={
          readOnly || Boolean(historyPath && history?.path !== historyPath)
        }
        allowAll={allowAll}
        openEnded={openEnded}
      />
    </div>
  );
}
