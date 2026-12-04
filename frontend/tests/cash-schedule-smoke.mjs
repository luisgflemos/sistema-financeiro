import { selectSingleOption } from "./filter-selection.mjs";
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
const sub2 = await api(base + "/subcategories", {
  name: "Limpeza Sintética",
  category_id: category.id,
});
let csv =
  "AGENCIA;0001;CONTA;123456\n;;;;\nData;Histórico;Documento;Valor (R$);Saldo (R$)\n";
for (let m = 6; m >= 1; m--) {
  csv += `16/${String(m).padStart(2, "0")}/2026;LIMPEZA SINTETICA;${m}L;-300;${10000 - m * 800}\n`;
  csv += `15/${String(m).padStart(2, "0")}/2026;AGUA SINTETICA;${m}A;-500;${10000 - (m - 1) * 800 - 500}\n`;
}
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
      subcategory_id: t.raw_description.includes("LIMPEZA") ? sub2.id : sub.id,
      cost_center_id: center.id,
      movement_kind: "NORMAL",
    },
    "PUT",
  );
const lastFile = [
  {
    file_name: "saldo-sintetico-julho.csv",
    content: Buffer.from(
      "AGENCIA;0001;CONTA;123456\n;;;;\nData;Histórico;Documento;Valor (R$);Saldo (R$)\n20/07/2026;PROCESSO AUTOMATICO SINTETICO;ajuste;1;5201\n",
    ).toString("base64"),
  },
];
const lastPreview = await api(base + "/statements/preview", {
  files: lastFile,
});
await api(base + "/statements/commit", {
  files: lastFile,
  token: lastPreview.token,
});
const pending = (await api(base + "/transactions")).rows[0];
await api(
  base + "/transactions/" + pending.id + "/identification",
  { movement_kind: "AUTOMATIC_PROCESS" },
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
  await page.locator("details.cash-suggestions > summary").waitFor();
  await page.getByLabel("Fluxo até", { exact: true }).fill("2026-08-31");
  await page.locator("details.cash-suggestions > summary").click();
  await page.getByRole("button", { name: "Sintético", exact: true }).click();
  await page
    .getByRole("combobox", { name: "Situação das sugestões", exact: true })
    .fill("Fora do fluxo");
  await selectSingleOption(
    page.getByRole("option", { name: "Fora do fluxo · Sem data", exact: true }),
  );
  assert.equal(
    await page.locator(".cash-suggestion-table tbody tr").count(),
    2,
  );
  await page.getByRole("button", { name: /Definir data em lote/ }).click();
  const dialog = page.getByRole("dialog", {
    name: "Definir Data em Lote",
    exact: true,
  });
  await dialog
    .getByLabel("Data única das sugestões", { exact: true })
    .fill("2026-08-15");
  await dialog
    .getByRole("button", { name: "Ver Impacto", exact: true })
    .click();
  await dialog
    .getByRole("heading", { name: "Impacto Antes de Confirmar", exact: true })
    .waitFor();
  const before = await api(base + "/cash-flow?end=2026-08-31");
  assert.equal(before.totals.forecast_debit, "800.00");
  assert.equal((await api(base + "/planned-entries")).total, 0);
  await page.screenshot({
    path: "import-layout-cash-schedule-preview.png",
    fullPage: true,
  });
  await dialog
    .getByRole("button", { name: "Confirmar Alteração", exact: true })
    .click();
  await dialog.waitFor({ state: "hidden" });
  await page
    .getByText("Data aplicada às sugestões. Nenhum lançamento foi criado.", {
      exact: true,
    })
    .waitFor();
  await page
    .getByText("Nenhuma sugestão aguarda uma nova data nesta seleção.", {
      exact: true,
    })
    .waitFor();
  const after = await api(base + "/cash-flow?end=2026-08-31");
  assert.equal(after.totals.forecast_debit, "1600.00");
  assert.equal(
    after.patterns.filter((p) => Number(p.date_pending) > 0).length,
    0,
  );
  assert.equal(
    after.patterns.filter(
      (p) => p.period === "2026-07-01" && p.scheduled_on === "2026-08-15",
    ).length,
    2,
  );
  assert.equal((await api(base + "/planned-entries")).total, 0);
  await page
    .getByRole("combobox", { name: "Situação das sugestões", exact: true })
    .fill("Incluídas");
  await selectSingleOption(
    page.getByRole("option", { name: "Incluídas no fluxo", exact: true }),
  );
  const july = page
    .locator(".cash-suggestion-table tbody tr")
    .filter({ hasText: "jul." })
    .filter({ hasText: "Água Sintética" });
  await july
    .getByText("Há valores programados para 15/08/2026", { exact: true })
    .waitFor();
  await page.screenshot({
    path: "import-layout-cash-schedule-confirmed.png",
    fullPage: true,
  });
  await july
    .getByRole("button", { name: "Restaurar estimativa", exact: true })
    .click();
  const reset = page.getByRole("dialog");
  await reset.getByRole("button", { name: "Ver Impacto", exact: true }).click();
  await reset
    .getByRole("button", { name: "Confirmar Alteração", exact: true })
    .click();
  await reset.waitFor({ state: "hidden" });
  const restored = await api(base + "/cash-flow?end=2026-08-31");
  assert.equal(restored.totals.forecast_debit, "1100.00");
  assert.equal(
    restored.patterns.filter((p) => Number(p.date_pending) > 0).length,
    1,
  );
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  await page.screenshot({
    path: "import-layout-cash-schedule-mobile.png",
    fullPage: true,
  });
  console.log(
    "Filtro fora do fluxo, data única, prévia, ausência de títulos novos e restauração aprovados.",
  );
} catch (error) {
  await page.screenshot({
    path: "import-layout-cash-schedule-error.png",
    fullPage: true,
  });
  throw error;
} finally {
  await browser.close();
}
