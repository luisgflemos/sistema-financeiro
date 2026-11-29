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
    .getByRole("button", { name: "Alterar vencimento em lote", exact: true })
    .click();
  await page
    .getByLabel("Nova data de vencimento", { exact: true })
    .fill("2027-06-10");
  await page
    .getByRole("button", { name: "Conferir alteração", exact: true })
    .click();
  await page
    .getByText("4 lançamentos receberão o vencimento 10/06/2027.", {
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
      (r) => r.due_on === "2027-06-10",
    ),
  );
  console.log("Planning selection and bulk due date browser checks passed");
} finally {
  await browser.close();
}
