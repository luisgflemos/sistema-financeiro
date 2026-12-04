import { useState } from "react";
import { ChevronDown, ChevronRight, CalendarDays } from "lucide-react";
import {
  periodYears,
  toggleYear,
  type MonthOption,
} from "./dre-period-selection";
export function DrePeriodTree({
  options,
  selected,
  onChange,
  search,
}: {
  options: MonthOption[];
  selected: string[];
  onChange: (values: string[]) => void;
  search: string;
}) {
  const [expanded, setExpanded] = useState(new Set<string>());
  const normalize = (text: string) =>
    text
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase();
  const query = normalize(search.trim());
  const groups = periodYears(options).filter(
    (g) =>
      g.year.includes(query) ||
      g.months.some((m) => normalize(m.label).includes(query)),
  );
  return (
    <div className="dre-component-tree dre-period-tree">
      <ul aria-label="Anos e meses disponíveis">
        {groups.map(({ year, months }) => {
          const count = months.filter((m) => selected.includes(m.value)).length;
          const all = count === months.length,
            mixed = count > 0 && !all;
          const open = expanded.has(year) || !!query;
          return (
            <li key={year} className="dre-component-node is-parent">
              <div className="dre-component-row">
                <button
                  type="button"
                  className="dre-component-expand"
                  aria-expanded={open}
                  aria-label={`${open ? "Recolher" : "Expandir"} meses de ${year}`}
                  onClick={() =>
                    setExpanded((old) => {
                      const next = new Set(old);
                      if (next.has(year)) next.delete(year);
                      else next.add(year);
                      return next;
                    })
                  }
                >
                  {open ? (
                    <ChevronDown size={16} />
                  ) : (
                    <ChevronRight size={16} />
                  )}
                </button>
                <label>
                  <input
                    type="checkbox"
                    checked={all}
                    aria-checked={mixed ? "mixed" : all}
                    ref={(input) => {
                      if (input) input.indeterminate = mixed;
                    }}
                    onChange={(e) =>
                      onChange(toggleYear(selected, months, e.target.checked))
                    }
                  />
                  <CalendarDays size={15} aria-hidden="true" />
                  <span>{year}</span>
                </label>
                <small
                  className={"dre-component-tag" + (mixed ? " is-partial" : "")}
                >
                  {mixed
                    ? `${count} de ${months.length} meses`
                    : all
                      ? "Ano selecionado"
                      : `${months.length} meses`}
                </small>
              </div>
              {open && (
                <ul aria-label={`Meses de ${year}`}>
                  {months
                    .filter(
                      (m) =>
                        year.includes(query) ||
                        normalize(m.label).includes(query),
                    )
                    .map((m) => (
                      <li key={m.value} className="dre-component-node is-child">
                        <div className="dre-component-row">
                          <span className="dre-component-spacer" />
                          <label>
                            <input
                              type="checkbox"
                              checked={selected.includes(m.value)}
                              onChange={(e) =>
                                onChange(
                                  e.target.checked
                                    ? [...selected, m.value]
                                    : selected.filter((v) => v !== m.value),
                                )
                              }
                            />
                            <span>{m.label}</span>
                          </label>
                        </div>
                      </li>
                    ))}
                </ul>
              )}
            </li>
          );
        })}
      </ul>
      {!groups.length && <p>Nenhum período encontrado.</p>}
    </div>
  );
}
