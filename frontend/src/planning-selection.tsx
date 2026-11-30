import { useEffect, useRef, useState } from "react";
import { api } from "./api";
import { Modal } from "./modal";
import { brl } from "./currency";
import { brazilDate } from "./statement-import";
import type { PlannedEntry } from "./planning-page";
import "./planning-selection.css";

type Selected = Pick<
  PlannedEntry,
  | "id"
  | "version"
  | "direction"
  | "expected_amount"
  | "paid"
  | "outstanding"
  | "state"
>;
type Preview = {
  count: number;
  editable: number;
  unchanged: number;
  revision: string;
  due_on: string;
  outstanding: string;
  first_due_on: string | null;
  last_due_on: string | null;
};
const cents = (s: string) => BigInt(s.replace(".", ""));
const decimal = (n: bigint) =>
  `${n < 0n ? "-" : ""}${(n < 0n ? -n : n) / 100n}.${String((n < 0n ? -n : n) % 100n).padStart(2, "0")}`;
export function usePlanningSelection({
  organizationId,
  rows,
  total,
  filters,
  refresh,
  onDone,
}: {
  organizationId: string;
  rows: PlannedEntry[];
  total: number;
  filters: { state: string; query: string; direction: string };
  refresh: number;
  onDone: (message: string) => void;
}) {
  const scope = [
    organizationId,
    filters.state,
    filters.query,
    filters.direction,
    refresh,
  ].join("|");
  const scopeRef = useRef(scope);
  scopeRef.current = scope;
  const [selected, setSelected] = useState(new Map<string, Selected>());
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const [opened, setOpened] = useState(false),
    [day, setDay] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [requestKey, setRequestKey] = useState("");
  useEffect(() => {
    setSelected(new Map());
    setOpened(false);
    setPreview(null);
    setError("");
  }, [
    organizationId,
    filters.state,
    filters.query,
    filters.direction,
    refresh,
  ]);
  const values = [...selected.values()];
  const signed = (
    r: Selected,
    key: "expected_amount" | "paid" | "outstanding",
  ) => cents(r[key]) * (r.direction === "DEBIT" ? -1n : 1n);
  const sum = (key: "expected_amount" | "paid" | "outstanding") =>
    decimal(values.reduce((n, r) => n + signed(r, key), 0n));
  const receivable = decimal(
    values
      .filter((r) => r.direction === "CREDIT")
      .reduce((n, r) => n + cents(r.outstanding), 0n),
  );
  const payable = decimal(
    values
      .filter((r) => r.direction === "DEBIT")
      .reduce((n, r) => n + cents(r.outstanding), 0n),
  );
  const editable = values.filter(
    (r) => r.state === "open" || r.state === "partial",
  ).length;
  function toggle(row: Selected, checked: boolean) {
    setSelected((old) => {
      const next = new Map(old);
      if (checked) next.set(row.id, row);
      else next.delete(row.id);
      return next;
    });
    setPreview(null);
  }
  async function all() {
    const selectedScope = scope;
    setBusy(true);
    setError("");
    try {
      const result = await api<{ rows: Selected[] }>(
        `/organizations/${organizationId}/planned-entries?` +
          new URLSearchParams(
            Object.entries({ ...filters, selection_only: "true" }).filter(
              ([, value]) => Boolean(value),
            ),
          ),
      );
      if (scopeRef.current === selectedScope)
        setSelected(new Map(result.rows.map((r) => [r.id, r])));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const path = `/organizations/${organizationId}/planned-entry-dates`;
  const payload = {
    rows: values.map((r) => ({ id: r.id, version: r.version })),
    due_on: day,
  };
  async function review() {
    setBusy(true);
    setError("");
    try {
      setPreview(
        await api<Preview>(path + "/preview", {
          method: "POST",
          body: JSON.stringify(payload),
        }),
      );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function confirm() {
    if (!preview) return;
    setBusy(true);
    setError("");
    try {
      const result = await api<{ updated: number }>(path, {
        method: "POST",
        body: JSON.stringify({
          ...payload,
          revision: preview.revision,
          request_key: requestKey,
        }),
      });
      setOpened(false);
      setSelected(new Map());
      window.dispatchEvent(new Event("finare:planning-changed"));
      onDone(
        `${result.updated} lançamento(s) com Data Revisada em ${brazilDate(day)}.`,
      );
    } catch (e) {
      setPreview(null);
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const allPage = rows.length > 0 && rows.every((r) => selected.has(r.id));
  return {
    header: (
      <th className="planning-select-cell">
        <input
          type="checkbox"
          aria-label="Selecionar lançamentos desta página"
          checked={allPage}
          ref={(el) => {
            if (el)
              el.indeterminate =
                !allPage && rows.some((r) => selected.has(r.id));
          }}
          disabled={busy}
          onChange={(e) => {
            const checked = e.target.checked;
            setSelected((old) => {
              const next = new Map(old);
              rows.forEach((r) => {
                if (checked) next.set(r.id, r);
                else next.delete(r.id);
              });
              return next;
            });
          }}
        />
      </th>
    ),
    cell: (row: PlannedEntry) => (
      <td className="planning-select-cell">
        <input
          type="checkbox"
          aria-label={`Selecionar ${row.description} · ${brazilDate(row.due_on)}`}
          checked={selected.has(row.id)}
          disabled={busy}
          onChange={(e) => toggle(row, e.target.checked)}
        />
      </td>
    ),
    toolbar: (
      <div className="planning-selection" aria-label="Seleção de lançamentos">
        <div className="planning-selection-actions">
          <strong>
            {selected.size
              ? `${selected.size} selecionados`
              : "Selecione lançamentos para somar ou alterar datas"}
          </strong>
          {total > 0 && (
            <button
              type="button"
              className="text-button"
              disabled={busy}
              onClick={() => void all()}
            >
              Selecionar todos os {total} registros filtrados
            </button>
          )}
          {selected.size > 0 && (
            <button
              type="button"
              className="text-button"
              disabled={busy}
              onClick={() => setSelected(new Map())}
            >
              Limpar seleção
            </button>
          )}
        </div>
        {selected.size > 0 && (
          <>
            <div className="planning-selection-totals" role="status">
              <span>
                Previsto <strong>{brl(sum("expected_amount"))}</strong>
              </span>
              <span>
                Realizado <strong>{brl(sum("paid"))}</strong>
              </span>
              <span>
                A receber em aberto <strong>{brl(receivable)}</strong>
              </span>
              <span>
                A pagar em aberto <strong>{brl(payable, "DEBIT")}</strong>
              </span>
              <span>
                Saldo em aberto <strong>{brl(sum("outstanding"))}</strong>
              </span>
            </div>
            <button
              type="button"
              className="primary"
              disabled={busy || !editable}
              onClick={() => {
                setPreview(null);
                setError("");
                setDay("");
                setRequestKey(crypto.randomUUID());
                setOpened(true);
              }}
            >
              Revisar datas em lote
            </button>
          </>
        )}
        {error && !opened && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
      </div>
    ),
    modal: opened && (
      <Modal
        title="Revisar datas em lote"
        busy={busy}
        onClose={() => setOpened(false)}
      >
        <p>
          <strong>{selected.size} registros selecionados.</strong> {editable}{" "}
          com saldo em aberto podem receber uma nova data. Os valores e as
          baixas serão preservados.
        </p>
        <label>
          Nova Data Prevista
          <input
            aria-label="Nova Data Prevista"
            type="date"
            value={day}
            disabled={busy || Boolean(preview)}
            onChange={(e) => {
              setDay(e.target.value);
              setPreview(null);
            }}
          />
        </label>
        {preview && (
          <div className="planning-date-preview">
            <strong>
              {preview.editable} lançamentos receberão a Data Revisada{" "}
              {brazilDate(preview.due_on)}.
            </strong>
            <p>Saldo em aberto da seleção: {brl(preview.outstanding)}.</p>
            {preview.unchanged > 0 && (
              <p>
                {preview.unchanged} baixado(s) ou cancelado(s) permanecerão com
                a data original.
              </p>
            )}
            <p>
              Cada título receberá um acompanhamento “Revisão de Fluxo de
              Caixa”. O Vencimento Original será preservado.
            </p>
          </div>
        )}
        <div className="actions planning-date-actions">
          {preview ? (
            <>
              <button
                type="button"
                disabled={busy}
                onClick={() => setPreview(null)}
              >
                Ajustar data
              </button>
              <button
                type="button"
                className="primary"
                disabled={busy || !preview.editable}
                onClick={() => void confirm()}
              >
                Confirmar nova data
              </button>
            </>
          ) : (
            <button
              type="button"
              className="primary"
              disabled={busy || !day}
              onClick={() => void review()}
            >
              Conferir alteração
            </button>
          )}
        </div>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
      </Modal>
    ),
  };
}
