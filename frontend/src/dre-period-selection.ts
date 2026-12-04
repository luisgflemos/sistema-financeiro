export type MonthOption = { value: string; label: string };
export function periodYears(options: MonthOption[]) {
  const years = new Map<string, MonthOption[]>();
  for (const option of options) {
    const year = option.value.slice(0, 4);
    const months = years.get(year) ?? [];
    months.push(option);
    years.set(year, months);
  }
  return [...years]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([year, months]) => ({
      year,
      months: months.sort((a, b) => a.value.localeCompare(b.value)),
    }));
}
export function toggleYear(
  selected: string[],
  months: MonthOption[],
  checked: boolean,
) {
  const members = new Set(months.map((m) => m.value));
  return checked
    ? [...new Set([...selected, ...members])]
    : selected.filter((v) => !members.has(v));
}
