import { selectSingleOption } from "./filter-selection.mjs";
import { allPlanningPeriods } from "./planning-test-period.mjs";
import "./planning-period.mjs";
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
const org = await api("/organizations", {
  name: "Cabeçalho de lançamentos sintético",
});
const base = "/organizations/" + org.id;
const accounts = [];
for (const [label, number] of [
  ["Conta Alfa", "12345"],
  ["Conta Beta", "67890"],
  ["Conta Gama", "98765"],
])
  accounts.push(
    await api(base + "/bank-accounts", {
      label,
      bank_code: "033",
      branch: "0001",
      account_number: number,
      account_digit: "6",
      currency: "BRL",
      active: true,
    }),
  );
const fields = {};
for (const [dir, kind] of [
  ["CREDIT", "REVENUE"],
  ["DEBIT", "EXPENSE"],
]) {
  const c = await api(base + "/categories", {
    name: kind === "REVENUE" ? "Receita Sintética" : "Despesa Sintética",
    kind,
  });
  const s = await api(base + "/subcategories", {
    name: "Detalhe " + kind,
    category_id: c.id,
  });
  fields[dir] = { category_id: c.id, subcategory_id: s.id };
}
const today = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "America/Sao_Paulo",
}).format(new Date());
for (const [description, due_on, expected_amount, direction, index] of [
  ["Receita Novembro", "2026-11-15", "100.00", "CREDIT", 0],
  ["Despesa Novembro", "2026-11-20", "40.00", "DEBIT", 1],
  ["Receita Dezembro", "2026-12-10", "200.00", "CREDIT", 0],
  ["Receita Janeiro", "2027-01-10", "300.00", "CREDIT", 0],
  ["Vence Hoje", today, "25.00", "CREDIT", 0],
])
  await api(base + "/planned-entries", {
    ...fields[direction],
    request_key: crypto.randomUUID(),
    description,
    due_on,
    expected_amount,
    direction,
    account_id: accounts[index].id,
    estimated_value: direction === "DEBIT",
  });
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
  const nav = page.getByRole("navigation");
  await nav.getByRole("button", { name: "Transações", exact: true }).click();
  await nav.getByRole("button", { name: "Lançamentos", exact: true }).click();
  const initialMonth = new Intl.DateTimeFormat("pt-BR", {
    month: "long",
    year: "numeric",
    timeZone: "America/Sao_Paulo",
  }).format(new Date());
  assert.equal(
    (
      await page.locator(".planning-period-trigger").innerText()
    ).toLocaleLowerCase(),
    initialMonth,
  );
  await allPlanningPeriods(page);
  await page.getByRole("row").filter({ hasText: "Receita Janeiro" }).waitFor();
  await page.getByRole("button", { name: "Todo Período", exact: true }).click();
  await page
    .getByRole("dialog", { name: "Escolher período", exact: true })
    .getByLabel("Escolher mês do período", { exact: true })
    .fill("2026-11");
  await page
    .getByRole("row")
    .filter({ hasText: "Receita Janeiro" })
    .waitFor({ state: "hidden" });
  await page.getByRole("row").filter({ hasText: "Despesa Novembro" }).waitFor();
  const numericAlignment = await page
    .locator(".catalog-list > .table-scroll table")
    .evaluate((table) => {
      const columns = [...table.querySelectorAll("thead th[data-numeric]")];
      return columns.map((header) => ({
        centered: getComputedStyle(header).textAlign === "center",
        cells: [
          ...table.querySelectorAll(
            `tbody tr td:nth-child(${header.cellIndex + 1})`,
          ),
        ].every(
          (cell) =>
            cell.hasAttribute("data-numeric") &&
            getComputedStyle(cell).textAlign === "center",
        ),
      }));
    });
  assert.equal(numericAlignment.length, 3);
  assert.ok(
    numericAlignment.every((column) => column.centered && column.cells),
  );
  await page.getByLabel("Situação dos lançamentos", { exact: true }).waitFor();
  await page.getByLabel("Natureza dos lançamentos", { exact: true }).waitFor();
  assert.equal(
    await page.getByLabel("Conta Bancária", { exact: true }).count(),
    0,
  );
  const controls = await page
    .locator(".planning-header-main")
    .evaluate((header) => {
      const selectors = [
        ".planning-period-controls",
        ".catalog-search input",
        ".search-select > input",
        ".planning-more-button",
      ];
      return selectors.flatMap((selector) =>
        [...header.querySelectorAll(selector)].map((element) => {
          const box = element.getBoundingClientRect();
          return { y: box.y, height: box.height };
        }),
      );
    });
  assert.equal(controls.length, 5);
  assert.ok(
    controls.every(
      (control) =>
        Math.abs(control.y - controls[0].y) <= 1 &&
        Math.abs(control.height - controls[0].height) <= 1,
    ),
    JSON.stringify(controls),
  );
  const overviewBox = await page.locator(".planning-overview").boundingBox();
  const gridBox = await page
    .locator(".catalog-list > .table-scroll")
    .boundingBox();
  assert.ok(Math.abs(overviewBox.x - gridBox.x) <= 1);
  assert.ok(Math.abs(overviewBox.width - gridBox.width) <= 1);
  await page.screenshot({
    path: "import-layout-planning-header-desktop.png",
    fullPage: true,
  });
  await page
    .getByRole("button", {
      name: "Selecionar todos os 2 registros filtrados",
      exact: true,
    })
    .click();
  await page.getByText("2 selecionados", { exact: true }).waitFor();
  await page
    .getByRole("button", { name: "Próximo período", exact: true })
    .click();
  await page.getByRole("row").filter({ hasText: "Receita Dezembro" }).waitFor();
  assert.equal(
    await page.getByText("2 selecionados", { exact: true }).count(),
    0,
  );
  await page
    .getByRole("button", { name: "Período anterior", exact: true })
    .click();
  await page.getByRole("row").filter({ hasText: "Receita Novembro" }).waitFor();
  await page.getByRole("button", { name: "Mais Filtros", exact: true }).click();
  await page.getByLabel("Precisão do Valor", { exact: true }).click();
  await selectSingleOption(
    page.getByRole("option", { name: "Valores Estimados", exact: true }),
  );
  await page
    .getByRole("row")
    .filter({ hasText: "Receita Novembro" })
    .waitFor({ state: "hidden" });
  await page
    .getByRole("row")
    .filter({ hasText: "Despesa Novembro" })
    .locator(".planning-estimated-badge")
    .waitFor();
  await page.screenshot({
    path: "import-layout-estimated-values-filter.png",
    fullPage: true,
  });
  await page.getByLabel("Precisão do Valor", { exact: true }).click();
  await selectSingleOption(
    page.getByRole("option", { name: "Valores Corretos", exact: true }),
  );
  await page
    .getByRole("row")
    .filter({ hasText: "Despesa Novembro" })
    .waitFor({ state: "hidden" });
  await page.getByRole("row").filter({ hasText: "Receita Novembro" }).waitFor();
  await page.getByLabel("Precisão do Valor", { exact: true }).click();
  await selectSingleOption(
    page.getByRole("option", { name: "Todos", exact: true }),
  );
  await page.getByLabel("Natureza dos lançamentos", { exact: true }).click();
  await selectSingleOption(
    page.getByRole("option", { name: "Receitas", exact: true }),
  );
  await page
    .getByRole("row")
    .filter({ hasText: "Despesa Novembro" })
    .waitFor({ state: "hidden" });
  await page.getByLabel("Conta Bancária", { exact: true }).click();
  await selectSingleOption(
    page.getByRole("option", { name: "Conta Beta", exact: true }),
  );
  await page
    .getByText("Nenhum lançamento encontrado", { exact: true })
    .waitFor();
  await page
    .getByRole("button", { name: "Limpar Filtros", exact: true })
    .click();
  await allPlanningPeriods(page);
  await page.getByRole("row").filter({ hasText: "Receita Janeiro" }).waitFor();
  await page.getByLabel("Conta Bancária", { exact: true }).click();
  let filterPopup = page.locator(".multi-filter-popup");
  await filterPopup
    .getByRole("button", { name: "Limpar seleção", exact: true })
    .click();
  assert.equal(
    await filterPopup
      .getByRole("button", { name: "Aplicar", exact: true })
      .isDisabled(),
    true,
  );
  await filterPopup
    .getByRole("option", { name: "Conta Alfa", exact: true })
    .click();
  await filterPopup
    .getByRole("option", { name: "Conta Beta", exact: true })
    .click();
  await page.screenshot({
    path: "import-layout-multiple-filters-desktop.png",
    fullPage: true,
  });
  const appliedSelection = page.waitForResponse(
    (r) =>
      r.url().includes("planned-entries?") &&
      r
        .url()
        .includes(encodeURIComponent(accounts[0].id + "," + accounts[1].id)),
  );
  await filterPopup
    .getByRole("button", { name: "Aplicar", exact: true })
    .click();
  assert.equal((await appliedSelection).status(), 200);
  assert.equal(
    await page.getByLabel("Conta Bancária", { exact: true }).inputValue(),
    "2 selecionados",
  );
  await page.getByLabel("Conta Bancária", { exact: true }).click();
  await filterPopup
    .getByRole("button", { name: "Selecionar todos", exact: true })
    .click();
  await filterPopup
    .getByRole("button", { name: "Cancelar", exact: true })
    .click();
  assert.equal(
    await page.getByLabel("Conta Bancária", { exact: true }).inputValue(),
    "2 selecionados",
  );
  await page.getByLabel("Conta Bancária", { exact: true }).click();
  await filterPopup
    .getByRole("button", { name: "Selecionar todos", exact: true })
    .click();
  await filterPopup
    .getByRole("button", { name: "Aplicar", exact: true })
    .click();
  await page.getByRole("button", { name: "Vencem Hoje", exact: false }).click();
  await page.getByRole("row").filter({ hasText: "Vence Hoje" }).waitFor();
  await page
    .getByRole("row")
    .filter({ hasText: "Receita Janeiro" })
    .waitFor({ state: "hidden" });
  await page
    .getByRole("button", { name: "Limpar Filtros", exact: true })
    .click();
  await allPlanningPeriods(page);
  await page
    .getByRole("button", { name: "Menos Filtros", exact: true })
    .click();
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  await page.screenshot({
    path: "import-layout-planning-header-mobile.png",
    fullPage: true,
  });
  await page.getByLabel("Situação dos lançamentos", { exact: true }).click();
  const mobilePopup = page.locator(".multi-filter-popup");
  const mobileBounds = await mobilePopup.boundingBox();
  assert.ok(mobileBounds.x >= 0 && mobileBounds.x + mobileBounds.width <= 390);
  await page.screenshot({
    path: "import-layout-multiple-filters-mobile.png",
    fullPage: true,
  });
  await mobilePopup
    .getByRole("button", { name: "Cancelar", exact: true })
    .click();
  await page.setViewportSize({ width: 1440, height: 1000 });
  await api(base + "/planned-entries", {
    ...fields.CREDIT,
    request_key: crypto.randomUUID(),
    description: "Perda recorrente sintética",
    direction: "CREDIT",
    expected_amount: "70.00",
    due_on: "2027-01-15",
    frequency: "MONTHLY",
    occurrences: 3,
  });
  await page.evaluate(() =>
    window.dispatchEvent(new Event("finare:planning-changed")),
  );
  const lossRows = page
    .getByRole("row")
    .filter({ hasText: "Perda recorrente sintética" });
  await lossRows
    .first()
    .getByRole("button", { name: "Declarar perda", exact: true })
    .click();
  const lossDialog = page.getByRole("dialog", {
    name: "Declarar Perda",
    exact: true,
  });
  assert.equal(
    await lossDialog
      .getByRole("button", { name: "Conferir Perda", exact: true })
      .isDisabled(),
    true,
  );
  await lossDialog
    .getByRole("button", { name: "Este e os próximos", exact: true })
    .click();
  await lossDialog
    .getByLabel("Justificativa da perda", { exact: true })
    .fill("Inadimplência sintética após tentativas de cobrança.");
  await lossDialog
    .getByRole("button", { name: "Conferir Perda", exact: true })
    .click();
  await lossDialog
    .getByRole("status")
    .filter({ hasText: "3 título(s)" })
    .waitFor();
  assert.equal((await api(base + "/planned-entries?state=loss")).total, 0);
  await page.screenshot({
    path: "import-layout-loss-preview.png",
    fullPage: true,
  });
  await lossDialog
    .getByRole("button", { name: "Confirmar Perda", exact: true })
    .click();
  await lossDialog.waitFor({ state: "hidden" });
  await lossRows.first().getByText("Perda", { exact: true }).waitFor();
  assert.equal(await lossRows.locator(".planning-state-loss").count(), 3);
  await page.getByRole("button", { name: "Mais Filtros", exact: true }).click();
  await page.getByLabel("Situação dos lançamentos", { exact: true }).click();
  await selectSingleOption(
    page.getByRole("option", { name: "Perda", exact: true }),
  );
  await page.getByText("3 registros", { exact: true }).waitFor();
  await page.screenshot({
    path: "import-layout-loss-grid.png",
    fullPage: true,
  });
  await lossRows
    .first()
    .getByRole("button", { name: "Ver perda", exact: true })
    .click();
  const reasonDialog = page.getByRole("dialog", {
    name: "Perda do Título",
    exact: true,
  });
  await reasonDialog.getByText(/Inadimplência sintética/).waitFor();
  await reasonDialog
    .getByRole("button", { name: "Fechar", exact: true })
    .click();
  await lossRows
    .first()
    .getByRole("button", { name: "Reabrir título", exact: true })
    .click();
  const reopenDialog = page.getByRole("dialog", {
    name: "Reabrir Título",
    exact: true,
  });
  await reopenDialog
    .getByLabel("Justificativa da reabertura", { exact: true })
    .fill("Cliente retomou a negociação sintética.");
  await reopenDialog
    .getByRole("button", { name: "Reabrir título", exact: true })
    .click();
  await reopenDialog.waitFor({ state: "hidden" });
  await page.getByText("2 registros", { exact: true }).waitFor();
  assert.equal((await api(base + "/transactions?state=all")).total, 0);
  console.log(
    "Cabeçalho de Lançamentos: períodos, atalhos, dimensões, indicadores e seleção filtrada OK",
  );
} finally {
  await browser.close();
}
