import { selectPeriod } from "./period-selector.mjs";
import assert from "node:assert/strict";
import { chromium } from "playwright";
const endpoint = "http://127.0.0.1:8000";
async function api(path, body, method = "POST") {
  const result = await fetch(
    endpoint + path,
    body
      ? {
          method,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }
      : undefined,
  );
  assert.ok(result.ok, await result.clone().text());
  return result.json();
}
const org = await api("/organizations", {
  name: "Filtros de histórico sintéticos",
});
const base = `/organizations/${org.id}`;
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
  name: "Receitas de Serviços",
  kind: "REVENUE",
});
const expense = await api(base + "/categories", {
  name: "Despesas Operacionais",
  kind: "EXPENSE",
});
const subA = await api(base + "/subcategories", {
  name: "Serviço A",
  category_id: category.id,
});
const subB = await api(base + "/subcategories", {
  name: "Serviço B",
  category_id: category.id,
});
const subC = await api(base + "/subcategories", {
  name: "Material",
  category_id: expense.id,
});
const centerA = await api(base + "/cost-centers", { name: "Centro Alfa" });
const centerB = await api(base + "/cost-centers", { name: "Centro Beta" });
const partyA = await api(base + "/parties", {
  display_name: "Contraparte Alfa",
  type: "BOTH",
});
const partyB = await api(base + "/parties", {
  display_name: "Contraparte Beta",
  type: "BOTH",
});
const csv =
  "AGENCIA;0001;CONTA;123456\n;;;;\nData;Histórico;Documento;Valor (R$);Saldo (R$)\n02/01/2026;DESPESA SINTETICA C;03;-30;320\n02/01/2026;RECEITA SINTETICA B;02;200;350\n02/01/2026;RECEITA SINTETICA A;01;100;150\n02/01/2025;RECEITA HISTORICA A;04;50;50\n";
const files = [
  { file_name: "filtros.csv", content: Buffer.from(csv).toString("base64") },
];
const preview = await api(base + "/statements/preview", { files });
await api(base + "/statements/commit", { files, token: preview.token });
const imported = (await api(base + "/transactions?state=all")).rows;
for (const row of imported) {
  const isA = row.raw_description.endsWith(" A");
  const isC = row.direction === "DEBIT";
  await api(
    base + `/transactions/${row.id}/identification`,
    {
      movement_kind: "NORMAL",
      category_id: isC ? expense.id : category.id,
      subcategory_id: isC ? subC.id : isA ? subA.id : subB.id,
      party_id: isA ? partyA.id : partyB.id,
      cost_center_id: isA ? centerA.id : centerB.id,
    },
    "PUT",
  );
}

