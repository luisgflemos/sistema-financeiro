import { useEffect, useState } from "react";
import { Plus, Trash2, Unlink } from "lucide-react";
import { api } from "./api";
import { SearchSelect } from "./search-select";
import { ActionButton } from "./action-button";
import { MoneyInput, moneyDecimal } from "./money-input";
import { brl } from "./currency";
import { brazilDate } from "./statement-import";
import type { PlannedEntry } from "./planning-page";
import type { LinkerProps } from "./entry-linker";
import "./receipt-distribution.css";

type Fields = {
  party_id: string;
  category_id: string;
  subcategory_id: string;
  cost_center_id: string;
};
type Row = Fields & {
  key: string;
  title: PlannedEntry | null;
  amount: string;
  treatment: string;
};
type SavedRow = Fields & {
  id: string;
  amount: string;
  discount: string;
  surcharge: string;
  party_name: string | null;
  category_name: string;
  subcategory_name: string;
  cost_center_name: string;
  entry_description: string | null;
  linked: boolean;
};
export type SavedDistribution = {
  id: string;
  version: number;
  rows: SavedRow[];
};
const cents = (value: string) => {
  const n = moneyDecimal(value);
  return n ? BigInt(n.replace(".", "")) : 0n;
};
const decimal = (n: bigint) =>
  `${n < 0n ? "-" : ""}${(n < 0n ? -n : n) / 100n}.${String((n < 0n ? -n : n) % 100n).padStart(2, "0")}`;

