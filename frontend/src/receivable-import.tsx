import { useRef, useState } from "react";
import { api } from "./api";
import { Modal } from "./modal";
import { SearchSelect } from "./search-select";
import { brl, brazilDate } from "./statement-import";
import type { RecordData } from "./catalogs";
import "./receivable-import.css";

type Totals = {
  status: string;
  count: number;
  original: string;
  received: string;
  outstanding: string;
  loss: string;
};
type ImportRow = {
  row: number;
  name: string;
  document: string;
  description: string;
  due_on: string;
  status: string;
  original: string;
  received: string;
  outstanding: string;
  party_name: string;
  action: string;
  error: string;
};
type Preview = {
  rows: ImportRow[];
  new: number;
  existing: number;
  errors: number;
  ready: boolean;
  token: string;
  totals: Totals[];
  dimensions: { category: string; subcategory: string; center: string };
};
type Reconciliation = {
  open_overview: Record<string, { count: number; receivable: string }>;
  count: number;
  current_count: number;
  totals: Totals[];
  current_received: string;
  current_outstanding: string;
  current_loss: string;
  current_total: string;
};
const normalize = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim()
    .replace(/\s+/g, " ");
function SourceTotals({ rows }: { rows: Totals[] }) {
  return (
    <div className="table-scroll">
      <table className="receivable-source-totals">
        <thead>
          <tr>
            <th>Situação na origem</th>
            <th data-numeric>Títulos</th>
            <th data-numeric>Valor Original</th>
            <th data-numeric>Recebido</th>
            <th data-numeric>Em Aberto</th>
            <th data-numeric>Perda</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.status}>
              <th>{row.status}</th>
              <td data-numeric>{row.count}</td>
              {[row.original, row.received, row.outstanding, row.loss].map(
                (v, i) => (
                  <td data-numeric key={i}>
                    {brl(v)}
                  </td>
                ),
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
export function ReceivableImport({
  organizationId,
  catalogs,
  onImported,
}: {
  organizationId: string;
  catalogs: Record<string, RecordData[]>;
  onImported: (message: string) => void;
}) {
  const endpoint = `/organizations/${organizationId}/receivable-import`;
  const [open, setOpen] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const [source, setSource] = useState<{
    file_name: string;
    content: string;
  } | null>(null);
  const [category, setCategory] = useState(""),
    [sub, setSub] = useState(""),
    [center, setCenter] = useState("");
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [preview, setPreview] = useState<Preview | null>(null),
    [page, setPage] = useState(1),
    [onlyErrors, setOnlyErrors] = useState(false);
  const [reconciliation, setReconciliation] = useState<Reconciliation | null>(
    null,
  );
  const fileRef = useRef<HTMLInputElement>(null);
  const options = (key: string, rows = catalogs[key] ?? []) =>
    rows
      .filter((r) => r.active !== false)
      .map((r) => ({ value: r.id, label: String(r.display_name ?? r.name) }));
  function start() {
    setOpen(true);
    setSource(null);
    setPreview(null);
    setMapping({});
    setError("");
    setPage(1);
    setOnlyErrors(false);
    const chosen = (catalogs.categories ?? []).find(
      (r) => normalize(String(r.name)) === "recebimento",
    );
    setCategory(chosen?.id ?? "");
    setSub(
      (catalogs.subcategories ?? []).find(
        (r) =>
          r.category_id === chosen?.id &&
          normalize(String(r.name)) === "pix faturado",
      )?.id ?? "",
    );
    setCenter(
      (catalogs["cost-centers"] ?? []).find(
        (r) => normalize(String(r.name)) === "franquia",
      )?.id ?? "",
    );
  }
  async function read(file?: File) {
    setPreview(null);
    setError("");
    setSource(null);
    setMapping({});
    if (!file) return;
    if (file.size > 20 * 1024 * 1024) {
      setError("Selecione um arquivo de até 20 MB.");
      return;
    }
    const reader = new FileReader();
    reader.onload = () =>
      setSource({
        file_name: file.name,
        content: String(reader.result).split(",")[1],
      });
    reader.onerror = () => setError("Não foi possível ler a planilha.");
    reader.readAsDataURL(file);
  }
  const payload = () => ({
    ...source,
    category_id: category,
    subcategory_id: sub,
    cost_center_id: center,
    party_mapping: mapping,
  });
  async function review() {
    setBusy(true);
    setError("");
    try {
      setPreview(
        await api<Preview>(endpoint + "/preview", {
          method: "POST",
          body: JSON.stringify(payload()),
        }),
      );
      setPage(1);
    } catch (e) {
      setError((e as Error).message);
      setPreview(null);
    } finally {
      setBusy(false);
    }
  }
  async function confirm() {
    if (!preview) return;
    setBusy(true);
    setError("");
    try {
      const result = await api<{ created: number; existing: number }>(
        endpoint + "/commit",
        {
          method: "POST",
          body: JSON.stringify({ ...payload(), token: preview.token }),
        },
      );
      setOpen(false);
      onImported(
        `${result.created} títulos importados do Conta Azul. ${result.existing} já estavam importados. Histórico recebido não gera nova movimentação financeira.`,
      );
      setReconciliation(
        await api<Reconciliation>(endpoint + "/reconciliation"),
      );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function reconcile() {
    setBusy(true);
    setError("");
    try {
      setReconciliation(
        await api<Reconciliation>(endpoint + "/reconciliation"),
      );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const visible = preview?.rows.filter((r) => !onlyErrors || r.error) ?? [];
  return (
    <>
      <button onClick={start} disabled={busy}>
        Importar Carteira
      </button>
      <button onClick={() => void reconcile()} disabled={busy}>
        Conferir Conta Azul
      </button>
      {error && !open && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {open && (
        <Modal
          title="Importar Carteira do Conta Azul"
          busy={busy}
          onClose={() => setOpen(false)}
        >
          <p>
            Importe os títulos vinculando os clientes já cadastrados.
            Recebimentos históricos e perdas não criam movimentos no extrato,
            DRE ou realizado financeiro. Apenas o saldo em aberto participa da
            previsão de caixa.
          </p>
          <div className="receivable-import-fields">
            <label>
              Classificação
              <SearchSelect
                ariaLabel="Classificação da carteira"
                value={category}
                options={options(
                  "categories",
                  (catalogs.categories ?? []).filter(
                    (r) => r.kind === "REVENUE",
                  ),
                )}
                onChange={(v) => {
                  setCategory(v);
                  setSub("");
                  setPreview(null);
                }}
              />
            </label>
            <label>
              Subclassificação
              <SearchSelect
                ariaLabel="Subclassificação da carteira"
                value={sub}
                options={options(
                  "subcategories",
                  (catalogs.subcategories ?? []).filter(
                    (r) => r.category_id === category,
                  ),
                )}
                onChange={(v) => {
                  setSub(v);
                  setPreview(null);
                }}
              />
            </label>
            <label>
              Centro de Custos
              <SearchSelect
                ariaLabel="Centro de custos da carteira"
                value={center}
                options={options("cost-centers")}
                onChange={(v) => {
                  setCenter(v);
                  setPreview(null);
                }}
              />
            </label>
          </div>
          <label className="receivable-import-file">
            Planilha de Contas a Receber
            <input
              ref={fileRef}
              type="file"
              accept=".xls,.xlsx"
              disabled={busy}
              onChange={(e) => void read(e.target.files?.[0])}
            />
          </label>
          <p className="page-subtitle">
            Observação em todos os títulos: <strong>Conta Azul</strong>. Conta
            bancária não será atribuída pela importação.
          </p>
          <div className="actions transaction-save">
            <button
              className="primary"
              disabled={busy || !source || !category || !sub || !center}
              onClick={() => void review()}
            >
              {busy ? "Conferindo…" : "Conferir Carteira"}
            </button>
          </div>
          {preview && (
            <>
              <p role="status">
                <strong>{preview.rows.length} títulos</strong> · {preview.new}{" "}
                novos · {preview.existing} já importados · {preview.errors} para
                revisar
              </p>
              <SourceTotals rows={preview.totals} />
              <label className="receivable-import-errors">
                <input
                  type="checkbox"
                  checked={onlyErrors}
                  onChange={(e) => {
                    setOnlyErrors(e.target.checked);
                    setPage(1);
                  }}
                />
                Somente registros para revisar
              </label>
              <div className="table-scroll receivable-import-rows">
                <table className="receivable-import-table">
                  <thead>
                    <tr>
                      {[
                        "Cliente / Título",
                        "Vencimento",
                        "Situação",
                        "Original",
                        "Recebido",
                        "Em Aberto",
                        "Conferência",
                      ].map((h) => (
                        <th key={h}>{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {visible.slice((page - 1) * 100, page * 100).map((row) => (
                      <tr key={row.row}>
                        <td>
                          <strong>{row.name}</strong>
                          <small>
                            {row.description} · Linha {row.row}
                          </small>
                          {row.party_name && (
                            <small>Vínculo: {row.party_name}</small>
                          )}
                        </td>
                        <td>{brazilDate(row.due_on)}</td>
                        <td>{row.status}</td>
                        {[row.original, row.received, row.outstanding].map(
                          (v, i) => (
                            <td data-numeric key={i}>
                              {brl(v)}
                            </td>
                          ),
                        )}
                        <td>
                          {row.error ? (
                            <>
                              <p className="error">{row.error}</p>
                              {!row.party_name && (
                                <SearchSelect
                                  ariaLabel={"Cliente da linha " + row.row}
                                  value={
                                    mapping[
                                      row.document || normalize(row.name)
                                    ] ?? ""
                                  }
                                  options={options("parties")}
                                  onChange={(v) => {
                                    setMapping((old) => ({
                                      ...old,
                                      [row.document || normalize(row.name)]: v,
                                    }));
                                    setPreview({ ...preview, ready: false });
                                  }}
                                />
                              )}
                            </>
                          ) : row.action === "existing" ? (
                            "Já importado"
                          ) : (
                            "Novo título"
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="actions transaction-save">
                <button
                  disabled={page === 1}
                  onClick={() => setPage((p) => p - 1)}
                >
                  Anterior
                </button>
                <span>
                  Página {page} de{" "}
                  {Math.max(1, Math.ceil(visible.length / 100))}
                </span>
                <button
                  disabled={page * 100 >= visible.length}
                  onClick={() => setPage((p) => p + 1)}
                >
                  Próxima
                </button>
              </div>
              <div className="actions transaction-save">
                <button
                  className="primary"
                  disabled={busy || !preview.ready || preview.new === 0}
                  onClick={() => void confirm()}
                >
                  {busy ? "Importando…" : `Importar ${preview.new} títulos`}
                </button>
                <button disabled={busy} onClick={() => setOpen(false)}>
                  Cancelar
                </button>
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
      {reconciliation && (
        <Modal
          title="Conferência da Carteira Conta Azul"
          onClose={() => setReconciliation(null)}
        >
          <p>
            <strong>{reconciliation.count} títulos importados</strong>. Estes
            são os valores preservados da carga, por situação na origem.
          </p>
          <SourceTotals rows={reconciliation.totals} />
          <div className="receivable-reconciliation-current">
            <strong>Carteira atual no Finare</strong>
            <p>
              {reconciliation.current_count} títulos · Recebido:{" "}
              {brl(reconciliation.current_received)} · Em aberto:{" "}
              {brl(reconciliation.current_outstanding)} · Perda:{" "}
              {brl(reconciliation.current_loss)}
            </p>
            <p>
              <strong>
                Recebido + em aberto: {brl(reconciliation.current_total)}
              </strong>
            </p>
          </div>
          <div className="receivable-open-breakdown">
            {[
              ["overdue", "Vencidos"],
              ["due_today", "Vencem hoje"],
              ["upcoming", "A vencer"],
            ].map(([key, label]) => (
              <p key={key}>
                <strong>{label}:</strong>{" "}
                {reconciliation.open_overview[key]?.count ?? 0} títulos ·{" "}
                {brl(reconciliation.open_overview[key]?.receivable ?? "0.00")}
              </p>
            ))}
          </div>
          <p className="page-subtitle">
            A carteira atual reflete baixas e revisões posteriores à importação.
            O histórico recebido da carga não gera nova movimentação financeira.
          </p>
          <button onClick={() => setReconciliation(null)}>Fechar</button>
        </Modal>
      )}
    </>
  );
}
