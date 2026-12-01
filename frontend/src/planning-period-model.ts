export type PlanningPeriod = { mode: string; start: string; end: string };
export const allPlanningDates: PlanningPeriod = {
  mode: "all",
  start: "",
  end: "",
};
const date = (s: string) => new Date(s + "T12:00:00Z");
const iso = (d: Date) => d.toISOString().slice(0, 10);
const days = (s: string, n: number) => {
  const d = date(s);
  d.setUTCDate(d.getUTCDate() + n);
  return iso(d);
};
export const planningToday = () =>
  new Intl.DateTimeFormat("sv-SE", { timeZone: "America/Sao_Paulo" }).format(
    new Date(),
  );
function month(s: string, n = 0) {
  const d = date(s);
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + n);
  return {
    start: iso(d),
    end: iso(
      new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0, 12)),
    ),
  };
}
export function planningPreset(
  mode: string,
  today = planningToday(),
): PlanningPeriod {
  if (mode === "all") return { ...allPlanningDates };
  if (mode === "month") return { mode, ...month(today) };
  if (mode === "year")
    return {
      mode,
      start: today.slice(0, 4) + "-01-01",
      end: today.slice(0, 4) + "-12-31",
    };
  if (mode === "week") {
    const start = days(today, -((date(today).getUTCDay() + 6) % 7));
    return { mode, start, end: days(start, 6) };
  }
  if (mode === "last30") return { mode, start: days(today, -29), end: today };
  if (mode === "last12") {
    const d = date(today),
      day = d.getUTCDate();
    d.setUTCDate(1);
    d.setUTCFullYear(d.getUTCFullYear() - 1);
    d.setUTCDate(
      Math.min(
        day,
        new Date(
          Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0),
        ).getUTCDate(),
      ),
    );
    return { mode, start: days(iso(d), 1), end: today };
  }
  return { mode: "today", start: today, end: today };
}
export function shiftPlanningPeriod(
  p: PlanningPeriod,
  n: number,
): PlanningPeriod {
  if (!p.start || !p.end) return p;
  if (p.mode === "month") return { mode: p.mode, ...month(p.start, n) };
  if (p.mode === "year")
    return {
      mode: p.mode,
      start: String(Number(p.start.slice(0, 4)) + n) + "-01-01",
      end: String(Number(p.start.slice(0, 4)) + n) + "-12-31",
    };
  const width =
    Math.round((date(p.end).getTime() - date(p.start).getTime()) / 86400000) +
    1;
  return { ...p, start: days(p.start, n * width), end: days(p.end, n * width) };
}
