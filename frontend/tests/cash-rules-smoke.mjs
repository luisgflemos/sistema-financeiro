import assert from "node:assert/strict";
import { chromium } from "playwright";
async function api(path, body, method = "POST") {
  const r = await fetch(
    "http://127.0.0.1:8000" + path,
    body
      ? {
          method,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }
      : undefined,
  );
  assert.ok(r.ok, await r.clone().text());
  return r.json();
}
const org = await api("/organizations", { name: "Fluxo sintético" });
const base = "/organizations/" + org.id;
const account = await api(base + "/bank-accounts", {
  label: "Conta sintética",
  bank_code: "033",
  branch: "0001",
  account_number: "12345",
  account_digit: "6",
  currency: "BRL",
  active: true,
});
const category = await api(base + "/categories", {
  name: "Despesas Estruturais Sintéticas",
  kind: "EXPENSE",
});
const sub = await api(base + "/subcategories", {
  name: "Água Sintética",
  category_id: category.id,
});
const center = await api(base + "/cost-centers", { name: "Unidade Sintética" });
let csv =
  "AGENCIA;0001;CONTA;123456\n;;;;\nData;Histórico;Documento;Valor (R$);Saldo (R$)\n";
for (let m = 6; m >= 1; m--)
  csv += `15/${String(m).padStart(2, "0")}/2026;AGUA SINTETICA;${m};-500;${10000 - m * 500}\n`;
const files = [
  {
    file_name: "fluxo-sintetico.csv",
    content: Buffer.from(csv).toString("base64"),
  },
];
const preview = await api(base + "/statements/preview", { files });
await api(base + "/statements/commit", { files, token: preview.token });
for (const t of (await api(base + "/transactions")).rows)
  await api(
    base + "/transactions/" + t.id + "/identification",
    {
      category_id: category.id,
      subcategory_id: sub.id,
      cost_center_id: center.id,
      movement_kind: "NORMAL",
    },
    "PUT",
  );
