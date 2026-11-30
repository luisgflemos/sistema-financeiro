import { useEffect, useState } from "react";
import { api } from "./api";
import { Modal } from "./modal";
import { brazilDate } from "./statement-import";
import type { PlannedEntry } from "./planning-page";
import "./collection-diary.css";

type Contact = {
  id: string;
  title: string;
  summary: string;
  expected_on: string;
  created_at: string;
  operator_name: string;
};
type Diary = { entry: PlannedEntry; rows: Contact[] };
const timestamp = (value: string) =>
  new Intl.DateTimeFormat("pt-BR", {
    dateStyle: "short",
    timeStyle: "short",
    timeZone: "America/Sao_Paulo",
  }).format(new Date(value));

export function CollectionDiary({
  organizationId,
  entry,
  onClose,
  onSaved,
}: {
  organizationId: string;
  entry: PlannedEntry;
  onClose: () => void;
  onSaved: (entry: PlannedEntry) => void;
}) {
  const [data, setData] = useState<Diary | null>(null);
  const [day, setDay] = useState("");
  const [summary, setSummary] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [requestKey, setRequestKey] = useState(() => crypto.randomUUID());
  const [notice, setNotice] = useState("");
  const path = `/organizations/${organizationId}/planned-entries/${entry.id}/collection-diary`;
  useEffect(() => {
    const controller = new AbortController();
    api<Diary>(path, { signal: controller.signal })
      .then(setData)
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [path]);
  const current = data?.entry ?? entry;
  const editable = ["open", "partial"].includes(current.state);
  async function save() {
    if (!data || busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const result = await api<{ entry: PlannedEntry }>(path, {
        method: "POST",
        body: JSON.stringify({
          expected_on: day,
          summary,
          expected_version: current.version,
          request_key: requestKey,
        }),
      });
      onSaved(result.entry);
      setData((old) => (old ? { ...old, entry: result.entry } : old));
      setDay("");
      setSummary("");
      setRequestKey(crypto.randomUUID());
      setNotice("Acompanhamento registrado. A Data Revisada foi atualizada.");
      setData(await api<Diary>(path));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal title="Diário de Cobrança" busy={busy} onClose={onClose}>
      <div className="collection-diary">
        <div className="diary-title">
          <strong>{current.description}</strong>
          <span>
            Vencimento Original: <b>{brazilDate(current.due_on)}</b>
          </span>
          <span>
            Data Revisada:{" "}
            <b>
              {current.revised_on
                ? brazilDate(current.revised_on)
                : "Não informada"}
            </b>
          </span>
        </div>
        {loading ? (
          <p role="status">Carregando acompanhamentos…</p>
        ) : (
          <>
            {editable ? (
              <form
                className="diary-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  void save();
                }}
              >
                <fieldset disabled={busy || !data}>
                  <div className="diary-form-row">
                    <label>
                      Data da cobrança
                      <input
                        value={new Intl.DateTimeFormat("pt-BR", {
                          timeZone: "America/Sao_Paulo",
                        }).format(new Date())}
                        readOnly
                      />
                    </label>
                    <label>
                      Nova Data Prevista
                      <input
                        type="date"
                        required
                        value={day}
                        onChange={(e) => {
                          setDay(e.target.value);
                          setRequestKey(crypto.randomUUID());
                        }}
                      />
                    </label>
                  </div>
                  <label>
                    Resumo da conversa
                    <textarea
                      required
                      minLength={3}
                      maxLength={4000}
                      rows={2}
                      value={summary}
                      onChange={(e) => {
                        setSummary(e.target.value);
                        setRequestKey(crypto.randomUUID());
                      }}
                    />
                  </label>
                  <div className="actions">
                    <button
                      className="primary"
                      disabled={!day || summary.trim().length < 3}
                    >
                      {busy ? "Registrando…" : "Registrar acompanhamento"}
                    </button>
                  </div>
                </fieldset>
              </form>
            ) : (
              <p>
                Este título está baixado ou cancelado. O diário permanece
                disponível para consulta.
              </p>
            )}
            <h3>Acompanhamentos · {data?.rows.length ?? 0}</h3>
            {!data?.rows.length && (
              <p className="page-subtitle">Nenhum acompanhamento registrado.</p>
            )}
            <ol className="diary-history">
              {data?.rows.map((row, index) => (
                <li key={row.id}>
                  <header>
                    <strong>{row.title}</strong>
                    {index === 0 && (
                      <span className="diary-current">Previsão vigente</span>
                    )}
                  </header>
                  <small>
                    {timestamp(row.created_at)} · {row.operator_name}
                  </small>
                  <p className="diary-summary">{row.summary}</p>
                  <span>
                    Nova Data Prevista: <b>{brazilDate(row.expected_on)}</b>
                  </span>
                </li>
              ))}
            </ol>
          </>
        )}
        {notice && (
          <p role="status" className="success">
            {notice}
          </p>
        )}
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
      </div>
    </Modal>
  );
}
