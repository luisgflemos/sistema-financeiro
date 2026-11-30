import {
  Check,
  Download,
  FileSpreadsheet,
  Upload,
  ArrowRight,
  RotateCcw,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { api } from "./api";
import { Modal } from "./modal";
import { SearchSelect } from "./search-select";
import type { CatalogId } from "./catalogs";

type Kind = Exclude<CatalogId, "subcategories" | "customer-groups">;
type Source = {
  file_name: string;
  content: string;
  sheet?: string;
  header_row: number;
};
type Suggestion = { column: number; reason: string; confidence: string };
type Preview = {
  sheets: string[];
  headers: string[];
  sample: string[][];
  total: number;
  fields: { name: string; label: string; required: boolean }[];
  mapping: Record<string, number>;
  suggestions: Record<string, Suggestion>;
  ambiguities: Record<string, Suggestion[]>;
};
type Report = {
  rows: {
    row: number;
    status: string;
    message: string;
    values?: Record<string, string>;
  }[];
  ignored?: number;
  new: number;
  duplicates: number;
  errors: number;
};

export function TableImport({
  kind,
  organizationId,
  onDone,
  onBusyChange,
}: {
  kind: Kind;
  organizationId: string;
  onDone: () => void;
  onBusyChange: (busy: boolean) => void;
}) {
  const path = `/organizations/${organizationId}/table-imports/${kind}`;
  const [source, setSource] = useState<Source | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [mapping, setMapping] = useState<Record<string, number>>({});
  const [reviewed, setReviewed] = useState<Record<string, boolean>>({});
  const [constants, setConstants] = useState<Record<string, string>>({});
  const [report, setReport] = useState<Report | null>(null);
  const [onlyErrors, setOnlyErrors] = useState(false);
  const [ignoredRows, setIgnoredRows] = useState<number[]>([]);
  const [rowOverrides, setRowOverrides] = useState<
    Record<number, Record<string, string>>
  >({});
  const [editingRow, setEditingRow] = useState<number | null>(null);
  const [rowDraft, setRowDraft] = useState<Record<string, string>>({});
  const [committed, setCommitted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [dragging, setDragging] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  async function read(next: Source) {
    setPreview(null);
    setReport(null);
    setOnlyErrors(false);
    setIgnoredRows([]);
    setRowOverrides({});
    setEditingRow(null);
    const data = await api<Preview>(`${path}/preview`, {
      method: "POST",
      body: JSON.stringify(next),
    });
    setPreview(data);
    setMapping(data.mapping);
    setConstants({});
    setReviewed({});
  }

  async function choose(file?: File) {
    setSource(null);
    setPreview(null);
    setReport(null);
    setCommitted(false);
    setError("");
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) {
      setError("O limite por arquivo é 5 MB.");
      return;
    }
    setBusy(true);
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      let binary = "";
      for (let index = 0; index < bytes.length; index += 8192) {
        binary += String.fromCharCode(...bytes.subarray(index, index + 8192));
      }
      const next = {
        file_name: file.name,
        content: btoa(binary),
        header_row: 1,
      };
      setSource(next);
      await read(next);
    } catch (problem) {
      setError((problem as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function reload(next: Source) {
    setBusy(true);
    setError("");
    setSource(next);
    try {
      await read(next);
    } catch (problem) {
      setError((problem as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function execute(
    action: "validate" | "commit",
    nextIgnored = ignoredRows,
    nextOverrides = rowOverrides,
  ) {
    setBusy(true);
    setError("");
    try {
      const data = await api<Report>(`${path}/${action}`, {
        method: "POST",
        body: JSON.stringify({
          ...source,
          mapping,
          constants,
          ignored_rows: nextIgnored,
          row_overrides: nextOverrides,
        }),
      });
      setReport(data);
      if (action === "commit") setCommitted(true);
    } catch (problem) {
      setReport(null);
      setError((problem as Error).message);
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    onBusyChange(busy);
  }, [busy, onBusyChange]);

  const pending = Object.keys(preview?.suggestions ?? {}).filter(
    (name) => !reviewed[name],
  );
  const ambiguous = Object.keys(preview?.ambiguities ?? {}).filter(
    (name) => !reviewed[name],
  );
  const ready =
    !pending.length &&
    !ambiguous.length &&
    preview?.fields
      .filter((field) => field.required)
      .every(
        (field) => mapping[field.name] !== undefined || !!constants[field.name],
      );

  function fixedOptions(name: string) {
    if (name === "active")
      return [
        { value: "Sim", label: "Sim — todos ativos" },
        { value: "Não", label: "Não — todos inativos" },
      ];
    if (name === "type" && kind === "parties")
      return [
        { value: "Cliente", label: "Cliente" },
        { value: "Fornecedor", label: "Fornecedor" },
        { value: "Ambos", label: "Ambos" },
      ];
    return [];
  }

  const reviewFields =
    preview?.fields.filter(
      (field) =>
        mapping[field.name] !== undefined ||
        constants[field.name] !== undefined,
    ) ?? [];
  const step = committed || report ? 2 : preview ? 1 : 0;
  const guidance = {
    "bank-accounts": [
      ["Banco", "Informe o código de três dígitos, como 033."],
      [
        "Agência e conta",
        "Use formato de texto para preservar zeros à esquerda.",
      ],
      ["Moeda", "Se ficar vazia, será usada BRL."],
    ],
    categories: [
      ["Natureza", "Receita, Despesa ou Neutra."],
      ["Subclassificação", "Cada linha pode vincular uma sub à classificação."],
    ],
    "cost-centers": [
      [
        "Centro superior",
        "Opcional. Cadastre o superior antes dos subordinados.",
      ],
    ],
    parties: [
      ["Tipo", "Cliente, Fornecedor ou Ambos."],
      ["CPF ou CNPJ", "Pode conter pontos, barra e hífen."],
    ],
  }[kind];

  return (
    <div className="import-wizard" aria-busy={busy}>
      <ol className="import-steps" aria-label="Etapas da importação">
        {["Arquivo", "Associar colunas", "Revisar e importar"].map(
          (label, index) => (
            <li
              key={label}
              aria-current={step === index ? "step" : undefined}
              className={index < step ? "complete" : ""}
            >
              {index < step ? (
                <Check size={16} aria-hidden="true" />
              ) : (
                <span className="step-dot" />
              )}
              {label}
            </li>
          ),
        )}
      </ol>

      {!preview && !report && (
        <div className="import-start">
          <section
            className="import-upload-card"
            aria-labelledby="import-file-title"
          >
            <h3 id="import-file-title">Escolha o arquivo</h3>
            <p>Importe sua tabela e confira os dados antes de gravar.</p>
            <div
              className={
                dragging ? "import-dropzone dragging" : "import-dropzone"
              }
              onDragOver={(event) => {
                event.preventDefault();
                if (!busy) setDragging(true);
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={(event) => {
                event.preventDefault();
                setDragging(false);
                if (!busy) void choose(event.dataTransfer.files[0]);
              }}
            >
              <span className="upload-symbol">
                <Upload size={28} strokeWidth={1.7} aria-hidden="true" />
              </span>
              <strong>Arraste seu arquivo para cá</strong>
              <span>ou selecione no seu computador</span>
              <input
                ref={fileInput}
                className="sr-only"
                type="file"
                aria-label="Arquivo CSV ou XLSX"
                accept=".csv,.xlsx"
                disabled={busy}
                onChange={(event) => void choose(event.target.files?.[0])}
              />
              <button
                type="button"
                className="primary"
                disabled={busy}
                onClick={() => fileInput.current?.click()}
              >
                <FileSpreadsheet size={18} aria-hidden="true" />
                {busy ? "Lendo arquivo…" : "Selecionar arquivo"}
              </button>
              <small>CSV ou XLSX · Até 5 MB e 2.000 linhas</small>
            </div>
            {source && (
              <p className="import-reading" role="status">
                {source.file_name}
              </p>
            )}
          </section>
          <aside className="import-help">
            <section
              className="import-models"
              aria-labelledby="import-model-title"
            >
              <span className="import-side-icon">
                <FileSpreadsheet size={22} aria-hidden="true" />
              </span>
              <h3 id="import-model-title">Precisa de um modelo?</h3>
              <p>
                Baixe com as colunas deste cadastro e preencha seus registros.
              </p>
              <div className="import-downloads">
                <a href={`/api${path}/template?format=xlsx`} download>
                  <Download size={17} aria-hidden="true" /> Modelo XLSX
                </a>
                <a href={`/api${path}/template?format=csv`} download>
                  <Download size={17} aria-hidden="true" /> Modelo CSV
                </a>
              </div>
            </section>
            <details className="import-guidance">
              <summary>Orientações de preenchimento</summary>
              <dl>
                {guidance.map(([label, text]) => (
                  <div key={label}>
                    <dt>{label}</dt>
                    <dd>{text}</dd>
                  </div>
                ))}
                <div>
                  <dt>Ativo</dt>
                  <dd>Sim ou Não. Se ficar vazio, será usado Sim.</dd>
                </div>
              </dl>
            </details>
          </aside>
        </div>
      )}

      {source && preview && (
        <div className="import-filebar">
          <FileSpreadsheet size={22} aria-hidden="true" />
          <div>
            <strong>{source.file_name}</strong>
            <span>{preview.total} linhas encontradas</span>
          </div>
          {!committed && (
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setSource(null);
                setPreview(null);
                setReport(null);
                setError("");
              }}
            >
              <RotateCcw size={16} aria-hidden="true" /> Trocar arquivo
            </button>
          )}
        </div>
      )}

      {source && !report && (
        <fieldset className="import-working" disabled={busy}>
          <details className="import-source-options">
            <summary>Ajustar aba e cabeçalho</summary>
            <div className="import-source">
              {!!preview?.sheets.length && (
                <label>
                  Aba da planilha
                  <SearchSelect
                    ariaLabel="Aba da planilha"
                    value={source.sheet ?? preview.sheets[0]}
                    onChange={(selected) =>
                      void reload({ ...source, sheet: selected })
                    }
                    options={preview.sheets.map((sheet) => ({
                      value: sheet,
                      label: sheet,
                    }))}
                  />
                </label>
              )}
              <label>
                Linha do cabeçalho
                <input
                  type="number"
                  min={1}
                  max={100}
                  value={source.header_row}
                  onChange={(event) => {
                    setSource({
                      ...source,
                      header_row: Number(event.target.value),
                    });
                    setReport(null);
                    setPreview(null);
                  }}
                />
              </label>
              <button type="button" onClick={() => void reload(source)}>
                Ler cabeçalho
              </button>
            </div>
          </details>
          {preview && (
            <>
              <section
                className="import-section"
                aria-labelledby="mapping-title"
              >
                <header>
                  <h3 id="mapping-title">Associar colunas</h3>
                  <p>
                    Selecione uma coluna ou use um valor fixo para todo o lote.
                    Os campos com * são obrigatórios.
                  </p>
                </header>
                {(pending.length > 0 || ambiguous.length > 0) && (
                  <div className="import-suggestion-banner">
                    <div>
                      <strong>Identificação inteligente das colunas</strong>
                      <p>
                        {pending.length} sugestões para conferir.{" "}
                        {ambiguous.length} campos com mais de uma possibilidade.
                      </p>
                      <small>
                        Confira as sugestões em azul. Nos campos em amarelo,
                        escolha uma coluna ou Não importar.
                      </small>
                    </div>
                    {pending.length > 0 && (
                      <button
                        type="button"
                        onClick={() =>
                          setReviewed((previous) => ({
                            ...previous,
                            ...Object.fromEntries(
                              Object.keys(preview.suggestions).map((name) => [
                                name,
                                true,
                              ]),
                            ),
                          }))
                        }
                      >
                        Confirmar sugestões
                      </button>
                    )}
                  </div>
                )}
                <div className="import-mapping">
                  {preview.fields.map((field) => (
                    <div
                      className={`field ${!reviewed[field.name] && preview.suggestions[field.name] ? "mapping-suggested" : ""} ${!reviewed[field.name] && preview.ambiguities[field.name] ? "mapping-ambiguous" : ""}`}
                      key={field.name}
                    >
                      <label htmlFor={`mapping-${field.name}`}>
                        {field.label}
                        {field.required ? " *" : ""}
                      </label>
                      <SearchSelect
                        id={`mapping-${field.name}`}
                        value={
                          constants[field.name] !== undefined
                            ? "fixed"
                            : mapping[field.name] === undefined
                              ? ""
                              : String(mapping[field.name])
                        }
                        options={[
                          {
                            value: "",
                            label: "Não importar",
                            emphasis: "skip",
                          },
                          ...(fixedOptions(field.name).length
                            ? [
                                {
                                  value: "fixed",
                                  label: "Importar com valor fixo",
                                  emphasis: "fixed" as const,
                                },
                              ]
                            : []),
                          ...preview.headers.map((header, index) => ({
                            value: String(index),
                            label: `${index + 1} · ${header}`,
                          })),
                        ]}
                        onChange={(selected) => {
                          setReviewed((previous) => ({
                            ...previous,
                            [field.name]: true,
                          }));
                          setMapping((previous) => {
                            const next = { ...previous };
                            if (selected === "" || selected === "fixed")
                              delete next[field.name];
                            else next[field.name] = Number(selected);
                            return next;
                          });
                          setConstants((previous) => {
                            const next = { ...previous };
                            if (selected === "fixed")
                              next[field.name] = fixedOptions(
                                field.name,
                              )[0].value;
                            else delete next[field.name];
                            return next;
                          });
                          setReport(null);
                        }}
                      />
                      {!reviewed[field.name] &&
                        preview.suggestions[field.name] && (
                          <div className="mapping-explanation">
                            <strong>
                              Sugestão automática · Confiança{" "}
                              {preview.suggestions[
                                field.name
                              ].confidence.toLowerCase()}
                            </strong>
                            <small>
                              {preview.suggestions[field.name].reason}
                            </small>
                            <button
                              type="button"
                              onClick={() =>
                                setReviewed((previous) => ({
                                  ...previous,
                                  [field.name]: true,
                                }))
                              }
                            >
                              Confirmar {field.label}
                            </button>
                          </div>
                        )}
                      {!reviewed[field.name] &&
                        preview.ambiguities[field.name] && (
                          <div className="mapping-explanation">
                            <strong>Precisa da sua escolha</strong>
                            <small>
                              {preview.ambiguities[field.name]
                                .map((item) => preview.headers[item.column])
                                .join(" / ")}
                            </small>
                          </div>
                        )}
                      {constants[field.name] !== undefined && (
                        <div className="import-fixed-value">
                          <label htmlFor={`fixed-${field.name}`}>
                            Valor fixo de {field.label}
                          </label>
                          <SearchSelect
                            id={`fixed-${field.name}`}
                            value={constants[field.name]}
                            options={fixedOptions(field.name)}
                            onChange={(value) => {
                              setConstants((previous) => ({
                                ...previous,
                                [field.name]: value,
                              }));
                              setReport(null);
                            }}
                          />
                          <small>
                            Aplicado a todas as linhas deste arquivo.
                          </small>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </section>
              <details className="import-sample">
                <summary>
                  Ver prévia do arquivo <span>Primeiras 5 linhas</span>
                </summary>
                <div className="table-scroll">
                  <table>
                    <thead>
                      <tr>
                        {preview.headers.map((header, index) => (
                          <th key={index}>{header}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {preview.sample.map((row, index) => (
                        <tr key={index}>
                          {preview.headers.map((_, column) => (
                            <td key={column}>{row[column] ?? ""}</td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </details>
            </>
          )}
        </fieldset>
      )}

      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}

      {report && (
        <section className="import-review" aria-label="Resultado da validação">
          <header className="import-review-heading">
            <h3>
              {committed
                ? "Cadastros importados"
                : report.errors
                  ? "Revise os registros indicados"
                  : "Tudo pronto para importar"}
            </h3>
            <p role="status">
              {committed ? "Importação concluída." : "Validação concluída."}{" "}
              {report.errors
                ? "Corrija os erros antes de gravar os cadastros."
                : "Confira o resumo da carga."}
            </p>
          </header>
          {!!Object.keys(constants).length && (
            <div className="import-fixed-summary">
              <strong>Valores aplicados a todo o lote</strong>
              <ul>
                {preview?.fields
                  .filter((field) => constants[field.name] !== undefined)
                  .map((field) => (
                    <li key={field.name}>
                      {field.label}: {constants[field.name]}
                    </li>
                  ))}
              </ul>
            </div>
          )}
          <div className="import-totals">
            <div>
              <strong>{report.new}</strong>
              <span>Linhas com novos cadastros</span>
            </div>
            <div>
              <strong>{report.duplicates}</strong>
              <span>Já cadastradas</span>
            </div>
            <div className={report.errors ? "has-errors" : ""}>
              <strong>{report.errors}</strong>
              <span>Linhas com erro</span>
            </div>
          </div>
          {!!report.errors && (
            <div role="alert" className="import-validation-errors">
              <strong>
                Corrija{" "}
                {report.errors === 1
                  ? "esta linha"
                  : `estas ${report.errors} linhas`}{" "}
                na revisão:
              </strong>
              <ul>
                {report.rows
                  .filter((row) => row.status === "error")
                  .map((row) => (
                    <li key={row.row}>
                      <strong>Linha {row.row}:</strong> {row.message}
                    </li>
                  ))}
              </ul>
              <p>
                Nenhum cadastro deste lote foi gravado. Use Corrigir linha ou
                Ignorar linha para resolver as pendências aqui.
              </p>
            </div>
          )}
          {!!report.ignored && (
            <p role="status">
              <strong>
                {report.ignored} linha(s) ignorada(s) por sua escolha.
              </strong>{" "}
              Somente os novos cadastros válidos serão gravados. Você pode
              desfazer antes de confirmar.
            </p>
          )}
          <div className="import-report-tools">
            <strong>
              Prévia dos cadastros · {report.rows.length} registros
            </strong>
            {!committed && (
              <button
                type="button"
                aria-pressed={onlyErrors}
                onClick={() => setOnlyErrors(!onlyErrors)}
              >
                {onlyErrors
                  ? "Mostrar todos os registros"
                  : "Mostrar somente pendências"}
              </button>
            )}
          </div>
          <div className="table-scroll import-report">
            <table>
              <thead>
                <tr>
                  <th>Linha do arquivo</th>
                  {reviewFields.map((field) => (
                    <th key={field.name}>{field.label}</th>
                  ))}
                  <th>Observações</th>
                  {!committed && <th>Resolver</th>}
                </tr>
              </thead>
              <tbody>
                {[...report.rows]
                  .filter((row) => !onlyErrors || row.status === "error")
                  .sort(
                    (a, b) =>
                      Number(b.status === "error") -
                      Number(a.status === "error"),
                  )
                  .map((row) => (
                    <tr
                      key={row.row}
                      className={
                        row.status === "error" ? "import-row-error" : ""
                      }
                    >
                      <td>{row.row}</td>
                      {reviewFields.map((field) => (
                        <td key={field.name}>
                          {row.values?.[field.name] || "—"}
                        </td>
                      ))}
                      <td>
                        {row.message}
                        {rowOverrides[row.row] && (
                          <small> · Corrigida pelo operador</small>
                        )}
                      </td>
                      {!committed && (
                        <td>
                          <div className="actions">
                            {row.status === "error" && (
                              <>
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => {
                                    setEditingRow(row.row);
                                    setRowDraft(
                                      Object.fromEntries(
                                        Object.keys(mapping).map((field) => [
                                          field,
                                          row.values?.[field] ?? "",
                                        ]),
                                      ),
                                    );
                                  }}
                                >
                                  Corrigir linha {row.row}
                                </button>
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => {
                                    const next = [...ignoredRows, row.row];
                                    setIgnoredRows(next);
                                    void execute("validate", next);
                                  }}
                                >
                                  Ignorar linha {row.row}
                                </button>
                              </>
                            )}
                            {(row.status === "ignored" ||
                              rowOverrides[row.row]) && (
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => {
                                  const next = ignoredRows.filter(
                                    (number) => number !== row.row,
                                  );
                                  const edits = { ...rowOverrides };
                                  delete edits[row.row];
                                  setIgnoredRows(next);
                                  setRowOverrides(edits);
                                  void execute("validate", next, edits);
                                }}
                              >
                                Desfazer resolução da linha {row.row}
                              </button>
                            )}
                          </div>
                        </td>
                      )}
                    </tr>
                  ))}
                {onlyErrors && !report.errors && (
                  <tr>
                    <td colSpan={reviewFields.length + 3}>
                      Nenhuma pendência. Mostre todos os registros para conferir
                      a carga.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {editingRow !== null && (
        <Modal
          title={`Corrigir linha ${editingRow}`}
          onClose={() => setEditingRow(null)}
        >
          <form
            className="import-row-editor"
            onSubmit={(event) => {
              event.preventDefault();
              const edits = { ...rowOverrides, [editingRow]: rowDraft };
              setRowOverrides(edits);
              setEditingRow(null);
              void execute("validate", ignoredRows, edits);
            }}
          >
            <p>
              A correção será usada apenas nesta importação. Cadastros
              existentes não serão sobrescritos.
            </p>
            {preview?.fields
              .filter((field) => mapping[field.name] !== undefined)
              .map((field) => (
                <label key={field.name}>
                  {field.label}
                  <input
                    required={field.required}
                    maxLength={2000}
                    value={rowDraft[field.name] ?? ""}
                    onChange={(event) =>
                      setRowDraft({
                        ...rowDraft,
                        [field.name]: event.target.value,
                      })
                    }
                  />
                </label>
              ))}
            <div className="actions">
              <button type="submit" className="primary">
                Aplicar e validar
              </button>
              <button type="button" onClick={() => setEditingRow(null)}>
                Cancelar
              </button>
            </div>
          </form>
        </Modal>
      )}
      {(preview || report) && (
        <footer className="import-footer">
          <span>
            {committed
              ? "Os cadastros já estão disponíveis na Finare."
              : report
                ? report.errors
                  ? "A carga está bloqueada pelas linhas com erro indicadas acima."
                  : "A gravação será feita após sua confirmação."
                : "Confira o mapeamento antes de continuar."}
          </span>
          <div className="actions">
            {report && !committed && (
              <button
                type="button"
                disabled={busy}
                onClick={() => setReport(null)}
              >
                Voltar ao mapeamento
              </button>
            )}
            {!report && (
              <button
                className="primary"
                type="button"
                disabled={!ready || busy}
                onClick={() => void execute("validate")}
              >
                {busy ? "Validando…" : "Validar importação"}{" "}
                <ArrowRight size={17} aria-hidden="true" />
              </button>
            )}
            {report && !committed && !report.errors && (
              <button
                className="primary"
                type="button"
                disabled={busy}
                onClick={() => void execute("commit")}
              >
                {busy ? "Gravando…" : "Confirmar importação"}{" "}
                <ArrowRight size={17} aria-hidden="true" />
              </button>
            )}
            {committed && (
              <button type="button" className="primary" onClick={onDone}>
                Concluir <Check size={17} aria-hidden="true" />
              </button>
            )}
          </div>
        </footer>
      )}
    </div>
  );
}
