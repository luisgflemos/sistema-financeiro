import { useEffect, useState } from "react";
import { api } from "./api";
import { SearchSelect } from "./search-select";

export type ColumnMapping = {
  first_row: number;
  last_row: number;
  date: number;
  description: number;
  document: number | null;
  amount: number | null;
  credit: number | null;
  debit: number | null;
  balance: number | null;
  direction: number | null;
  order: "ascending" | "descending";
  decimal_format: "BR" | "DECIMAL";
  carry_date: boolean;
};
export type LayoutInfo = {
  recognized: boolean;
  issue: string | null;
  total_rows: number;
  suggested_first_row: number;
  headers: string[];
  column_count: number;
  rows: { row: number; values: string[] }[];
  accounts: { value: string; label: string }[];
};
type FileData = {
  file_name: string;
  content: string;
  account_id?: string;
  mapping?: ColumnMapping;
};
const normalize = (v: string) =>
  v
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
export function StatementMapping({
  path,
  file,
  info,
  onApply,
  onCancel,
}: {
  path: string;
  file: FileData;
  info: LayoutInfo;
  onApply: (mapping: ColumnMapping, account: string) => void;
  onCancel: () => void;
}) {
  const find = (patterns: RegExp[]) => {
    const index = info.headers.findIndex((v) =>
      patterns.some((p) => p.test(normalize(v))),
    );
    return index < 0 ? null : index;
  };
  const credit = find([/^credito/]),
    debit = find([/^debito/]);
  const [mapping, setMapping] = useState<ColumnMapping>(
    file.mapping ?? {
      first_row: info.suggested_first_row,
      last_row: info.total_rows,
      date: find([/^data$/]) ?? 0,
      description: find([/historico/, /descricao/, /lancamento/]) ?? 1,
      document: find([/documento/, /^dcto/]),
      amount: credit !== null && debit !== null ? null : find([/^valor/]),
      credit,
      debit,
      balance: find([/^saldo/]),
      direction: find([/^c\/?d$/, /^tipo$/]),
      order: "ascending",
      decimal_format: "BR",
      carry_date: false,
    },
  );
  const [account, setAccount] = useState(file.account_id ?? "");
  const [sample, setSample] = useState(info.rows);
  const [offset, setOffset] = useState(0);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  useEffect(() => {
    let active = true;
    setLoading(true);
    api<LayoutInfo>(path + "/layout?offset=" + offset, {
      method: "POST",
      body: JSON.stringify({
        file_name: file.file_name,
        content: file.content,
      }),
    })
      .then((v) => {
        if (active) setSample(v.rows);
      })
      .catch((e) => {
        if (active) setError((e as Error).message);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [offset, path, file.file_name, file.content]);
  const options = [
    { value: "", label: "Não usar" },
    ...Array.from({ length: info.column_count }, (_, i) => ({
      value: String(i),
      label: `Coluna ${i + 1}${info.headers[i] ? " · " + info.headers[i] : ""}`,
    })),
  ];
  const field = (
    key:
      | "date"
      | "description"
      | "document"
      | "amount"
      | "credit"
      | "debit"
      | "balance"
      | "direction",
    name: string,
    required = false,
  ) => (
    <div>
      <label htmlFor={"map-" + key}>{name}</label>
      <SearchSelect
        id={"map-" + key}
        value={mapping[key] === null ? "" : String(mapping[key])}
        options={required ? options.slice(1) : options}
        onChange={(value) =>
          setMapping({ ...mapping, [key]: value === "" ? null : Number(value) })
        }
      />
    </div>
  );
  const separated = mapping.amount === null;
  const keys = [
    mapping.date,
    mapping.description,
    mapping.document,
    mapping.amount,
    mapping.credit,
    mapping.debit,
    mapping.balance,
    mapping.direction,
  ].filter((v) => v !== null);
  const valid =
    account &&
    mapping.first_row >= 1 &&
    mapping.last_row >= mapping.first_row &&
    mapping.last_row <= info.total_rows &&
    new Set(keys).size === keys.length &&
    (!separated || (mapping.credit !== null && mapping.debit !== null));
  return (
    <section
      className="statement-mapping"
      aria-label="Mapear colunas do extrato"
    >
      <header>
        <strong>Associe as colunas do arquivo</strong>
        <button type="button" onClick={onCancel}>
          Fechar mapeamento
        </button>
      </header>
      <p>
        Selecione apenas as linhas dos movimentos, sem cabeçalhos, totais ou
        saldos de abertura. Confira a conta antes de continuar.
      </p>
      <div>
        <label htmlFor="mapped-account">Conta bancária</label>
        <SearchSelect
          id="mapped-account"
          value={account}
          options={info.accounts}
          onChange={setAccount}
        />
      </div>
      <div className="statement-mapping-fields">
        <label>
          Primeira linha de movimentos
          <input
            type="number"
            min={1}
            max={info.total_rows}
            value={mapping.first_row}
            onChange={(e) =>
              setMapping({ ...mapping, first_row: Number(e.target.value) })
            }
          />
        </label>
        <label>
          Última linha de movimentos
          <input
            type="number"
            min={mapping.first_row}
            max={info.total_rows}
            value={mapping.last_row}
            onChange={(e) =>
              setMapping({ ...mapping, last_row: Number(e.target.value) })
            }
          />
        </label>
        <div>
          <label htmlFor="map-order">Ordem no arquivo</label>
          <SearchSelect
            id="map-order"
            value={mapping.order}
            options={[
              { value: "ascending", label: "Mais antigo primeiro" },
              { value: "descending", label: "Mais recente primeiro" },
            ]}
            onChange={(value) =>
              setMapping({ ...mapping, order: value as ColumnMapping["order"] })
            }
          />
        </div>
        {field("date", "Data", true)}
        {field("description", "Histórico / Descrição", true)}
        {field("document", "Documento (opcional)")}
        <div>
          <label htmlFor="map-value-mode">Como os valores aparecem</label>
          <SearchSelect
            id="map-value-mode"
            value={separated ? "separate" : "signed"}
            options={[
              { value: "signed", label: "Uma coluna de valor (sinal ou C/D)" },
              {
                value: "separate",
                label: "Crédito e débito em colunas separadas",
              },
            ]}
            onChange={(value) =>
              setMapping({
                ...mapping,
                amount: value === "signed" ? (find([/^valor/]) ?? 2) : null,
                credit: value === "signed" ? null : credit,
                debit: value === "signed" ? null : debit,
                direction: null,
              })
            }
          />
        </div>
        {separated ? (
          <>
            {field("credit", "Crédito")}
            {field("debit", "Débito")}
          </>
        ) : (
          <>
            {field("amount", "Valor", true)}
            {field("direction", "Tipo C/D (opcional)")}
          </>
        )}
        {field("balance", "Saldo após o movimento (opcional)")}
        <div>
          <label htmlFor="map-decimals">Formato dos valores em texto</label>
          <SearchSelect
            id="map-decimals"
            value={mapping.decimal_format}
            options={[
              { value: "BR", label: "1.234,56 · padrão brasileiro" },
              { value: "DECIMAL", label: "1234.56 · ponto decimal" },
            ]}
            onChange={(value) =>
              setMapping({
                ...mapping,
                decimal_format: value as ColumnMapping["decimal_format"],
              })
            }
          />
        </div>
        <label className="statement-mapping-check">
          <input
            type="checkbox"
            checked={mapping.carry_date}
            onChange={(e) =>
              setMapping({ ...mapping, carry_date: e.target.checked })
            }
          />
          Repetir a data anterior quando estiver vazia
        </label>
      </div>
      <div className="statement-mapping-preview" aria-busy={loading}>
        <table>
          <thead>
            <tr>
              <th data-numeric>Linha</th>
              {Array.from({ length: info.column_count }, (_, i) => (
                <th key={i}>Coluna {i + 1}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {sample.map((row) => (
              <tr
                key={row.row}
                className={
                  row.row >= mapping.first_row && row.row <= mapping.last_row
                    ? "mapping-selected-row"
                    : ""
                }
              >
                <th data-numeric>{row.row}</th>
                {Array.from({ length: info.column_count }, (_, i) => (
                  <td key={i}>{row.values[i] ?? ""}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <footer>
        <div>
          <button
            type="button"
            disabled={loading || offset === 0}
            onClick={() => setOffset(Math.max(0, offset - 40))}
          >
            Anterior
          </button>
          <span>
            {" "}
            Linhas {offset + 1}–{Math.min(offset + 40, info.total_rows)} de{" "}
            {info.total_rows}{" "}
          </span>
          <button
            type="button"
            disabled={loading || offset + 40 >= info.total_rows}
            onClick={() => setOffset(offset + 40)}
          >
            Próximas
          </button>
        </div>
        <button
          type="button"
          className="primary"
          disabled={!valid || loading}
          onClick={() => onApply(mapping, account)}
        >
          Conferir dados mapeados
        </button>
      </footer>
      {!valid && (
        <small>
          Escolha a conta, o intervalo e colunas diferentes para cada campo
          obrigatório.
        </small>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
