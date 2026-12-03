import { useEffect, useState } from "react";
import { api } from "./api";
import { ActionButton } from "./action-button";
import { Pencil, Ban, RotateCcw } from "lucide-react";
import { Modal } from "./modal";
import { brl } from "./currency";
import { brazilDate } from "./statement-import";
import "./fin-actions.css";

export type FinProposal = {
  kind: "TEACH" | "CREATE_ENTRIES" | "KNOWLEDGE_STATE";
  title: string;
  request_key: string;
  payload: Record<string, unknown>;
};
type TeachingSummary = {
  title: string;
  kind: string;
  explanation: string;
  conditions: string[];
  suggested: Record<string, string>;
};
type SavedTeaching = {
  id: string;
  enabled: boolean;
  version: number;
  summary: TeachingSummary;
};
type Preview = {
  expected_revision: string;
  note?: string;
  summaries?: TeachingSummary[];
  dates?: string[];
  count?: number;
  total?: string;
  duplicates?: {
    description: string;
    due_on: string;
    expected_amount: string;
  }[];
  entry?: Record<string, unknown>;
  labels?: Record<string, string | null>;
};
const labels: Record<string, string> = {
  category_id: "Classificação",
  subcategory_id: "Subclassificação",
  cost_center_id: "Centro de Custos",
  party_id: "Cliente / Fornecedor",
  customer_group_id: "Grupo de Clientes",
  account_id: "Conta Bancária",
};
function TeachingCard({ summary }: { summary: TeachingSummary }) {
  return (
    <div className="fin-teaching-card">
      <strong>{summary.title}</strong>
      <span
        className={
          "badge " +
          (summary.kind === "RULE" ? "fin-rule-badge" : "fin-pattern-badge")
        }
      >
        {summary.kind === "RULE" ? "Regra ensinada" : "Padrão para revisão"}
      </span>
      <p>{summary.explanation}</p>
      <ul>
        {summary.conditions.map((c, i) => (
          <li key={i}>{c}</li>
        ))}
      </ul>
      <dl>
        {Object.entries(summary.suggested).map(([field, value]) => (
          <div key={field}>
            <dt>{labels[field] ?? field}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
export function FinReview({
  organizationId,
  proposal,
  onClose,
  onDone,
  onAdjust,
}: {
  organizationId: string;
  proposal: FinProposal;
  onClose: () => void;
  onDone: (message: string) => void;
  onAdjust: () => void;
}) {
  const [preview, setPreview] = useState<Preview | null>(null),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [duplicates, setDuplicates] = useState(false);
  const base = "/organizations/" + organizationId + "/assistant";
  const [reload, setReload] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setPreview(null);
    setError("");
    setDuplicates(false);
    api<Preview>(
      base +
        (proposal.kind === "TEACH"
          ? "/knowledge/preview"
          : proposal.kind === "KNOWLEDGE_STATE"
            ? "/knowledge/" + String(proposal.payload.id) + "/state-preview"
            : "/commands/entries/preview"),
      {
        method: "POST",
        body: JSON.stringify(
          proposal.kind === "KNOWLEDGE_STATE"
            ? {
                enabled: proposal.payload.enabled,
                expected_version: proposal.payload.expected_version,
              }
            : proposal.payload,
        ),
        signal: controller.signal,
      },
    )
      .then(setPreview)
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message);
      });
    return () => controller.abort();
  }, [base, proposal, reload]);
  async function confirm() {
    if (!preview || busy) return;
    setBusy(true);
    setError("");
    try {
      if (proposal.kind === "TEACH") {
        await api(base + "/knowledge/confirm", {
          method: "POST",
          body: JSON.stringify({
            ...proposal.payload,
            request_key: proposal.request_key,
            expected_revision: preview.expected_revision,
          }),
        });
        window.dispatchEvent(new CustomEvent("finare:knowledge-changed"));
        onDone(
          "Ensinamento confirmado e guardado para esta organização. Será usado nas próximas sugestões e reavaliações; nenhum lançamento foi confirmado automaticamente.",
        );
      } else if (proposal.kind === "KNOWLEDGE_STATE") {
        await api(
          base + "/knowledge/" + String(proposal.payload.id) + "/state",
          {
            method: "POST",
            body: JSON.stringify({
              enabled: proposal.payload.enabled,
              expected_version: proposal.payload.expected_version,
            }),
          },
        );
        window.dispatchEvent(new CustomEvent("finare:knowledge-changed"));
        onDone(
          proposal.payload.enabled
            ? "Ensinamento reativado após sua confirmação."
            : "Ensinamento desativado após sua confirmação. Nenhum lançamento confirmado foi alterado.",
        );
      } else {
        const saved = await api<{ created: number; repeated: boolean }>(
          base + "/commands/entries/confirm",
          {
            method: "POST",
            body: JSON.stringify({
              entry: proposal.payload,
              expected_revision: preview.expected_revision,
              confirm_duplicates: duplicates,
            }),
          },
        );
        window.dispatchEvent(new CustomEvent("finare:planning-changed"));
        onDone(
          saved.repeated
            ? "Esta solicitação já estava gravada. Nenhum lançamento foi duplicado."
            : saved.created +
                " lançamento(s) previsto(s) gravado(s) após sua confirmação.",
        );
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const direction = proposal.payload.direction as string | undefined;
  return (
    <Modal
      title={
        proposal.kind === "TEACH"
          ? "Confirmar Ensinamento"
          : proposal.kind === "KNOWLEDGE_STATE"
            ? "Confirmar Alteração"
            : "Confirmar Lançamentos"
      }
      onClose={() => {
        if (!busy) onClose();
      }}
    >
      <div className="fin-action-review">
        {error && (
          <>
            <p className="error" role="alert">
              {error}
            </p>
            <div className="actions">
              <button disabled={busy} onClick={() => setReload((v) => v + 1)}>
                Recarregar prévia
              </button>
              <button disabled={busy} onClick={onAdjust}>
                Ajustar pelo chat
              </button>
            </div>
          </>
        )}
        {!preview && !error && <p role="status">Preparando a prévia…</p>}
        {preview && (
          <>
            {preview.summaries?.map((summary, i) => (
              <TeachingCard key={i} summary={summary} />
            ))}
            {preview.note && <p>{preview.note}</p>}
            {preview.dates && (
              <>
                <p>
                  <strong>{String(proposal.payload.description)}</strong> ·{" "}
                  {direction === "DEBIT" ? "Despesa" : "Receita"}
                  {proposal.payload.estimated_value === true && (
                    <span className="planning-estimated-badge">
                      Valor Estimado
                    </span>
                  )}
                </p>
                <dl className="fin-entry-summary">
                  {Object.entries(preview.labels ?? {}).map(
                    ([field, value]) => (
                      <div key={field}>
                        <dt>{labels[field]}</dt>
                        <dd>{value || "Não informado"}</dd>
                      </div>
                    ),
                  )}
                </dl>
                <p>
                  <strong>
                    {preview.count} lançamento(s) · Total{" "}
                    {brl(preview.total!, direction)}
                  </strong>
                </p>
                <div className="fin-action-dates">
                  <table>
                    <thead>
                      <tr>
                        <th data-numeric>Parcela</th>
                        <th>Vencimento</th>
                        <th data-numeric>Valor</th>
                      </tr>
                    </thead>
                    <tbody>
                      {preview.dates.map((date, i) => (
                        <tr key={date}>
                          <td data-numeric>
                            {i + 1}/{preview.count}
                          </td>
                          <td>{brazilDate(date)}</td>
                          <td data-numeric>
                            {brl(
                              String(proposal.payload.expected_amount),
                              direction,
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {!!preview.duplicates?.length && (
                  <div className="fin-duplicate-review">
                    <strong>
                      {preview.duplicates.length} lançamento(s) semelhante(s) já
                      cadastrado(s).
                    </strong>
                    <ul>
                      {preview.duplicates.slice(0, 10).map((d, i) => (
                        <li key={i}>
                          {brazilDate(d.due_on)} · {d.description} ·{" "}
                          {brl(d.expected_amount, direction)}
                        </li>
                      ))}
                    </ul>
                    <label>
                      <input
                        type="checkbox"
                        checked={duplicates}
                        onChange={(e) => setDuplicates(e.target.checked)}
                      />{" "}
                      Conferi os semelhantes e quero criar estes lançamentos
                      mesmo assim.
                    </label>
                  </div>
                )}
                <p>
                  São previsões. Não alteram os movimentos nem o saldo do
                  extrato bancário.
                </p>
              </>
            )}
            <div className="actions">
              <button
                className="primary"
                disabled={busy || (!!preview.duplicates?.length && !duplicates)}
                onClick={() => void confirm()}
              >
                {busy
                  ? "Confirmando…"
                  : proposal.kind === "TEACH"
                    ? "Confirmar ensinamento"
                    : proposal.kind === "KNOWLEDGE_STATE"
                      ? "Confirmar alteração"
                      : "Confirmar lançamentos"}
              </button>
              <button disabled={busy} onClick={onAdjust}>
                Ajustar pelo chat
              </button>
              <button disabled={busy} onClick={onClose}>
                Voltar
              </button>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}
export function FinKnowledge({
  organizationId,
  onClose,
  onTeach,
  onRevise,
}: {
  organizationId: string;
  onClose: () => void;
  onTeach: () => void;
  onRevise: (title: string) => void;
}) {
  const [rows, setRows] = useState<SavedTeaching[]>([]),
    [loading, setLoading] = useState(true),
    [error, setError] = useState(""),
    [search, setSearch] = useState(""),
    [pending, setPending] = useState<string | null>(null),
    [busy, setBusy] = useState(false);
  const base = "/organizations/" + organizationId + "/assistant/knowledge";
  const load = () =>
    api<{ rows: SavedTeaching[] }>(base).then((data) => setRows(data.rows));
  useEffect(() => {
    const controller = new AbortController();
    api<{ rows: SavedTeaching[] }>(base, { signal: controller.signal })
      .then((data) => setRows(data.rows))
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [base]);
  async function change(row: SavedTeaching) {
    setBusy(true);
    setError("");
    try {
      await api(base + "/" + row.id + "/state", {
        method: "POST",
        body: JSON.stringify({
          enabled: !row.enabled,
          expected_version: row.version,
        }),
      });
      setPending(null);
      await load();
      window.dispatchEvent(new CustomEvent("finare:knowledge-changed"));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      title="Ensinamentos do Fin"
      onClose={() => {
        if (!busy) onClose();
      }}
    >
      <div className="fin-knowledge">
        <div className="fin-knowledge-toolbar">
          <input
            aria-label="Pesquisar ensinamentos"
            placeholder="Pesquisar ensinamentos…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <button className="primary" onClick={onTeach}>
            Ensinar pelo chat
          </button>
        </div>
        <p>
          Memória compartilhada desta organização. As orientações afetam
          sugestões; a confirmação dos lançamentos continua com o operador.
        </p>
        {loading && <p role="status">Carregando ensinamentos…</p>}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        {!loading && !rows.length && (
          <p>
            Nenhum ensinamento confirmado. Descreva uma regra ou padrão na
            conversa com o Fin.
          </p>
        )}
        {rows
          .filter((row) =>
            (row.summary.title + " " + row.summary.explanation)
              .toLocaleLowerCase()
              .includes(search.toLocaleLowerCase()),
          )
          .map((row) => (
            <section
              key={row.id}
              className={row.enabled ? "" : "fin-teaching-disabled"}
            >
              <TeachingCard summary={row.summary} />
              <div className="actions">
                <span>
                  {row.enabled ? "Ativo" : "Desativado"} · Versão {row.version}
                </span>
                <ActionButton
                  icon={Pencil}
                  label="Revisar pelo chat"
                  disabled={busy}
                  onClick={() => onRevise(row.summary.title)}
                />
                <ActionButton
                  icon={row.enabled ? Ban : RotateCcw}
                  label={row.enabled ? "Desativar" : "Reativar"}
                  disabled={busy}
                  onClick={() => setPending(pending === row.id ? null : row.id)}
                />
              </div>
              {pending === row.id && (
                <div className="fin-state-confirm">
                  <p>
                    {row.enabled
                      ? "Parar de usar este ensinamento nas próximas sugestões?"
                      : "Voltar a usar este ensinamento nas próximas sugestões?"}{" "}
                    O histórico permanece preservado.
                  </p>
                  <button
                    className="primary"
                    disabled={busy}
                    onClick={() => void change(row)}
                  >
                    {row.enabled
                      ? "Confirmar desativação"
                      : "Confirmar reativação"}
                  </button>
                  <button disabled={busy} onClick={() => setPending(null)}>
                    Voltar
                  </button>
                </div>
              )}
            </section>
          ))}
      </div>
    </Modal>
  );
}
