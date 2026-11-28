export type ComparisonRange = {
  start: string;
  end: string;
  previous_start: string;
  previous_end: string;
};
export type ComparisonPreset =
  | "month"
  | "quarter"
  | "semester"
  | "year"
  | "custom";
const date = (value: string) => new Date(value + "T12:00:00Z");
const iso = (value: Date) => value.toISOString().slice(0, 10);
const lastDay = (value: string) => {
  const d = date(value);
  return iso(
    new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0, 12)),
  );
};
const shiftMonth = (value: string, count: number) => {
  const d = date(value);
  const first = new Date(
    Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + count, 1, 12),
  );
  const last = new Date(
    Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0, 12),
  ).getUTCDate();
  first.setUTCDate(Math.min(last, d.getUTCDate()));
  return iso(first);
};
export function comparisonPreset(
  preset: ComparisonPreset,
  anchor: string,
  start: string,
): ComparisonRange {
  if (preset === "custom")
    return {
      start,
      end: anchor,
      previous_start: shiftMonth(start, -12),
      previous_end: shiftMonth(anchor, -12),
    };
  if (preset === "year")
    return {
      start,
      end: anchor,
      previous_start: shiftMonth(start, -12),
      previous_end: shiftMonth(anchor, -12),
    };
  const size = preset === "month" ? 1 : preset === "quarter" ? 3 : 6;
  const month = Math.floor((Number(anchor.slice(5, 7)) - 1) / size) * size + 1;
  const currentStart =
    anchor.slice(0, 4) + "-" + String(month).padStart(2, "0") + "-01";
  const currentEnd = lastDay(shiftMonth(currentStart, size - 1));
  const previousStart = shiftMonth(currentStart, -size);
  const previousEnd = lastDay(shiftMonth(currentStart, -1));
  return {
    start: currentStart,
    end: currentEnd,
    previous_start: previousStart,
    previous_end: previousEnd,
  };
}
export function comparisonError(range: ComparisonRange, today: string): string {
  const { start, end, previous_start: a, previous_end: b } = range;
  if (
    ![start, end, a, b].every(
      (v) =>
        /^\d{4}-\d{2}-\d{2}$/.test(v) &&
        !Number.isNaN(date(v).getTime()) &&
        iso(date(v)) === v,
    )
  )
    return "Preencha as quatro datas.";
  if (start > end || a > b)
    return "A data inicial deve ser anterior ou igual à final.";
  if (end > today || b > today)
    return "Escolha somente períodos realizados, até hoje.";
  if (b >= start)
    return "O período de comparação deve terminar antes do período analisado.";
  const fullMonths = (x: string, y: string) =>
    x.endsWith("-01") && y === lastDay(y)
      ? (Number(y.slice(0, 4)) - Number(x.slice(0, 4))) * 12 +
        Number(y.slice(5, 7)) -
        Number(x.slice(5, 7)) +
        1
      : null;
  const months = fullMonths(start, end);
  const sameCalendar =
    start.slice(5) === a.slice(5) &&
    end.slice(5) === b.slice(5) &&
    Number(start.slice(0, 4)) - Number(a.slice(0, 4)) ===
      Number(end.slice(0, 4)) - Number(b.slice(0, 4));
  if (
    (months !== null && months === fullMonths(a, b)) ||
    sameCalendar ||
    date(end).getTime() - date(start).getTime() ===
      date(b).getTime() - date(a).getTime()
  )
    return "";
  return "Use a mesma quantidade de meses completos, o mesmo intervalo de calendário em outro ano ou a mesma quantidade de dias.";
}
export function alignComparisonEnd(
  range: ComparisonRange,
  end: string,
): ComparisonRange {
  const sameCalendar =
    range.start.slice(5) === range.previous_start.slice(5) &&
    Number(range.start.slice(0, 4)) -
      Number(range.previous_start.slice(0, 4)) ===
      Number(range.end.slice(0, 4)) - Number(range.previous_end.slice(0, 4)) &&
    range.end.slice(5) === range.previous_end.slice(5);
  let previousEnd = sameCalendar
    ? shiftMonth(
        end,
        (Number(range.previous_start.slice(0, 4)) -
          Number(range.start.slice(0, 4))) *
          12,
      )
    : iso(
        new Date(
          date(range.previous_start).getTime() +
            date(end).getTime() -
            date(range.start).getTime(),
        ),
      );
  let currentEnd = end;
  if (previousEnd > range.previous_end) {
    previousEnd = range.previous_end;
    currentEnd = iso(
      new Date(
        date(range.start).getTime() +
          date(previousEnd).getTime() -
          date(range.previous_start).getTime(),
      ),
    );
  }
  return { ...range, end: currentEnd, previous_end: previousEnd };
}
export function percentageChange(
  previous: bigint,
  current: bigint,
  expense: boolean,
): string {
  if (!previous) return current ? "Sem base" : "—";
  const difference = (current - previous) * (expense ? -1n : 1n);
  const denominator = previous < 0n ? -previous : previous;
  const absolute = difference < 0n ? -difference : difference;
  const tenths = (absolute * 1000n + denominator / 2n) / denominator;
  return (
    (tenths ? (difference < 0n ? "−" : "+") : "") +
    (tenths / 10n).toString() +
    "," +
    (tenths % 10n).toString() +
    "%"
  );
}
