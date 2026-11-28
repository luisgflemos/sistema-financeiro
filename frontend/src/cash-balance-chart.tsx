import { useId, useState } from "react";
import { brl, brazilDate } from "./statement-import";
import type { Line } from "./cash-flow-page";

export function BalanceChart({ rows, asOf }: { rows: Line[]; asOf: string }) {
  const [view, setView] = useState("daily"),
    [active, setActive] = useState<number | null>(null);
  const tooltipId = useId();
  const known = rows.filter((r) => r.balance !== null);
  const weekly = new Map<string, Line>();
  for (const r of known) {
    const d = new Date(r.date + "T12:00:00Z");
    d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
    weekly.set(d.toISOString().slice(0, 10), r);
  }
  const points =
    view === "daily"
      ? known
      : known.length
        ? [
            known[0],
            ...[...weekly.values()].filter((r) => r.date !== known[0].date),
          ]
        : [];
  if (!points.length)
    return (
      <p className="empty">
        Não há saldo bancário atribuível a este recorte. Consulte as entradas e
        saídas da agenda.
      </p>
    );
  const values = points.map((r) => Number(r.balance)),
    low = Math.min(0, ...values),
    high = Math.max(0, ...values);
  const x = (i: number) => 24 + (i / Math.max(1, points.length - 1)) * 952;
  const y = (i: number) =>
    196 - ((values[i] - low) / Math.max(1, high - low)) * 168;
  const current =
    active === null ? null : points[Math.min(active, points.length - 1)];
  const polyline = points.map((_, i) => `${x(i)},${y(i)}`).join(" ");
  function pick(event: React.PointerEvent<SVGSVGElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    const relative = ((event.clientX - rect.left) / rect.width) * 1000;
    setActive(
      Math.max(
        0,
        Math.min(
          points.length - 1,
          Math.round(((relative - 24) / 952) * (points.length - 1)),
        ),
      ),
    );
  }
  return (
    <figure className="cash-interactive-chart">
      <div className="cash-chart-controls">
        <span>
          {view === "daily"
            ? "Saldo previsto ao final de cada dia"
            : "Saldo previsto ao final de cada semana"}
        </span>
        <div role="group" aria-label="Visão do gráfico">
          <button
            type="button"
            aria-pressed={view === "daily"}
            onClick={() => {
              setView("daily");
              setActive(null);
            }}
          >
            Diário
          </button>
          <button
            type="button"
            aria-pressed={view === "weekly"}
            onClick={() => {
              setView("weekly");
              setActive(null);
            }}
          >
            Semanal
          </button>
        </div>
      </div>
      <div className="cash-chart-area">
        <div className="cash-chart-scale">
          <span>{brl(String(high))}</span>
          <span>{brl(String(low))}</span>
        </div>
        <div className="cash-chart-plot">
          <svg
            viewBox="0 0 1000 220"
            preserveAspectRatio="none"
            role="img"
            aria-label="Gráfico interativo do saldo previsto: mova o mouse ou use as setas para consultar data e saldo"
            aria-describedby={current ? tooltipId : undefined}
            tabIndex={0}
            onPointerMove={pick}
            onPointerDown={pick}
            onPointerLeave={(event) => {
              if (event.pointerType !== "touch") setActive(null);
            }}
            onFocus={() => setActive(0)}
            onBlur={() => setActive(null)}
            onKeyDown={(event) => {
              if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
                event.preventDefault();
                setActive((old) =>
                  Math.max(
                    0,
                    Math.min(
                      points.length - 1,
                      (old ?? 0) + (event.key === "ArrowLeft" ? -1 : 1),
                    ),
                  ),
                );
              }
            }}
          >
            <line
              x1="24"
              x2="976"
              y1={196 - ((0 - low) / Math.max(1, high - low)) * 168}
              y2={196 - ((0 - low) / Math.max(1, high - low)) * 168}
              stroke="#94a3b8"
              strokeDasharray="4 5"
            />
            <polyline
              points={polyline}
              fill="none"
              stroke="#2563eb"
              strokeWidth="2.5"
              vectorEffect="non-scaling-stroke"
              strokeDasharray="7 4"
            />
            {points.map((r, i) => (
              <circle
                key={r.date}
                cx={x(i)}
                cy={y(i)}
                r={i === active ? 5 : 3}
                fill={r.date <= asOf ? "#15803d" : "#2563eb"}
                vectorEffect="non-scaling-stroke"
              >
                <title>
                  {brazilDate(r.date)} · {brl(r.balance!)}
                </title>
              </circle>
            ))}
            {active !== null && current && (
              <line
                x1={x(active)}
                x2={x(active)}
                y1="20"
                y2="200"
                stroke="#0c203b"
                strokeDasharray="3 4"
                opacity=".45"
              />
            )}
          </svg>
          {current && active !== null && (
            <div
              id={tooltipId}
              role="tooltip"
              className="cash-chart-tooltip"
              style={{
                left: `${Math.max(18, Math.min(82, x(active) / 10))}%`,
                top: Math.max(60, y(active) - 12),
              }}
            >
              <span>{brazilDate(current.date)}</span>
              <strong>{brl(current.balance!)}</strong>
              <small>
                {current.date <= asOf
                  ? "Saldo bancário de partida"
                  : "Saldo previsto"}
              </small>
            </div>
          )}
          <div className="cash-chart-dates">
            <span>{brazilDate(points[0].date)}</span>
            <span>{brazilDate(points[points.length - 1].date)}</span>
          </div>
        </div>
      </div>
      <figcaption>
        <span className="cash-dot realized" /> Saldo bancário de partida{" "}
        <span className="cash-dot forecast" /> Saldo projetado · Passe o mouse
        ou toque para consultar
      </figcaption>
    </figure>
  );
}
