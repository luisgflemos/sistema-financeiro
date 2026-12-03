import { useEffect, useState } from "react";
import { api } from "./api";
import { Modal } from "./modal";
import { brl } from "./currency";
import { brazilDate } from "./statement-import";
import { SortHeader, useTableSort } from "./table-sort";
import "./allocation-movement-details.css";
type Share = { center_id: string; amount: string; percentage: string };
type Names = { id: string; name: string }[];
type Snapshot = {
  date: string;
  amount: string;
  description: string;
  rule: {
    name: string;
    method: string;
    source_center_id: string;
    category_id: string;
    subcategory_id?: string | null;
    explanation?: string;
  };
  basis: { start: string; end: string; values: Record<string, string> } | null;
  resolution?: { method: string; explanation?: string };
};
type Application = {
  category_id: string;
  subcategory_id: string;
  id: string;
  created_at: string;
  amount: string;
  snapshot: Snapshot;
  shares: Share[];
};
type Details = {
  transaction: {
    posted_on: string;
    raw_description: string;
    direction: string;
    amount: string;
    account_name: string;
  };
  allocated_amount: string;
  remaining_amount: string;
  applications: Application[];
  catalogs: { categories: Names; subcategories: Names; cost_centers: Names };
};
function Distribution({
  record,
  data,
}: {
  record: Application;
  data: Details;
}) {
  const sort = useTableSort("center"),
    s = record.snapshot;
  const center = (id: string) =>
    data.catalogs.cost_centers.find((n) => n.id === id)?.name ??
    "Centro não disponível";
  const direction = data.transaction.direction === "DEBIT" ? "DEBIT" : "CREDIT";
  const shares = [...record.shares].sort((a, b) => {
    const diff =
      sort.order.field === "center"
        ? center(a.center_id).localeCompare(center(b.center_id), "pt-BR")
        : Number(
            a[sort.order.field === "percentage" ? "percentage" : "amount"],
          ) -
          Number(
            b[sort.order.field === "percentage" ? "percentage" : "amount"],
          );
    return diff * (sort.order.direction === "asc" ? 1 : -1);
  });
  const method =
    s.resolution?.method === "CURRENT_MONTH"
      ? "Base do mês do lançamento"
      : s.resolution?.method === "CUSTOM"
        ? "Percentuais definidos para este lançamento"
        : ({
            EQUAL: "Divisão igual",
            CUSTOM: "Percentuais definidos",
            BASIS: "Base histórica",
          }[s.rule.method] ?? s.rule.method);
  return (
    <section className="movement-rateio-record">
      <header>
        <strong>{s.rule.name}</strong>
        <strong>{brl(record.amount, direction)}</strong>
      </header>
      <p>
        Origem: <strong>{center(s.rule.source_center_id)}</strong>
      </p>
      <p>
        {
          data.catalogs.categories.find((n) => n.id === record.category_id)
            ?.name
        }{" "}
        ·{" "}
        {
          data.catalogs.subcategories.find(
            (n) => n.id === record.subcategory_id,
          )?.name
        }{" "}
        · {method}
      </p>
      {s.basis && (
        <p>
          Base utilizada: {brazilDate(s.basis.start)} a{" "}
          {brazilDate(s.basis.end)}.
        </p>
      )}
      {s.resolution && (
        <p className="movement-rateio-exception">
          Exceção confirmada pelo operador para este lançamento.{" "}
          {s.resolution.explanation}
        </p>
      )}
      <div className="movement-rateio-table">
        <table>
          <thead>
            <tr>
              {[
                ["center", "Centro de Destino"],
                ["percentage", "Percentual"],
                ["amount", "Valor Distribuído"],
              ].map(([field, label]) => (
                <SortHeader
                  key={field}
                  field={field}
                  label={label}
                  order={sort.order}
                  onChange={sort.change}
                />
              ))}
            </tr>
          </thead>
          <tbody>
            {shares.map((share) => (
              <tr key={share.center_id}>
                <td>{center(share.center_id)}</td>
                <td data-numeric>
                  {Number(share.percentage).toLocaleString("pt-BR", {
                    maximumFractionDigits: 4,
                  })}
                  %
                </td>
                <td data-numeric>{brl(share.amount, direction)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {s.rule.explanation && <p>{s.rule.explanation}</p>}
      <small>
        Aplicado em{" "}
        {new Date(record.created_at).toLocaleString("pt-BR", {
          timeZone: "America/Sao_Paulo",
        })}
        . Distribuição registrada na data da aplicação.
      </small>
    </section>
  );
}
export function AllocationMovementDetails({
  organizationId,
  transactionId,
  onClose,
}: {
  organizationId: string;
  transactionId: string;
  onClose: () => void;
}) {
  const [data, setData] = useState<Details | null>(null),
    [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    api<Details>(
      "/organizations/" +
        organizationId +
        "/allocation-rules/transactions/" +
        transactionId,
      { signal: controller.signal },
    )
      .then(setData)
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message);
      });
    return () => controller.abort();
  }, [organizationId, transactionId]);
  return (
    <Modal title="Visualizar Rateio" onClose={onClose}>
      {error ? (
        <p className="error" role="alert">
          {error}
        </p>
      ) : !data ? (
        <p role="status">Carregando distribuição…</p>
      ) : (
        <div className="movement-rateio-details">
          <section className="transaction-original">
            <span>
              {brazilDate(data.transaction.posted_on)} ·{" "}
              {data.transaction.account_name}
            </span>
            <strong>{data.transaction.raw_description}</strong>
            <strong>
              {brl(
                data.transaction.amount,
                data.transaction.direction === "DEBIT" ? "DEBIT" : "CREDIT",
              )}
            </strong>
          </section>
          <p>
            Valor distribuído:{" "}
            <strong>
              {brl(
                data.allocated_amount,
                data.transaction.direction === "DEBIT" ? "DEBIT" : "CREDIT",
              )}
            </strong>
            {Number(data.remaining_amount) > 0 && (
              <>
                {" "}
                · Parte sem rateio:{" "}
                <strong>
                  {brl(
                    data.remaining_amount,
                    data.transaction.direction === "DEBIT" ? "DEBIT" : "CREDIT",
                  )}
                </strong>
              </>
            )}
          </p>
          {!data.applications.length ? (
            <p>
              Este movimento não possui rateio vigente. Atualize o Histórico.
            </p>
          ) : (
            data.applications.map((record) => (
              <Distribution key={record.id} record={record} data={data} />
            ))
          )}
          <p className="muted">
            Consulta da distribuição aplicada. Os dados do extrato bancário
            permanecem preservados.
          </p>
        </div>
      )}
    </Modal>
  );
}
