import { selectSingleOption } from "./filter-selection.mjs";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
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
  name: "Distribuição de recebimentos sintética",
});
const base = "/organizations/" + org.id;
await api(base + "/bank-accounts", {
  label: "Conta sintética",
  bank_code: "033",
  branch: "0001",
  account_number: "12345",
  account_digit: "6",
  currency: "BRL",
  active: true,
});
const category = await api(base + "/categories", {
  name: "Receita sintética",
  kind: "REVENUE",
});
const sub = await api(base + "/subcategories", {
  name: "Serviço sintético",
  category_id: category.id,
});
const center = await api(base + "/cost-centers", { name: "Loja sintética" });
const party = await api(base + "/parties", {
  display_name: "Cliente Alfa",
  type: "CUSTOMER",
});
const other = await api(base + "/parties", {
  display_name: "Cliente Beta",
  type: "CUSTOMER",
});
async function plan(description, amount, client = party.id) {
  await api(base + "/planned-entries", {
    request_key: randomUUID(),
    description,
    due_on: "2026-01-01",
    direction: "CREDIT",
    expected_amount: amount,
    category_id: category.id,
    subcategory_id: sub.id,
    cost_center_id: center.id,
    party_id: client,
  });
}

await plan("Fatura Alfa", "80.00");
const csv =
  "AGENCIA;0001;CONTA;123456\n;;;;\nData;Histórico;Documento;Valor (R$);Saldo (R$)\n02/01/2026;RECEBIMENTO LOTE TESTE;01;100;150\n";
const files = [
  { file_name: "lote.csv", content: Buffer.from(csv).toString("base64") },
];
const imported = await api(base + "/statements/preview", { files });
await api(base + "/statements/commit", { files, token: imported.token });
const browser = await chromium.launch({ channel: "chrome" });
const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
try {
  await page.goto("http://127.0.0.1:5173");
  await page.evaluate(
    (id) => localStorage.setItem("autovisao.organization", id),
    org.id,
  );
  await page.reload();
  await page
    .getByRole("navigation")
    .getByRole("button", { name: "Transações", exact: true })
    .click();
  await page
    .getByRole("navigation")
    .getByRole("button", { name: "Importar Extrato", exact: true })
    .click();
  await page
    .getByRole("row")
    .filter({ hasText: "RECEBIMENTO LOTE TESTE" })
    .getByRole("button", { name: /Identificar movimento/ })
    .click();
  await page
    .getByRole("button", {
      name: "Identificar com Lançamento Prévio",
      exact: true,
    })
    .click();
  await page
    .getByRole("button", { name: "Vários títulos / clientes", exact: true })
    .click();
  async function select(label, name) {
    await page.getByRole("combobox", { name: label, exact: true }).fill(name);
    await selectSingleOption(page.getByRole("option", { name, exact: true }));
  }
  const title = await api(base + "/planned-entries");
  await page
    .getByRole("combobox", { name: "Título da parcela 1", exact: true })
    .fill("Fatura Alfa");
  await selectSingleOption(
    page.getByRole("option", { name: /Fatura Alfa.*80,00/ }),
  );
  const line1 = page.locator(".receipt-line").nth(0);
  await line1.getByRole("textbox").last().fill("70");
  // Filling the money control triggers its shared Brazilian currency mask.
  await select(
    "Diferença da parcela 1",
    "Desconto comercial de R$ 10,00 e quitar",
  );
  await page
    .getByRole("button", { name: "Adicionar parcela", exact: true })
    .click();
  await select("Cliente / Fornecedor da parcela 2", "Cliente Beta");
  await select("Centro de Custos da parcela 2", "Loja sintética");
  await select("Classificação da parcela 2", "Receita sintética");
  await select("Subclassificação da parcela 2", "Serviço sintético");
  const line2 = page.locator(".receipt-line").nth(1);
  await line2.getByRole("textbox").last().fill("20");
  assert.equal(
    await page
      .getByRole("button", { name: "Conferir distribuição", exact: true })
      .isDisabled(),
    true,
  );
  await line2.getByRole("textbox").last().fill("30");
  await page
    .getByRole("button", { name: "Conferir distribuição", exact: true })
    .click();
  await page
    .getByText("Conferência da distribuição", { exact: true })
    .waitFor();
  const tx = (await api(base + "/transactions?state=all")).rows[0];
  assert.equal(tx.version, 0);
  assert.equal(
    await api(base + "/transactions/" + tx.id + "/distribution"),
    null,
  );
  assert.equal(
    await page
      .getByRole("button", {
        name: "Confirmar distribuição e baixas",
        exact: true,
      })
      .isDisabled(),
    true,
  );
  await page
    .getByLabel("Confirmo os descontos e acréscimos comerciais")
    .check();
  await page.screenshot({
    path: "import-layout-receipt-distribution.png",
    fullPage: true,
  });
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth + 1,
    ),
  );
  await page.screenshot({
    path: "import-layout-receipt-distribution-mobile.png",
    fullPage: true,
  });
  await page
    .getByRole("button", {
      name: "Confirmar distribuição e baixas",
      exact: true,
    })
    .click();
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  const result = await api(base + "/transactions/" + tx.id + "/distribution");
  assert.equal(result.rows.length, 2);
  assert.equal(result.rows[0].discount, "10.00");
  assert.equal(result.rows[1].party_id, other.id);
  assert.equal(
    (await api(base + "/planned-entries/" + title.rows[0].id + "/settlements"))
      .length,
    1,
  );
  const report = await api(base + "/financial-monitor");
  assert.equal(report.totals.credit, "100.00");
  console.log("Receipt distribution browser checks passed");
} finally {
  await browser.close();
}
