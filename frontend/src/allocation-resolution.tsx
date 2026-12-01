import { useState } from "react";
import { brl } from "./currency";
import { brazilDate } from "./statement-import";
export type AllocationResolution = {
  key: string;
  method: "CURRENT_MONTH" | "CUSTOM" | "SKIP";
  targets?: { center_id: string; percentage: string }[];
  explanation?: string;
};
export type AllocationIssue = {
  key: string;
  date: string;
  description: string;
  amount: string;
  direction: string;
  rule_name: string;
  reason: string;
  targets: string[];
  deferred: boolean;
  current_month: {
    available: boolean;
    basis: { start: string; end: string };
    shares: { center_id: string; percentage: string; amount: string }[];
  };
};
export function AllocationResolutionCard({
  issue,
  centerName,
  busy,
  onResolve,
}: {
  issue: AllocationIssue;
  centerName: (id: string) => string;
  busy: boolean;
  onResolve: (value: AllocationResolution) => void;
}) {
  const [manual, setManual] = useState(false);
  const [percentages, setPercentages] = useState<Record<string, string>>({});
  const [reason, setReason] = useState("");
  const targets = issue.targets.map((center_id) => ({
    center_id,
    percentage: percentages[center_id] || "0",
  }));
  const total =
    targets.reduce(
      (sum, t) => sum + Math.round(Number(t.percentage) * 10000),
      0,
    ) / 10000;
  return (
    <section className="allocation-resolution-card">
      <strong>
        {brazilDate(issue.date)} · {issue.description}
      </strong>
      <small>
        {issue.rule_name} ·{" "}
        {brl(issue.amount, issue.direction === "DEBIT" ? "DEBIT" : undefined)}
      </small>
      <p>
        {issue.deferred
          ? "Este lançamento ficará pendente. Os demais podem ser aplicados."
          : issue.reason}
      </p>
      <div className="allocation-current-month">
        <strong>Alternativa: usar somente o mês deste lançamento</strong>
        <p>
          {brazilDate(issue.current_month.basis.start)} a{" "}
          {brazilDate(issue.current_month.basis.end)}. Mantém a mesma base e os
          destinos do critério.
        </p>
        {issue.current_month.available ? (
          <>
            <div className="allocation-share-grid">
              {issue.current_month.shares.map((s) => (
                <div key={s.center_id}>
                  <strong>{centerName(s.center_id)}</strong>
                  <span>
                    {Number(s.percentage).toLocaleString("pt-BR", {
                      maximumFractionDigits: 2,
                    })}
                    % ·{" "}
                    {brl(
                      s.amount,
                      issue.direction === "DEBIT" ? "DEBIT" : undefined,
                    )}
                  </span>
                </div>
              ))}
            </div>
            <button
              className="primary"
              disabled={busy}
              onClick={() =>
                onResolve({ key: issue.key, method: "CURRENT_MONTH" })
              }
            >
              Usar Base Deste Mês
            </button>
          </>
        ) : (
          <p>
            Também não há base neste mês. Informe percentuais ou deixe o
            lançamento pendente.
          </p>
        )}
      </div>
      <div className="actions">
        <button disabled={busy} onClick={() => setManual(!manual)}>
          Informar Percentuais
        </button>
        <button
          disabled={busy || issue.deferred}
          onClick={() => onResolve({ key: issue.key, method: "SKIP" })}
        >
          Deixar Pendente
        </button>
      </div>
      {manual && (
        <div className="allocation-resolution-manual">
          {targets.map((t) => (
            <label key={t.center_id}>
              {centerName(t.center_id)} (%)
              <input
                type="number"
                min="0"
                max="100"
                step="0.0001"
                aria-label={
                  "Percentual da exceção para " + centerName(t.center_id)
                }
                value={percentages[t.center_id] ?? ""}
                onChange={(e) =>
                  setPercentages({
                    ...percentages,
                    [t.center_id]: e.target.value,
                  })
                }
              />
            </label>
          ))}
          <strong>Total: {total.toLocaleString("pt-BR")}%</strong>
          <label>
            Motivo desta exceção
            <textarea
              value={reason}
              maxLength={2000}
              onChange={(e) => setReason(e.target.value)}
            />
          </label>
          <button
            className="primary"
            disabled={
              busy ||
              total !== 100 ||
              !reason.trim() ||
              targets.some(
                (t) =>
                  !Number.isFinite(Number(t.percentage)) ||
                  Number(t.percentage) < 0 ||
                  Number(t.percentage) > 100,
              )
            }
            onClick={() =>
              onResolve({
                key: issue.key,
                method: "CUSTOM",
                targets,
                explanation: reason,
              })
            }
          >
            Usar Estes Percentuais
          </button>
        </div>
      )}
      <small>
        Vale somente para este lançamento. O critério geral será preservado.
      </small>
    </section>
  );
}
