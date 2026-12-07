import { selectSingleOption } from "./filter-selection.mjs";
import assert from "node:assert/strict";
import { chromium } from "playwright";

async function api(path, body, method = "POST") {
  const response = await fetch(
    "http://127.0.0.1:8000" + path,
    body
      ? {
          method,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }
      : undefined,
  );
  assert.ok(response.ok, await response.clone().text());
  return response.json();
}
const org = await api("/organizations", {
  name: "Sequência de identificação sintética",
});
const base = "/organizations/" + org.id;
await api(base + "/bank-accounts", {
  label: "Conta de sequência",
  bank_code: "033",
  branch: "0001",
  account_number: "12345",
  account_digit: "6",
  currency: "BRL",
  active: true,
});
const csv = [
  "AGENCIA;0001;CONTA;123456",
  ";;;;",
  "Data;Histórico;Documento;Valor (R$);Saldo (R$)",
  ...Array.from(
    { length: 105 },
    (_, i) =>
      `02/01/2026;SEQUENCIA ${String(i).padStart(3, "0")};${i};100;${(105 - i) * 100}`,
  ),
].join("\n");
const payload = {
  files: [
    {
      file_name: "sequencia.csv",
      content: Buffer.from(csv).toString("base64"),
    },
  ],
};
const preview = await api(base + "/statements/preview", payload);
await api(base + "/statements/commit", { ...payload, token: preview.token });
const params = "state=all&sort_by=description&sort_order=asc";
const original = (await api(base + "/transactions?" + params)).rows;
await api(
  base + "/transactions/" + original[2].id + "/identification",
  {
    movement_kind: "AUTOMATIC_PROCESS",
    expected_version: 0,
  },
  "PUT",
);
const browser = await chromium.launch({ channel: "chrome" });
try {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 1000 },
  });
  await page.goto("http://127.0.0.1:5173");
  await page.evaluate(
    (id) => localStorage.setItem("autovisao.organization", id),
    org.id,
  );
  await page.reload();
  await page.getByRole("button", { name: "Transações", exact: true }).click();
  await page
    .getByRole("navigation")
    .getByRole("button", { name: "Importar Extrato", exact: true })
    .click();
  await page.getByText("SEQUENCIA 000", { exact: true }).waitFor();
  await page
    .getByRole("button", {
      name: "Ordenar por Histórico do Banco: crescente",
      exact: true,
    })
    .click();
  async function open(description) {
    await page
      .getByRole("row")
      .filter({ hasText: description })
      .getByRole("button", { name: /Identificar movimento/ })
      .click();
    await page
      .getByRole("dialog")
      .getByText(description, { exact: true })
      .waitFor();
  }
  async function neutral() {
    await page.getByLabel("Tratamento do movimento", { exact: true }).click();
    await selectSingleOption(
      page.getByRole("option", { name: "Processos Automáticos", exact: true }),
    );
  }
  async function next(description) {
    await page
      .getByRole("button", { name: "Salvar e próximo", exact: true })
      .click();
    if (description)
      await page
        .getByRole("dialog")
        .getByText(description, { exact: true })
        .waitFor();
    else await page.getByRole("dialog").waitFor({ state: "hidden" });
  }
  await open("SEQUENCIA 001");
  await neutral();
  await next("SEQUENCIA 003");
  await neutral();
  await next("SEQUENCIA 004");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Fechar", exact: true })
    .click();
  let pending = (
    await api(
      base + "/transactions?state=pending&sort_by=description&sort_order=asc",
    )
  ).rows;
  assert.equal(pending[0].raw_description, "SEQUENCIA 000");
  assert.equal(pending.at(-1).raw_description, "SEQUENCIA 102");
  await open("SEQUENCIA 102");
  await neutral();
  await next("SEQUENCIA 103");
  await neutral();
  await next("SEQUENCIA 104");
  await neutral();
  await next(null);
  assert.equal((await api(base + "/transactions?state=pending")).total, 99);
  assert.equal(
    (await api(base + "/transactions?state=pending&query=SEQUENCIA%20000"))
      .total,
    1,
  );
  await page.locator("#transaction-state").click();
  await selectSingleOption(
    page.getByRole("option", { name: "Todos os movimentos", exact: true }),
  );
  await page
    .getByRole("button", {
      name: "Ordenar por Histórico do Banco: decrescente",
      exact: true,
    })
    .click();
  await open("SEQUENCIA 104");
  await next("SEQUENCIA 103");
  await page.screenshot({
    path: "import-layout-save-next-order.png",
    fullPage: true,
  });
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Fechar", exact: true })
    .click();
  await page
    .getByRole("searchbox", { name: "Pesquisar cadastros", exact: true })
    .fill("SEQUENCIA 00");
  await page.getByText("10 resultados", { exact: true }).waitFor();
  await open("SEQUENCIA 001");
  await next("SEQUENCIA 000");
  await neutral();
  await next(null);
  const rows = (await api(base + "/transactions?" + params)).rows;
  assert.ok(
    rows.every(
      (row) => row.amount === "100.00" && row.posted_on === "2026-01-02",
    ),
  );
  console.log(
    "Salvar e próximo: itens anteriores ignorados, ordenação inversa, filtro, identificados, limite de página e fim sem retorno OK",
  );
} finally {
  await browser.close();
}