export function ReceiptDistribution({
  saved,
  ...props
}: LinkerProps & { saved: SavedDistribution | null }) {
  const {
    organizationId,
    movement,
    catalogs,
    notes,
    onNotesChange,
    onDone,
    initialFields,
  } = props;
  const path = `/organizations/${organizationId}/transactions/${movement.id}/distribution`;
  const planning = `/organizations/${organizationId}/planned-entries`;
  const [rows, setRows] = useState<Row[]>([]);
  const [entries, setEntries] = useState<PlannedEntry[]>([]);
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const [preview, setPreview] = useState<
    { remaining: string; principal: string }[] | null
  >(null);
  const [confirmed, setConfirmed] = useState(false);
  const [requestKey] = useState(() => crypto.randomUUID());
  const [editing, setEditing] = useState(!saved);
  const received = cents(movement.amount);
  const total = rows.reduce((n, r) => n + cents(r.amount), 0n);
  const difference = received - total;
  const blank = (amount: bigint): Row => ({
    key: crypto.randomUUID(),
    title: null,
    party_id: props.partyId,
    category_id: initialFields?.category_id ?? "",
    subcategory_id: initialFields?.subcategory_id ?? "",
    cost_center_id: initialFields?.cost_center_id ?? "",
    amount: decimal(amount > 0n ? amount : 0n),
    treatment: "KEEP_OPEN",
  });
  useEffect(() => {
    setRows([blank(received)]);
  }, []);
  useEffect(() => {
    if (!editing) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      api<{ rows: PlannedEntry[] }>(
        planning +
          "?" +
          new URLSearchParams({
            state: "open",
            direction: movement.direction,
            query,
            page_size: "500",
          }),
        { signal: controller.signal },
      )
        .then((r) => setEntries(r.rows))
        .catch((e) => {
          if (!controller.signal.aborted) setError(e.message);
        });
    }, 200);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [planning, movement.direction, editing, query]);
  function update(key: string, values: Partial<Row>) {
    setRows((old) => old.map((r) => (r.key === key ? { ...r, ...values } : r)));
    setPreview(null);
    setConfirmed(false);
    setError("");
  }
  const prepared = rows.map((row) => {
    const amount = cents(row.amount),
      remaining = row.title ? cents(row.title.outstanding) : 0n;
    const discount =
      row.title && row.treatment === "DISCOUNT" && remaining > amount
        ? remaining - amount
        : 0n;
    const surcharge = row.title && amount > remaining ? amount - remaining : 0n;
    return { ...row, cash: amount, discount, surcharge };
  });
  const adjustments = prepared.some((r) => r.discount || r.surcharge);
  const payload = {
    request_key: requestKey,
    expected_transaction_version: movement.version,
    notes,
    confirm_adjustments: confirmed,
    rows: prepared.map((r) => ({
      entry_id: r.title?.id ?? null,
      expected_entry_version: r.title?.version ?? null,
      party_id: r.party_id || null,
      category_id: r.category_id,
      subcategory_id: r.subcategory_id,
      cost_center_id: r.cost_center_id,
      amount: decimal(r.cash),
      discount: decimal(r.discount),
      surcharge: decimal(r.surcharge),
      finish: Boolean(
        r.title &&
          (r.treatment === "DISCOUNT" || r.cash >= cents(r.title.outstanding)),
      ),
    })),
  };
  const invalid =
    !rows.length ||
    difference !== 0n ||
    prepared.some(
      (r) =>
        r.cash <= 0n ||
        !r.category_id ||
        !r.subcategory_id ||
        !r.cost_center_id,
    );
  async function review() {
    setBusy(true);
    setError("");
    try {
      const result = await api<{
        rows: { remaining: string; principal: string }[];
      }>(path + "/preview", { method: "POST", body: JSON.stringify(payload) });
      setPreview(result.rows);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function save() {
    setBusy(true);
    setError("");
    try {
      const result = await api<{ allocation_pending?: string[] }>(path, {
        method: "POST",
        body: JSON.stringify(payload),
      });
      window.dispatchEvent(new Event("finare:planning-changed"));
      onDone(
        "Recebimento distribuído e baixas registradas." +
          (result.allocation_pending?.length
            ? " Rateio pendente: " +
              result.allocation_pending.join(" ") +
              " Revise em Critérios de Rateio."
            : ""),
      );
    } catch (e) {
      setError((e as Error).message);
      setPreview(null);
    } finally {
      setBusy(false);
    }
  }
  async function reverse() {
    if (
      !window.confirm(
        "Desvincular todos os títulos deste recebimento? As parcelas por cliente e centro de custos serão preservadas.",
      )
    )
      return;
    setBusy(true);
    setError("");
    try {
      await api(planning + "/links/" + movement.id + "/reverse", {
        method: "POST",
        body: "{}",
      });
      window.dispatchEvent(new Event("finare:planning-changed"));
      onDone("Baixas desfeitas. Distribuição por cliente preservada.");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section
      className="receipt-distribution"
      aria-label="Distribuição do recebimento"
    >
      <div className="receipt-total">
        <span>
          Valor do extrato · fixo{" "}
          <strong>{brl(movement.amount, movement.direction)}</strong>
        </span>
        {editing && (
          <>
            <span>
              Distribuído{" "}
              <strong>{brl(decimal(total), movement.direction)}</strong>
            </span>
            <span
              className={difference ? "receipt-unbalanced" : "receipt-balanced"}
            >
              {difference > 0n
                ? "Falta distribuir"
                : difference < 0n
                  ? "Excede o extrato"
                  : "Valores conferem"}
              <strong>
                {brl(decimal(difference < 0n ? -difference : difference))}
              </strong>
            </span>
          </>
        )}
      </div>
      {saved && !editing ? (
        <>
          <div className="receipt-saved-list">
            {saved.rows.map((r) => (
              <article key={r.id}>
                <strong>{r.party_name ?? "Sem cliente vinculado"}</strong>
                <span>
                  {r.cost_center_name} · {r.category_name} /{" "}
                  {r.subcategory_name}
                </span>
                <span>
                  {r.entry_description
                    ? `${r.linked ? "Vinculado" : "Desvinculado"}: ${r.entry_description}`
                    : "Sem título prévio"}
                </span>
                <strong>{brl(r.amount, movement.direction)}</strong>
                {(cents(r.discount) > 0n || cents(r.surcharge) > 0n) && (
                  <small>
                    Desconto: {brl(r.discount)} · Acréscimo: {brl(r.surcharge)}
                  </small>
                )}
              </article>
            ))}
          </div>
          {saved.rows.some((r) => r.linked) ? (
            <ActionButton
              label="Desvincular todos os títulos"
              icon={Unlink}
              tone="neutral"
              onClick={() => void reverse()}
              disabled={busy}
            />
          ) : (
            <button
              type="button"
              onClick={() => {
                setRows(
                  saved.rows.map((r) => ({
                    ...r,
                    key: crypto.randomUUID(),
                    title: null,
                    treatment: "KEEP_OPEN",
                  })),
                );
                setEditing(true);
              }}
            >
              Revisar distribuição
            </button>
          )}
        </>
      ) : (
        <>
          <p className="receipt-hint">
            Adicione títulos existentes ou identifique parcelas sem título
            prévio. Distribua o valor efetivamente recebido em cada linha.
          </p>
          <fieldset
            disabled={busy || Boolean(preview)}
            className="receipt-lines"
          >
            {prepared.map((r, index) => (
              <article className="receipt-line" key={r.key}>
                <header>
                  <strong>Parcela {index + 1}</strong>
                  <ActionButton
                    label={`Remover parcela ${index + 1}`}
                    icon={Trash2}
                    tone="danger"
                    disabled={rows.length === 1}
                    onClick={() => {
                      setRows((old) => old.filter((a) => a.key !== r.key));
                      setPreview(null);
                    }}
                  />
                </header>
                <div className="receipt-fields">
                  <div className="receipt-title field">
                    <label>Título existente (opcional)</label>
                    <SearchSelect
                      ariaLabel={`Título da parcela ${index + 1}`}
                      value={r.title?.id ?? ""}
                      onSearchChange={setQuery}
                      onChange={(id) => {
                        const title = entries.find((e) => e.id === id);
                        if (!title) {
                          update(r.key, {
                            title: null,
                            treatment: "KEEP_OPEN",
                          });
                          return;
                        }
                        const rest =
                          received -
                          prepared
                            .filter((a) => a.key !== r.key)
                            .reduce((n, a) => n + a.cash, 0n);
                        const amount =
                          rest > 0n && rest < cents(title.outstanding)
                            ? rest
                            : cents(title.outstanding);
                        update(r.key, {
                          title,
                          amount: decimal(amount),
                          party_id: title.party_id ?? "",
                          category_id: title.category_id,
                          subcategory_id: title.subcategory_id,
                          cost_center_id: title.cost_center_id ?? "",
                          treatment: "KEEP_OPEN",
                        });
                      }}
                      options={[
                        { value: "", label: "Sem título prévio" },
                        ...[
                          ...new Map(
                            [...(r.title ? [r.title] : []), ...entries].map(
                              (e) => [e.id, e],
                            ),
                          ).values(),
                        ]
                          .filter(
                            (e) =>
                              e.id === r.title?.id ||
                              !rows.some((a) => a.title?.id === e.id),
                          )
                          .map((e) => ({
                            value: e.id,
                            label: `${e.description} · ${brazilDate(e.due_on)} · ${brl(e.outstanding, e.direction)}`,
                          })),
                      ]}
                    />
                  </div>
                  {(
                    [
                      ["party_id", "Cliente / Fornecedor", "parties"],
                      ["cost_center_id", "Centro de Custos", "cost-centers"],
                      ["category_id", "Classificação", "categories"],
                      ["subcategory_id", "Subclassificação", "subcategories"],
                    ] as const
                  ).map(([key, label, table]) => (
                    <div className="field" key={key}>
                      <label>{label}</label>
                      <SearchSelect
                        ariaLabel={`${label} da parcela ${index + 1}`}
                        value={r[key]}
                        onChange={(value) =>
                          update(r.key, {
                            [key]: value,
                            ...(key === "category_id"
                              ? { subcategory_id: "" }
                              : {}),
                          })
                        }
                        options={[
                          { value: "", label: "Selecione" },
                          ...(catalogs[table] ?? [])
                            .filter(
                              (a) =>
                                a.active &&
                                (table !== "categories" ||
                                  a.kind ===
                                    (movement.direction === "CREDIT"
                                      ? "REVENUE"
                                      : "EXPENSE")) &&
                                (table !== "subcategories" ||
                                  a.category_id === r.category_id),
                            )
                            .map((a) => ({
                              value: a.id,
                              label: String(a.display_name ?? a.name),
                            })),
                        ]}
                      />
                    </div>
                  ))}
                  <label>
                    Valor recebido (R$)
                    <MoneyInput
                      value={r.amount}
                      direction={movement.direction}
                      onChange={(value) => update(r.key, { amount: value })}
                    />
                  </label>
                </div>
                {r.title && (
                  <div className="receipt-adjustment">
                    <span>
                      Saldo do título:{" "}
                      <strong>
                        {brl(r.title.outstanding, movement.direction)}
                      </strong>
                    </span>
                    {r.cash < cents(r.title.outstanding) ? (
                      <SearchSelect
                        ariaLabel={`Diferença da parcela ${index + 1}`}
                        value={r.treatment}
                        onChange={(v) => update(r.key, { treatment: v })}
                        options={[
                          {
                            value: "KEEP_OPEN",
                            label: `Manter ${brl(decimal(cents(r.title.outstanding) - r.cash))} em aberto`,
                          },
                          {
                            value: "DISCOUNT",
                            label: `Desconto comercial de ${brl(decimal(cents(r.title.outstanding) - r.cash))} e quitar`,
                          },
                        ]}
                      />
                    ) : r.surcharge > 0n ? (
                      <span>
                        Acréscimo comercial:{" "}
                        <strong>{brl(decimal(r.surcharge))}</strong> · Quita o
                        título
                      </span>
                    ) : (
                      <span>Quita o título</span>
                    )}
                  </div>
                )}
              </article>
            ))}
            <button
              type="button"
              className="receipt-add"
              onClick={() => setRows((old) => [...old, blank(difference)])}
            >
              <Plus size={16} /> Adicionar parcela
            </button>
            <label>
              Descrição Complementar (opcional)
              <textarea
                rows={2}
                value={notes}
                maxLength={4000}
                onChange={(e) => {
                  onNotesChange(e.target.value);
                  setPreview(null);
                }}
              />
            </label>
          </fieldset>
          {preview ? (
            <div className="receipt-preview">
              <strong>Conferência da distribuição</strong>
              {preview.map((r, index) => (
                <p key={rows[index].key}>
                  Parcela {index + 1}:{" "}
                  {brl(decimal(prepared[index].cash), movement.direction)}
                  {rows[index].title
                    ? ` · Saldo restante do título: ${brl(r.remaining)}`
                    : " · Sem título prévio"}
                  {prepared[index].discount > 0n
                    ? ` · Desconto: ${brl(decimal(prepared[index].discount))}`
                    : ""}
                  {prepared[index].surcharge > 0n
                    ? ` · Acréscimo: ${brl(decimal(prepared[index].surcharge))}`
                    : ""}
                </p>
              ))}
              {adjustments && (
                <label className="checkbox">
                  <input
                    type="checkbox"
                    checked={confirmed}
                    onChange={(e) => setConfirmed(e.target.checked)}
                  />{" "}
                  Confirmo os descontos e acréscimos comerciais
                </label>
              )}
              <div className="actions">
                <button
                  type="button"
                  onClick={() => {
                    setPreview(null);
                    setConfirmed(false);
                  }}
                  disabled={busy}
                >
                  Voltar e ajustar
                </button>
                <button
                  type="button"
                  className="primary"
                  disabled={busy || (adjustments && !confirmed)}
                  onClick={() => void save()}
                >
                  {busy ? "Salvando…" : "Confirmar distribuição e baixas"}
                </button>
              </div>
            </div>
          ) : (
            <button
              type="button"
              className="primary"
              disabled={busy || invalid}
              onClick={() => void review()}
            >
              Conferir distribuição
            </button>
          )}
        </>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
