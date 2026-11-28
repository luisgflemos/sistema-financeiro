import {
  alignComparisonEnd,
  comparisonError,
  type ComparisonPreset,
  type ComparisonRange,
} from "./monitor-comparison";
export type Availability = {
  months: { month: string; first: string; last: string; count: number }[];
  first: string | null;
  last: string | null;
};
export type CalendarChoice = {
  value: string;
  label: string;
  start: string;
  end: string;
};
const iso = (d: Date) => d.toISOString().slice(0, 10);
export function calendarChoices(
  available: Availability,
  preset: ComparisonPreset,
): CalendarChoice[] {
  const size = preset === "quarter" ? 3 : preset === "semester" ? 6 : 1;
  const periods = new Map<string, CalendarChoice>();
  for (const row of available.months) {
    const year = Number(row.month.slice(0, 4)),
      month = Number(row.month.slice(5, 7));
    const part = Math.floor((month - 1) / size);
    const start = year + "-" + String(part * size + 1).padStart(2, "0") + "-01";
    const end = iso(new Date(Date.UTC(year, part * size + size, 0, 12)));
    const label =
      size === 1
        ? new Date(start + "T12:00Z").toLocaleDateString("pt-BR", {
            month: "long",
            year: "numeric",
          })
        : part +
          1 +
          "º " +
          (size === 3 ? "trimestre" : "semestre") +
          " / " +
          year;
    periods.set(start, { value: start, label, start, end });
  }
  return [...periods.values()]
    .filter(
      (p) => !available.first || p.start >= available.first.slice(0, 7) + "-01",
    )
    .sort((a, b) => a.start.localeCompare(b.start));
}
export function pairPeriods(
  previous: CalendarChoice,
  current: CalendarChoice,
  available: Availability,
): ComparisonRange {
  let range = {
    start: current.start,
    end: current.end,
    previous_start: previous.start,
    previous_end: previous.end,
  };
  if (available.last && range.end > available.last)
    range = alignComparisonEnd(range, available.last);
  return range;
}
export function defaultAvailableRange(
  available: Availability,
  preset: ComparisonPreset,
): ComparisonRange | null {
  if (!available.first || !available.last) return null;
  const choices = calendarChoices(available, preset);
  if (preset === "year") {
    const year = Number(available.last.slice(0, 4));
    const currentStart = year + "-01-01";
    const previousStart =
      Math.max(year - 1, Number(available.first.slice(0, 4))) + "-01-01";
    const range = {
      start: currentStart,
      end: available.last,
      previous_start:
        previousStart < available.first.slice(0, 7) + "-01"
          ? available.first.slice(0, 7) + "-01"
          : previousStart,
      previous_end: year - 1 + available.last.slice(4),
    };
    range.start =
      Number(range.previous_start.slice(0, 4)) +
      1 +
      range.previous_start.slice(4);
    return comparisonError(range, available.last) ? null : range;
  }
  if (choices.length < 2) return null;
  return pairPeriods(
    choices[choices.length - 2],
    choices[choices.length - 1],
    available,
  );
}
export function availabilityError(
  range: ComparisonRange,
  available: Availability,
): string {
  if (!available.first || !available.last)
    return "Não há períodos com movimentos identificados para comparar.";
  if (
    range.previous_start < available.first.slice(0, 7) + "-01" ||
    range.end > available.last
  )
    return "Escolha os dois períodos dentro do histórico disponível.";
  if (range.previous_end >= range.start)
    return "O Período Atual deve começar após o Período Anterior.";
  return "";
}
export function afterPreviousYear(range: ComparisonRange): ComparisonRange {
  function nextYear(value: string) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return "";
    const year = Number(value.slice(0, 4)) + 1,
      month = Number(value.slice(5, 7));
    const day = Math.min(
      Number(value.slice(8, 10)),
      new Date(Date.UTC(year, month, 0, 12)).getUTCDate(),
    );
    return (
      year +
      "-" +
      String(month).padStart(2, "0") +
      "-" +
      String(day).padStart(2, "0")
    );
  }
  return {
    ...range,
    start: nextYear(range.previous_start),
    end: nextYear(range.previous_end),
  };
}
