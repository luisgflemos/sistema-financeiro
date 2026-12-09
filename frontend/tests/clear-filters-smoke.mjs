import assert from "node:assert/strict";
import { chromium } from "playwright";
import { selectSingleOption } from "./filter-selection.mjs";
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
const org = await api("/organizations", {
    name: "Atalhos sintéticos de filtros",
  }),
  base = "/organizations/" + org.id;
await api(base + "/bank-accounts", {
  label: "Conta Sintética",
  bank_code: "033",
  branch: "0001",
  account_number: "12345",
  account_digit: "6",
  currency: "BRL",
  active: true,
});
const cat = await api(base + "/categories", {
  name: "Receita de Teste",
  kind: "REVENUE",
});
const sub = await api(base + "/subcategories", {
  name: "Subclasse de Teste",
  category_id: cat.id,
});
const center = await api(base + "/cost-centers", { name: "Centro de Teste" });
const files = [
  {
    file_name: "atalhos.csv",
    content: Buffer.from(
      "AGENCIA;0001;CONTA;123456\n;;;;\nData;Histórico;Documento;Valor (R$);Saldo (R$)\n05/11/2026;PIX TESTE RECENTE;A;100;300\n05/11/2025;PIX TESTE ANTERIOR;B;200;200\n",
    ).toString("base64"),
  },
];
const preview = await api(base + "/statements/preview", { files });
await api(base + "/statements/commit", { files, token: preview.token });
for (const tx of (await api(base + "/transactions?state=all")).rows) {
  const r = await fetch(
    "http://127.0.0.1:8000" +
      base +
      "/transactions/" +
      tx.id +
      "/identification",
    {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        category_id: cat.id,
        subcategory_id: sub.id,
        cost_center_id: center.id,
        movement_kind: "NORMAL",
        expected_version: tx.version,
      }),
    },
  );
  assert.ok(r.ok, await r.text());
}
const config = {
  rows: [
    {
      id: "r",
      kind: "member",
      label: "Receita de Teste",
      dimension: "category",
      value: cat.id,
    },
  ],
  columns: [
    {
      id: "c",
      kind: "member",
      label: "Centro de Teste",
      dimension: "center",
      value: center.id,
    },
  ],
  filters: [{ dimension: "month", values: ["2026-11"] }],
  start: "2026-11-01",
  end: "2026-11-30",
};
await api(base + "/dre/models", {
  name: "Modelo de Teste",
  config,
  expected_version: 0,
  request_key: crypto.randomUUID(),
});
const browser = await chromium.launch({ channel: "chrome" });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
const active = () => page.locator(".workspace-pane:not([hidden])");
async function menu(group, name) {
  const toggle = page
    .getByRole("navigation")
    .getByRole("button", { name: group, exact: true });
  if ((await toggle.getAttribute("aria-expanded")) !== "true")
    await toggle.click();
  await page
    .getByRole("navigation")
    .getByRole("button", { name, exact: true })
    .click();
}
try {
  await page.goto("http://127.0.0.1:5173");
  await page.evaluate(
    (id) => localStorage.setItem("autovisao.organization", id),
    org.id,
  );
  await page.reload();
  await active().getByRole("searchbox").fill("sem-correspondencia");
  await active().getByText("Nenhum resultado", { exact: true }).waitFor();
  await active()
    .getByRole("button", { name: "Limpar Filtros", exact: true })
    .click();
  assert.equal(await active().getByRole("searchbox").inputValue(), "");
  await active()
    .getByRole("row")
    .filter({ hasText: "Conta Sintética" })
    .waitFor();
  await menu("Transações", "Histórico");
  await active().getByText("2 resultados", { exact: true }).waitFor();
  const first = active().locator(".history-table tbody tr").first();
  await first.locator(".row-action-button").first().hover();
  await first.getByRole("tooltip", { name: "Revisar", exact: true }).waitFor();
  const layers = await first.locator("td:last-child").evaluate((td) => ({
    cell: Number(getComputedStyle(td).zIndex),
    header: Number(
      getComputedStyle(td.closest("table").querySelector("thead th:last-child"))
        .zIndex,
    ),
  }));
  assert.ok(layers.cell > layers.header);
  await page.screenshot({
    path: "import-layout-history-tooltip-front.png",
    fullPage: true,
  });
  await active().getByRole("searchbox").fill("sem-correspondencia");
  await active()
    .getByText("Nenhum movimento nesta seleção", { exact: true })
    .waitFor();
  await active()
    .getByRole("button", { name: "Limpar Filtros", exact: true })
    .click();
  await active().getByText("2 resultados", { exact: true }).waitFor();
  assert.equal(await active().getByRole("searchbox").inputValue(), "");
  await menu("Transações", "Extrato Bancário");
  await active().getByRole("searchbox").fill("sem-correspondencia");
  await active()
    .getByRole("button", { name: "Limpar Filtros", exact: true })
    .click();
  assert.equal(await active().getByRole("searchbox").inputValue(), "");
  await active().locator(".bank-ledger-table tbody tr").first().waitFor();
  await active()
    .getByRole("button", { name: "Limpar Filtros", exact: true })
    .click();
  await active().locator(".bank-ledger-table tbody tr").first().waitFor();
  await menu("Gerencial", "Acompanhamento Financeiro");
  await active()
    .getByRole("button", { name: "Comparar períodos", exact: true })
    .waitFor();
  await active()
    .getByLabel("Classificação", { exact: true })
    .fill("Receita de Teste");
  await selectSingleOption(
    page.getByRole("option", { name: "Receita de Teste", exact: true }),
  );
  await active()
    .getByRole("button", { name: "Limpar Filtros", exact: true })
    .click();
  assert.equal(
    await active().getByLabel("Classificação", { exact: true }).inputValue(),
    "Todos",
  );
  await menu("Gerencial", "Fluxo de Caixa");
  await active().locator("details.cash-suggestions > summary").waitFor();
  await active()
    .getByLabel("Pesquisar agenda", { exact: true })
    .fill("sem-correspondencia");
  await active()
    .locator(".cash-agenda .filter-reset-row")
    .getByRole("button", { name: "Limpar Filtros", exact: true })
    .click();
  assert.equal(
    await active().getByLabel("Pesquisar agenda", { exact: true }).inputValue(),
    "",
  );
  await menu("Gerencial", "Critérios de Rateio");
  await active()
    .getByLabel("Pesquisar critérios", { exact: true })
    .fill("inexistente");
  await active()
    .getByRole("button", { name: "Limpar Filtros", exact: true })
    .click();
  assert.equal(
    await active()
      .getByLabel("Pesquisar critérios", { exact: true })
      .inputValue(),
    "",
  );
  await menu("Gerencial", "DRE");
  await active().getByLabel("Modelo", { exact: true }).fill("Modelo de Teste");
  await selectSingleOption(
    page.getByRole("option", { name: "Modelo de Teste", exact: true }),
  );
  await active().locator(".dre-filter-chip").waitFor();
  await active()
    .getByRole("button", { name: "Limpar Filtros", exact: true })
    .click();
  assert.equal(await active().locator(".dre-filter-chip").count(), 0);
  await active()
    .locator(".dre-matrix")
    .getByText("Receita de Teste", { exact: true })
    .waitFor();
  await active()
    .locator(".dre-matrix")
    .getByText("Centro de Teste", { exact: true })
    .waitFor();
  assert.deepEqual(errors, []);
  await page.screenshot({
    path: "import-layout-clear-filters-dre.png",
    fullPage: true,
  });
  console.log(
    "Limpar Filtros: cadastros, Histórico, Extrato, Acompanhamento, Agenda, Rateio e DRE preservando a estrutura; tooltip acima do cabeçalho aprovados.",
  );
} catch (e) {
  await page.screenshot({
    path: "import-layout-clear-filters-error.png",
    fullPage: true,
  });
  throw e;
} finally {
  await browser.close();
}
