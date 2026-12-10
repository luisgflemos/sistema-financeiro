import { allPlanningPeriods } from "./planning-test-period.mjs";
import assert from "node:assert/strict";
import { chromium } from "playwright";
async function api(path, body) {
  const r = await fetch(
    "http://127.0.0.1:8000" + path,
    body
      ? {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }
      : undefined,
  );
  assert.ok(r.ok, await r.clone().text());
  return r.json();
}
const org = await api("/organizations", { name: "Sinais sintéticos" });
const base = "/organizations/" + org.id;
for (const [direction, kind, name, amount] of [
  ["CREDIT", "REVENUE", "Receita sintética", "1000.01"],
  ["DEBIT", "EXPENSE", "Despesa sintética", "500.02"],
]) {
  const category = await api(base + "/categories", { name, kind });
  const sub = await api(base + "/subcategories", {
    name,
    category_id: category.id,
  });
  await api(base + "/planned-entries", {
    description: name,
    due_on: "2027-01-15",
    direction,
    expected_amount: amount,
    category_id: category.id,
    subcategory_id: sub.id,
    request_key: crypto.randomUUID(),
  });
}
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
  await nav.getByRole("button", { name: "Transações", exact: true }).click();
  await nav.getByRole("button", { name: "Lançamentos", exact: true }).click();
  await allPlanningPeriods(page);
  const debit = page.getByRole("row").filter({ hasText: "Despesa sintética" });
  const credit = page.getByRole("row").filter({ hasText: "Receita sintética" });
  await debit.waitFor();
  const amountColumn = await page
    .getByRole("columnheader", { name: /Previsto/ })
    .evaluate((el) => el.cellIndex);
  assert.match(
    await debit.locator("td").nth(amountColumn).innerText(),
    /-R\$\s+500,02/,
  );
  assert.match(
    await credit.locator("td").nth(amountColumn).innerText(),
    /^R\$\s+1.000,01/,
  );
  assert.match(await page.locator(".planning-summary").innerText(), /499,99/);
  await page.screenshot({
    path: "import-layout-global-signs.png",
    fullPage: true,
  });
  await page.getByRole("button", { name: "Nova Despesa", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Valor previsto (R$)", { exact: true }).fill("500");
  await dialog.locator(".money-field-sign").waitFor();
  assert.equal(
    await dialog
      .getByLabel("Valor previsto (R$)", { exact: true })
      .inputValue(),
    "500,00",
  );
  await page.screenshot({
    path: "import-layout-global-signs-input.png",
    fullPage: true,
  });
  console.log(
    "Receita positiva, despesa negativa, saldo líquido e máscara preservada aprovados.",
  );
} finally {
  await browser.close();
}
