import { checkHeaderTooltip } from "./header-tooltip.mjs";
import { selectSingleOption } from "./filter-selection.mjs";
import { selectPeriod } from "./period-selector.mjs";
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
    .getByRole("button", { name: "Acompanhamento Financeiro", exact: true })
    .click();
  await page
    .getByRole("heading", { name: "Realizado por Mês", exact: true })
    .waitFor();
  assert.equal(
    await page.getByRole("combobox", { name: "Cenário", exact: true }).count(),
    0,
  );
  await page
    .getByRole("button", { name: "Todo Período", exact: true })
    .waitFor();
  const table = page.locator(".monitor-pivot");
  assert.equal(
    await table.locator("thead th").first().innerText(),
    "Grupo de Contas",
  );
  const partialHeader = table
    .locator("thead button")
    .filter({ hasText: "jan/26*" });
  assert.match(await partialHeader.getAttribute("title"), /15\/01\/2026/);
  assert.match(
    await page.locator(".monitor-partial-note").innerText(),
    /jan\/26/,
  );
  assert.equal(
    await table
      .locator("tbody td")
      .first()
      .evaluate((e) => getComputedStyle(e).textAlign),
    "center",
  );
  assert.equal(
    await table
      .locator(".monitor-cell")
      .first()
      .evaluate((e) => getComputedStyle(e).textAlign),
    "center",
  );
  await table
    .getByRole("button", {
      name: "Expandir Despesas Estruturais Sintéticas",
      exact: true,
    })
    .click();
  await table
    .getByRole("button", { name: "Expandir Água Sintética", exact: true })
    .click();
  const centerRow = table
    .getByRole("row")
    .filter({ hasText: "Unidade Sintética" });
  await page
    .getByRole("button", {
      name: "Expandir Acompanhamento para Tela Inteira",
      exact: true,
    })
    .click();
  const fullReport = page.getByRole("region", {
    name: "Acompanhamento Financeiro em Tela Inteira",
    exact: true,
  });
  await checkHeaderTooltip(
    page,
    fullReport,
    "Sair da Tela Inteira do Acompanhamento",
  );
  await page.screenshot({ path: "import-layout-header-financial-monitor.png" });
  const bounds = await fullReport.boundingBox();
  assert.equal(bounds.x, 0);
  assert.equal(bounds.y, 0);
  assert.equal(Math.round(bounds.width), 1440);
  assert.equal(Math.round(bounds.height), 1000);
  await centerRow
    .getByRole("button", {
      name: /Ver lançamentos de Unidade Sintética em fev/,
    })
    .click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("cell", { name: /AGUA SINTETICA/ }).waitFor();
  assert.match(await dialog.innerText(), /-R\$\s+500,00/);
  await page.screenshot({
    path: "import-layout-financial-monitor-details.png",
    fullPage: true,
  });
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  await fullReport.waitFor();
  await page.screenshot({
    path: "import-layout-monitor-fullscreen.png",
    fullPage: true,
  });
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(Math.round((await fullReport.boundingBox()).width), 390);
  await page.screenshot({
    path: "import-layout-monitor-fullscreen-mobile.png",
    fullPage: true,
  });
  await page.keyboard.press("Escape");
  assert.equal(await page.locator(".monitor-panel.is-full-view").count(), 0);
  await page.setViewportSize({ width: 1440, height: 1000 });
  assert.match(await table.locator("tfoot").innerText(), /-R\$\s+3.000,00/);
  await page.screenshot({
    path: "import-layout-financial-monitor-desktop.png",
    fullPage: true,
  });
  assert.equal(
    await table
      .locator("thead th")
      .first()
      .evaluate((e) => getComputedStyle(e).position),
    "sticky",
  );
  await page
    .getByRole("combobox", { name: "Classificação", exact: true })
    .fill("Despesas Estruturais");
  await selectSingleOption(
    page.getByRole("option", {
      name: "Despesas Estruturais Sintéticas",
      exact: true,
    }),
  );
  await page
    .getByRole("heading", { name: "Realizado por Mês", exact: true })
    .waitFor();
  await page
    .getByRole("combobox", { name: "Subclassificação", exact: true })
    .fill("Água");
  await selectSingleOption(
    page.getByRole("option", { name: "Água Sintética", exact: true }),
  );
  await selectPeriod(page, "2026-02-01", "2026-02-28");
  await page.getByText("1 movimentos na seleção", { exact: true }).waitFor();
  assert.match(await table.locator("tfoot").innerText(), /-R\$\s+500,00/);
  await page
    .getByRole("button", { name: "Expandir tudo", exact: true })
    .click();
  await page
    .getByLabel("Pesquisar grupo de contas", { exact: true })
    .fill("agua");
  await page
    .getByRole("button", { name: "Ver total de Água Sintética", exact: true })
    .click();
  await page
    .getByRole("dialog")
    .getByRole("cell", { name: /AGUA SINTETICA/ })
    .waitFor();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Fechar", exact: true })
    .click();
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  await page.screenshot({
    path: "import-layout-financial-monitor-mobile.png",
    fullPage: true,
  });
  await page
    .getByRole("combobox", { name: "Tipo de movimento realizado", exact: true })
    .fill("Receitas");
  await selectSingleOption(
    page.getByRole("option", { name: "Receitas", exact: true }),
  );
  await page
    .getByText("Nenhum movimento identificado nesta seleção.", { exact: true })
    .waitFor();
  console.log(
    "Acompanhamento: hierarquia, período histórico, filtros dependentes, sinais, composição e layout aprovados.",
  );
} catch (error) {
  await page.screenshot({
    path: "import-layout-financial-monitor-error.png",
    fullPage: true,
  });
  throw error;
} finally {
  await browser.close();
}