await api(base + "/allocation-rules", {
  name: "Critério sintético de período",
  source_center_id: centerB.id,
  category_id: expense.id,
  method: "EQUAL",
  targets: [{ center_id: centerA.id }],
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
  async function menu(group, item) {
    if (!(await nav.getByRole("button", { name: item, exact: true }).count()))
      await nav.getByRole("button", { name: group, exact: true }).click();
    await nav.getByRole("button", { name: item, exact: true }).click();
  }
  async function month() {
    await page
      .getByRole("group", { name: "Período", exact: true })
      .locator(".planning-period-trigger")
      .click();
    await page
      .getByRole("dialog", { name: "Escolher período", exact: true })
      .getByLabel("Escolher mês do período", { exact: true })
      .fill("2026-01");
  }
  async function all() {
    await page
      .getByRole("group", { name: "Período", exact: true })
      .locator(".planning-period-trigger")
      .click();
    await page
      .getByRole("dialog", { name: "Escolher período", exact: true })
      .getByRole("button", { name: "Todo Período", exact: true })
      .click();
  }
  async function year() {
    const picker = page.getByRole("group", { name: "Período", exact: true });
    await picker.locator(".planning-period-trigger").click();
    const dialog = page.getByRole("dialog", {
      name: "Escolher período",
      exact: true,
    });
    await dialog.getByRole("button", { name: "Este ano", exact: true }).click();
    assert.match(await picker.innerText(), /02\/01\/2026/);
    assert.doesNotMatch(await picker.innerText(), /31\/12\/2026/);
    assert.equal(await page.getByRole("alert").count(), 0);
  }
  await menu("Transações", "Histórico");
  await page
    .getByRole("button", { name: "Todo Período", exact: true })
    .waitFor();
  await year();
  await all();
  await selectPeriod(page, "2026-01-02", "2026-01-02");
  await page.getByText("3 resultados", { exact: true }).waitFor();
  await all();
  await page.getByText("4 resultados", { exact: true }).waitFor();
  await page
    .getByRole("row")
    .filter({ hasText: "RECEITA HISTORICA A" })
    .getByRole("cell", { name: /02\/01\/2025/ })
    .waitFor();
  await page.screenshot({
    path: "import-layout-global-period-history.png",
    fullPage: true,
  });
  await menu("Transações", "Extrato Bancário");
  await page
    .getByRole("button", { name: "Todo Período", exact: true })
    .waitFor();
  await year();
  await all();
  await month();
  await all();
  await page.screenshot({
    path: "import-layout-global-period-bank.png",
    fullPage: true,
  });
  await page
    .getByRole("cell", { name: "RECEITA HISTORICA A", exact: false })
    .waitFor();
  await menu("Gerencial", "DRE");
  await page
    .getByRole("button", { name: "Todo Período", exact: true })
    .waitFor();
  await year();
  await all();
  await month();
  await page.getByRole("button", { name: "Limpar", exact: true }).click();
  await page
    .getByRole("button", { name: "Todo Período", exact: true })
    .waitFor();
  await page.getByRole("button", { name: "Períodos", exact: true }).click();
  await page.getByRole("button", { name: /jan\/2025/i }).waitFor();
  await page.screenshot({
    path: "import-layout-global-period-dre.png",
    fullPage: true,
  });
  await menu("Gerencial", "Acompanhamento Financeiro");
  await page
    .getByRole("button", { name: "Todo Período", exact: true })
    .waitFor();
  await year();
  await all();
  await page
    .locator(".monitor-pivot thead")
    .getByText("jan/25*", { exact: false })
    .waitFor();
  await month();
  await all();
  await page.screenshot({
    path: "import-layout-global-period-monitor.png",
    fullPage: true,
  });
  await menu("Gerencial", "Critérios de Rateio");
  await page
    .getByRole("button", { name: "Aplicar ao Histórico", exact: true })
    .click();
  const modal = page.getByRole("dialog", {
    name: "Aplicar Rateio ao Histórico",
    exact: true,
  });
  await modal
    .getByRole("button", { name: "Todo Período", exact: true })
    .waitFor();
  await year();
  await all();
  await month();
  await modal
    .getByRole("button", { name: "Simular Distribuição", exact: true })
    .click();
  await modal
    .getByRole("button", { name: "Confirmar Aplicação", exact: true })
    .waitFor();
  assert.equal(
    await modal
      .getByRole("button", { name: "Confirmar Aplicação", exact: true })
      .isDisabled(),
    false,
  );
  await page.screenshot({
    path: "import-layout-global-period-allocation.png",
    fullPage: true,
  });
  await modal.getByRole("button", { name: "Fechar", exact: true }).click();
  await menu("Transações", "Lançamentos");
  const currentMonth = new Intl.DateTimeFormat("pt-BR", {
    month: "long",
    year: "numeric",
    timeZone: "America/Sao_Paulo",
  }).format(new Date());
  assert.equal(
    (await page.locator(".planning-period-trigger").innerText()).toLowerCase(),
    currentMonth,
  );
  await menu("Transações", "Histórico");
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  await page.screenshot({
    path: "import-layout-global-period-mobile.png",
    fullPage: true,
  });
  console.log(
    "Seletor unificado: Histórico, Extrato, Acompanhamento, DRE e Rateio; Lançamentos mantém mês atual OK",
  );
} finally {
  await browser.close();
}
