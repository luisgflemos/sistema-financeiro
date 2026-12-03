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
  await page
    .getByRole("option", { name: "Valores Estimados", exact: true })
    .click();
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
  await page
    .getByRole("option", { name: "Valores Corretos", exact: true })
    .click();
  await page
    .getByRole("row")
    .filter({ hasText: "Despesa Novembro" })
    .waitFor({ state: "hidden" });
  await page.getByRole("row").filter({ hasText: "Receita Novembro" }).waitFor();
  await page.getByLabel("Precisão do Valor", { exact: true }).click();
  await page.getByRole("option", { name: "Todos", exact: true }).click();
  await page.getByLabel("Natureza dos lançamentos", { exact: true }).click();
  await page.getByRole("option", { name: "Receitas", exact: true }).click();
  await page
    .getByRole("row")
    .filter({ hasText: "Despesa Novembro" })
    .waitFor({ state: "hidden" });
  await page.getByLabel("Conta Bancária", { exact: true }).click();
  await page.getByRole("option", { name: "Conta Beta", exact: true }).click();
  await page
    .getByText("Nenhum lançamento encontrado", { exact: true })
    .waitFor();
  await page
    .getByRole("button", { name: "Limpar Filtros", exact: true })
    .click();
  await allPlanningPeriods(page);
  await page.getByRole("row").filter({ hasText: "Receita Janeiro" }).waitFor();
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
  console.log(
    "Cabeçalho de Lançamentos: períodos, atalhos, dimensões, indicadores e seleção filtrada OK",
  );
} finally {
  await browser.close();
}
