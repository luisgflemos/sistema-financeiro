import { useEffect, useState } from "react";
import { Undo2 } from "lucide-react";
import { api } from "./api";
import { Modal } from "./modal";
import { brl, brazilDate } from "./statement-import";
import "./identification-undo.css";

type Recent = {
  id: string;
  raw_description: string;
  posted_on: string;
  created_at: string;
  amount: string;
  direction: string;
  account_label: string;
  category_name: string | null;
  subcategory_name: string | null;
  cost_center_name: string | null;
  blocked_reason: string | null;
};

export function IdentificationUndo({
  base,
  onDone,
}: {
  base: string;
  onDone: (count: number) => void;
}) {
  const [opened, setOpened] = useState(false);
  const [rows, setRows] = useState<Recent[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [key, setKey] = useState("");
  useEffect(() => {
    setOpened(false);
    setRows([]);
    setSelected([]);
  }, [base]);
  async function open() {
    setOpened(true);
    setLoading(true);
    setError("");
    setSelected([]);
    setConfirming(false);
    setKey(crypto.randomUUID());
    try {
      setRows(
        (await api<{ rows: Recent[] }>(base + "/identification-undos")).rows,
      );
    } catch (e) {
      setError((e as Error).message);
      setRows([]);
    } finally {
      setLoading(false);
    }
  }
  async function undo() {
    setBusy(true);
    setError("");
    try {
      const result = await api<{ undone: number }>(
        base + "/identification-undos",
        {
          method: "POST",
          body: JSON.stringify({ ids: selected, request_key: key }),
        },
      );
      setOpened(false);
      onDone(result.undone);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <button type="button" onClick={() => void open()}>
        <Undo2 size={16} /> Desfazer classificações
      </button>
      {opened && (
        <Modal
          title="Desfazer Classificações"
          busy={busy}
          onClose={() => setOpened(false)}
        >
          <p>
            Últimas 10 classificações confirmadas por você nesta organização.
            Selecione uma ou mais para devolver aos pendentes de identificação.
          </p>
          {loading ? (
            <p role="status">Carregando confirmações…</p>
          ) : (
            <>
              {!rows.length && !error && (
                <p>Nenhuma classificação recente disponível.</p>
              )}
              <div className="identification-undo-list">
                {rows.map((row) => (
                  <label
                    className={
                      "identification-undo-row" +
                      (row.blocked_reason ? " is-blocked" : "")
                    }
                    key={row.id}
                  >
                    <input
                      type="checkbox"
                      aria-label={
                        "Desfazer classificação: " + row.raw_description
                      }
                      disabled={busy || confirming || !!row.blocked_reason}
                      checked={selected.includes(row.id)}
                      onChange={(e) => {
                        setSelected((old) =>
                          e.target.checked
                            ? [...old, row.id]
                            : old.filter((id) => id !== row.id),
                        );
                        setKey(crypto.randomUUID());
                      }}
                    />
                    <span className="identification-undo-info">
                      <strong>{row.raw_description}</strong>
                      <span>
                        {brazilDate(row.posted_on)} · {row.account_label}
                      </span>
                      <span>
                        {[
                          row.category_name,
                          row.subcategory_name,
                          row.cost_center_name,
                        ]
                          .filter(Boolean)
                          .join(" › ") || "Tratamento neutro"}
                      </span>
                      <small>
                        Confirmado em{" "}
                        {new Intl.DateTimeFormat("pt-BR", {
                          dateStyle: "short",
                          timeStyle: "short",
                          timeZone: "America/Sao_Paulo",
                        }).format(new Date(row.created_at))}
                      </small>
                      {row.blocked_reason && (
                        <small className="identification-undo-blocked">
                          {row.blocked_reason}
                        </small>
                      )}
                    </span>
                    <strong className="identification-undo-amount">
                      {brl(row.amount, row.direction)}
                    </strong>
                  </label>
                ))}
              </div>
              {confirming && (
                <p role="status">
                  Confirmar o desfazimento de {selected.length}{" "}
                  classificação(ões)? Os movimentos voltarão aos pendentes. O
                  extrato original e o histórico serão preservados.
                </p>
              )}
              <div className="actions">
                <button
                  type="button"
                  className="primary"
                  disabled={busy || !selected.length}
                  onClick={() =>
                    confirming ? void undo() : setConfirming(true)
                  }
                >
                  {busy
                    ? "Desfazendo…"
                    : confirming
                      ? "Confirmar desfazimento"
                      : `Desfazer ${selected.length} selecionada(s)`}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    confirming ? setConfirming(false) : setOpened(false)
                  }
                >
                  {confirming ? "Voltar à seleção" : "Fechar"}
                </button>
                {error && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void open()}
                  >
                    Atualizar lista
                  </button>
                )}
              </div>
            </>
          )}
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
        </Modal>
      )}
    </>
  );
}