const browser = await chromium.launch({ channel: "chrome" });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
try {
  await page.goto("http://127.0.0.1:5173");
  await page.evaluate(
    (id) => localStorage.setItem("autovisao.organization", id),
    org.id,
  );
  await page.reload();
  const nav = page.getByRole("navigation");
  await nav.getByRole("button", { name: "Gerencial", exact: true }).click();
  await nav
    .getByRole("button", { name: "Fluxo de Caixa", exact: true })
    .click();
  await page
    .getByRole("heading", { name: "Agenda de Caixa", exact: true })
    .waitFor();
  let report = await api(base + "/cash-flow");
  const target = "Despesas Estruturais Sintéticas";
  await page
    .getByRole("button", { name: "Revisar projeção de " + target, exact: true })
    .click();
  let dialog = page.getByRole("dialog");
  await dialog
    .getByLabel("Motivo", { exact: true })
    .fill("Despesa desconsiderada neste cenário sintético");
  await dialog
    .getByRole("button", { name: "Ver Impacto", exact: true })
    .click();
  await dialog
    .getByRole("heading", { name: "Impacto Antes de Confirmar", exact: true })
    .waitFor();
  assert.equal(
    (await api(base + "/cash-flow")).totals.forecast_debit,
    "1500.00",
  );
  await page.screenshot({
    path: "import-layout-cash-rule-preview.png",
    fullPage: true,
  });
  await dialog
    .getByRole("button", { name: "Confirmar Alteração", exact: true })
    .click();
  await dialog.waitFor({ state: "hidden" });
  await page
    .getByText(
      "Premissa confirmada. Somente as estimativas foram recalculadas.",
      { exact: true },
    )
    .waitFor();
  report = await api(base + "/cash-flow");
  assert.equal(report.totals.forecast_debit, "0.00");
  assert.ok(report.items.some((i) => i.excluded_by_user));
  await page.screenshot({
    path: "import-layout-cash-rule-excluded.png",
    fullPage: true,
  });
  const secondCenter = await api(base + "/cost-centers", {
    name: "Outra unidade sintética",
  });
  await api(base + "/planned-entries", {
    description: "Compromisso cadastrado preservado",
    due_on: "2026-07-10",
    direction: "DEBIT",
    expected_amount: "100.00",
    category_id: category.id,
    subcategory_id: sub.id,
    cost_center_id: secondCenter.id,
    request_key: crypto.randomUUID(),
  });
  await page.getByRole("button", { name: "Atualizar", exact: true }).click();
  const mixedRow = page
    .locator(".cash-pivot tbody tr")
    .filter({
      has: page.getByRole("button", {
        name: "Ver composição de " + target,
        exact: true,
      }),
    });
  await mixedRow.getByText("-R$ 100,00", { exact: true }).waitFor();
  assert.ok((await mixedRow.locator(".cash-original-excluded").count()) > 0);
  assert.ok(
    await mixedRow
      .locator(".cash-original-excluded")
      .first()
      .evaluate((el) =>
        getComputedStyle(el).textDecorationLine.includes("line-through"),
      ),
  );
  assert.equal((await api(base + "/cash-flow")).totals.forecast_debit, "0.00");
  await page.screenshot({
    path: "import-layout-cash-rule-mixed-excluded.png",
    fullPage: true,
  });
  await page
    .getByRole("button", {
      name: "Restaurar previsão de " + target,
      exact: true,
    })
    .click();
  dialog = page.getByRole("dialog");
  await dialog
    .getByRole("button", { name: "Ver Impacto", exact: true })
    .click();
  await dialog
    .getByRole("heading", { name: "Impacto Antes de Confirmar", exact: true })
    .waitFor();
  await dialog
    .getByRole("button", { name: "Confirmar Alteração", exact: true })
    .click();
  await dialog.waitFor({ state: "hidden" });
  await page
    .getByRole("heading", { name: "Agenda de Caixa", exact: true })
    .waitFor();
  report = await api(base + "/cash-flow");
  assert.equal(report.totals.forecast_debit, "1500.00");
  // Chat returns a proposal; the operator must open the preview and confirm.
  await page.route("**/assistant/chat", async (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        answer: "Preparei uma redução para sua revisão.",
        cash_proposal: {
          keys: [report.patterns[0].key],
          from_on: "2026-06-16",
          until_on: report.end,
          operation: "PERCENT",
          value: "-10",
          reason: "Redução de 10% solicitada no chat",
        },
      }),
    }),
  );
  await page
    .getByRole("button", { name: "Conversar com Fin", exact: true })
    .click();
  await page
    .getByLabel("Sua mensagem", { exact: true })
    .fill("Reduza as despesas em 10%");
  await page.getByRole("button", { name: "Enviar", exact: true }).click();
  await page
    .getByRole("button", { name: "Revisar Impacto da Proposta", exact: true })
    .click();
  dialog = page.getByRole("dialog");
  await dialog
    .getByRole("button", { name: "Ver Impacto", exact: true })
    .click();
  await dialog
    .getByRole("heading", { name: "Impacto Antes de Confirmar", exact: true })
    .waitFor();
  assert.equal(
    (await api(base + "/cash-flow")).totals.forecast_debit,
    "1500.00",
  );
  await dialog
    .getByRole("button", { name: "Confirmar Alteração", exact: true })
    .click();
  await dialog.waitFor({ state: "hidden" });
  await page
    .getByRole("heading", { name: "Agenda de Caixa", exact: true })
    .waitFor();
  report = await api(base + "/cash-flow");
  assert.equal(report.totals.forecast_debit, "1350.00");
  await page.screenshot({
    path: "import-layout-cash-rule-revised.png",
    fullPage: true,
  });
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  console.log(
    "Premissas: prévia sem gravação, exclusão cinza, restauração, proposta de chat confirmada e redução roxa aprovadas.",
  );
} finally {
  await browser.close();
}
