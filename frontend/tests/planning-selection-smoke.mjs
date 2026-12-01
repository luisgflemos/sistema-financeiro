import { allPlanningPeriods } from "./planning-test-period.mjs";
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
  name: "Seleção de títulos sintéticos",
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

await api(base + "/planned-entries", {
  request_key: randomUUID(),
  description: "Receita selecionável",
  due_on: "2026-01-15",
  direction: "CREDIT",
  expected_amount: "100.00",
  category_id: category.id,
  subcategory_id: sub.id,
  cost_center_id: center.id,
  party_id: party.id,
  frequency: "MONTHLY",
  occurrences: 3,
});
const expense = await api(base + "/categories", {
  name: "Despesa sintética",
  kind: "EXPENSE",
});
const expenseSub = await api(base + "/subcategories", {
  name: "Custo sintético",
  category_id: expense.id,
});
await api(base + "/planned-entries", {
  request_key: randomUUID(),
  description: "Despesa selecionável",
  due_on: "2026-01-15",
  direction: "DEBIT",
  expected_amount: "20.00",
  category_id: expense.id,
  subcategory_id: expenseSub.id,
  cost_center_id: center.id,
});
const browser = await chromium.launch({ channel: "chrome" });
const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
try {
  await page.goto("http://127.0.0.1:5173");
  await page.evaluate(
    (id) => localStorage.setItem("autovisao.organization", id),
    org.id,
  );
  await page.reload();
  const nav = page.getByRole("navigation");
  await nav.getByRole("button", { name: "Transações", exact: true }).click();
  await nav.getByRole("button", { name: "Lançamentos", exact: true }).click();
  await allPlanningPeriods(page);
  await page
    .getByRole("checkbox", { name: /Selecionar Receita selecionável/ })
    .first()
    .check();
  await page.getByText("1 selecionados", { exact: true }).waitFor();
  const bar = page.getByRole("region", { name: "Seleção de lançamentos" });
  // Named divs are located explicitly because they are not landmark regions.
  const selection = page.locator(".planning-selection");
  assert.match(await selection.innerText(), /R\$\s*100,00/);
  await page
    .getByRole("button", {
      name: "Selecionar todos os 4 registros filtrados",
      exact: true,
    })
    .click();
  await page.getByText("4 selecionados", { exact: true }).waitFor();
  assert.match(await selection.innerText(), /R\$\s*280,00/);
  assert.match(await selection.innerText(), /-R\$\s*20,00/);
  await page.screenshot({
    path: "import-layout-planning-selection.png",
    fullPage: true,
  });
  await page
    .getByRole("button", { name: "Revisar datas em lote", exact: true })
    .click();
  await page
    .getByLabel("Nova Data Prevista", { exact: true })
    .fill("2027-06-10");
  await page
    .getByRole("button", { name: "Conferir alteração", exact: true })
    .click();
  await page
    .getByText("4 lançamentos receberão a Data Revisada 10/06/2027.", {
      exact: true,
    })
    .waitFor();
  const before = await api(base + "/planned-entries");
  assert.ok(before.rows.every((r) => r.due_on !== "2027-06-10"));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({
    path: "import-layout-planning-selection-mobile.png",
    fullPage: true,
  });
  await page
    .getByRole("button", { name: "Confirmar nova data", exact: true })
    .click();
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  assert.ok(
    (await api(base + "/planned-entries")).rows.every(
      (r) =>
        r.revised_on === "2027-06-10" &&
        r.due_on !== "2027-06-10" &&
        r.follow_up_count === 1,
    ),
  );
  await page.setViewportSize({ width: 1440, height: 960 });
  const recordRow = page
    .getByRole("row")
    .filter({ hasText: "Receita selecionável" })
    .first();
  await recordRow.getByRole("button", { name: "Editar", exact: true }).click();
  const editing = page.getByRole("dialog", {
    name: "Editar Lançamento",
    exact: true,
  });
  assert.equal(
    await editing
      .getByLabel("Vencimento Original", { exact: true })
      .getAttribute("readonly"),
    "",
  );
  await editing
    .getByRole("button", { name: "Diário de Cobrança · 1", exact: true })
    .click();
  const diary = page.getByRole("dialog", {
    name: "Diário de Cobrança",
    exact: true,
  });
  await diary
    .getByRole("heading", { name: "Acompanhamentos · 1", exact: true })
    .waitFor();
  await diary
    .getByLabel("Nova Data Prevista", { exact: true })
    .fill("2027-06-05");
  await diary
    .getByLabel("Resumo da conversa", { exact: true })
    .fill("Contato sintético: antecipou o recebimento.");
  await diary
    .getByRole("button", { name: "Registrar acompanhamento", exact: true })
    .click();
  await diary
    .getByRole("heading", { name: "Acompanhamentos · 2", exact: true })
    .waitFor();
  await page.screenshot({
    path: "import-layout-collection-diary.png",
    fullPage: true,
  });
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(
    await diary.evaluate((el) => el.scrollWidth > el.clientWidth + 2),
    false,
  );
  await page.screenshot({
    path: "import-layout-collection-diary-mobile.png",
    fullPage: true,
  });
  await diary.getByRole("button", { name: "Fechar", exact: true }).click();
  await editing
    .getByRole("button", { name: "Diário de Cobrança · 2", exact: true })
    .waitFor();
  await editing
    .getByRole("button", { name: "Salvar Lançamento", exact: true })
    .click();
  await editing.waitFor({ state: "hidden" });
  const revised = (await api(base + "/planned-entries")).rows.find(
    (r) => r.revised_on === "2027-06-05",
  );
  assert.ok(
    revised &&
      revised.follow_up_count === 2 &&
      revised.due_on !== revised.revised_on,
  );
  console.log(
    "Planning selection, immutable due dates and collection diary browser checks passed",
  );
} finally {
  await browser.close();
}
