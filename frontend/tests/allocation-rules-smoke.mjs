import { selectSingleOption } from "./filter-selection.mjs";
import assert from "node:assert/strict";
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
const org = await api("/organizations", { name: "Rateio sintético aberto" });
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
  name: "Operacional Sintética",
  kind: "EXPENSE",
});
const sub = await api(base + "/subcategories", {
  name: "Despesa Compartilhada",
  category_id: category.id,
});
const centers = [];
for (const name of ["Compartilhado Matriz", "Loja Alfa", "Loja Beta"])
  centers.push(await api(base + "/cost-centers", { name }));
const files = [
  {
    file_name: "despesa-sintetica.csv",
    content: Buffer.from(
      "AGENCIA;0001;CONTA;123456\n;;;;\nData;Histórico;Documento;Valor (R$);Saldo (R$)\n02/01/2026;DESPESA SINTETICA;01;-100,01;200,00\n",
    ).toString("base64"),
  },
];
const inspected = await api(base + "/statements/preview", { files });
await api(base + "/statements/commit", { files, token: inspected.token });
const tx = (await api(base + "/transactions")).rows[0];
await api(
  base + "/transactions/" + tx.id + "/identification",
  {
    category_id: category.id,
    subcategory_id: sub.id,
    cost_center_id: centers[0].id,
  },
  "PUT",
);
const browser = await chromium.launch({ channel: "chrome" });
try {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 1000 },
  });
  page.on("pageerror", (error) =>
    console.error("RATEIO UI ERROR", error.message),
  );
  await page.goto("http://127.0.0.1:5173");
  await page.evaluate(
    (id) => localStorage.setItem("autovisao.organization", id),
    org.id,
  );
  await page.reload();
  const nav = page.getByRole("navigation");
  await nav.getByRole("button", { name: "Gerencial", exact: true }).click();
  await nav
    .getByRole("button", { name: "Critérios de Rateio", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Novo Critério", exact: true })
    .click();
  const modal = page.getByRole("dialog", {
    name: "Novo Critério de Rateio",
    exact: true,
  });
  async function choose(label, option) {
    await modal.getByLabel(label, { exact: true }).click();
    await selectSingleOption(
      modal.getByRole("option", { name: option, exact: true }),
    );
  }
  await choose("Centro de Custos de Origem", "Compartilhado Matriz");
  const sourceBox = await modal
    .getByLabel("Centro de Custos de Origem", { exact: true })
    .boundingBox();
  const nameBox = await modal
    .getByLabel("Nome do critério", { exact: true })
    .boundingBox();
  assert.ok(
    Math.abs(sourceBox.y - nameBox.y) < 1 &&
      Math.abs(sourceBox.height - nameBox.height) < 1,
    "Origem e nome do critério devem estar alinhados",
  );

  await modal
    .getByLabel("Nome do critério", { exact: true })
    .fill("Distribuição das Lojas");
  await modal
    .getByRole("region", { name: "Classificações da origem", exact: true })
    .getByRole("checkbox", { name: "Operacional Sintética", exact: true })
    .check();
  await modal.getByRole("checkbox", { name: "Loja Alfa", exact: true }).check();
  await modal.getByRole("checkbox", { name: "Loja Beta", exact: true }).check();
  await choose("Critério de Distribuição", "Percentuais Definidos");
  await modal
    .getByLabel("Percentual para Loja Alfa", { exact: true })
    .fill("60");
  await modal
    .getByLabel("Percentual para Loja Beta", { exact: true })
    .fill("40");
  await modal
    .getByLabel("Explicação do Critério (obrigatória)", { exact: true })
    .fill("Distribuição sintética definida pelo operador.");
  assert.equal(
    await modal
      .getByRole("checkbox", { name: "Loja Alfa", exact: true })
      .isChecked(),
    true,
  );
  await page.screenshot({
    path: "import-layout-allocation-rule-desktop.png",
    fullPage: true,
  });
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  await page.screenshot({
    path: "import-layout-allocation-rule-mobile.png",
    fullPage: true,
  });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await modal
    .getByRole("button", { name: "Salvar Critério", exact: true })
    .click();
  await modal.waitFor({ state: "hidden" });
  await page
    .getByRole("button", { name: "Novo Critério", exact: true })
    .click();
  await choose("Centro de Custos de Origem", "Compartilhado Matriz");
  assert.equal(
    await modal
      .getByRole("checkbox", { name: /Operacional Sintética/ })
      .isDisabled(),
    true,
  );
  await modal.getByText("Já definida em:", { exact: false }).waitFor();
  await page.screenshot({
    path: "import-layout-allocation-occupied.png",
    fullPage: true,
  });
  await modal.getByRole("button", { name: "Fechar", exact: true }).click();
  await page
    .getByRole("button", { name: "Aplicar ao Histórico", exact: true })
    .click();
  const preview = page.getByRole("dialog", {
    name: "Aplicar Rateio ao Histórico",
    exact: true,
  });
  await preview
    .getByRole("button", { name: "Simular Distribuição", exact: true })
    .click();
  await preview
    .locator(".allocation-form > .allocation-share-grid")
    .getByText("-R$ 60,01", { exact: true })
    .waitFor();
  await page.screenshot({
    path: "import-layout-allocation-preview.png",
    fullPage: true,
  });
  await preview
    .getByRole("button", { name: "Confirmar Aplicação", exact: true })
    .click();
  await preview.waitFor({ state: "hidden" });
  const report = await api(base + "/financial-monitor");
  assert.equal(report.totals.debit, "-100.01");
  assert.equal(report.rows.length, 2);
  // The same subclassification can have direct and allocated amounts.
  await api(base + "/subcategories", {
    name: "Subclasse sem movimento",
    category_id: category.id,
  });
  const directFiles = [
    {
      file_name: "direta.csv",
      content: Buffer.from(
        "AGENCIA;0001;CONTA;123456\n;;;;\nData;Histórico;Documento;Valor (R$);Saldo (R$)\n03/01/2026;DESPESA DIRETA;D1;-12,34;\n",
      ).toString("base64"),
    },
  ];
  const directPreview = await api(base + "/statements/preview", {
    files: directFiles,
  });
  await api(base + "/statements/commit", {
    files: directFiles,
    token: directPreview.token,
  });
  const directTx = (await api(base + "/transactions")).rows.find(
    (r) => r.raw_description === "DESPESA DIRETA",
  );
  await api(
    base + "/transactions/" + directTx.id + "/identification",
    {
      category_id: category.id,
      subcategory_id: sub.id,
      cost_center_id: centers[1].id,
    },
    "PUT",
  );
  await nav.getByRole("button", { name: "DRE", exact: true }).click();
  const fields = page.getByRole("complementary", {
    name: "Lista de campos da DRE",
  });
  await fields
    .getByRole("button", {
      name: "Adicionar Operacional Sintética",
      exact: true,
    })
    .click();
  await fields.getByRole("tab", { name: "Centros", exact: true }).click();
  for (const name of ["Loja Alfa", "Loja Beta"])
    await fields
      .getByRole("button", { name: "Adicionar " + name, exact: true })
      .click();
  await page
    .getByRole("button", {
      name: "Expandir Operacional Sintética",
      exact: true,
    })
    .click();
  const rateio = page
    .locator(".dre-row-rateio:not(.dre-allocation-group)")
    .first();
  await rateio.waitFor();
  await page
    .getByText("Despesas oriundas de rateio", { exact: true })
    .waitFor();
  await rateio.getByText("Despesa Compartilhada", { exact: true }).waitFor();
  assert.equal(
    await rateio
      .locator("th")
      .first()
      .evaluate((el) => getComputedStyle(el).backgroundColor),
    "rgb(243, 237, 251)",
  );
  await page.screenshot({
    path: "import-layout-allocation-dre.png",
    fullPage: true,
  });
  await nav.getByRole("button", { name: "Transações", exact: true }).click();
  await nav.getByRole("button", { name: "Histórico", exact: true }).click();
  const historyRow = page
    .getByRole("row")
    .filter({ hasText: "DESPESA SINTETICA" });
  const rateioBadge = historyRow.getByText("Rateio", { exact: true });
  await rateioBadge.waitFor();
  assert.equal(
    await rateioBadge.evaluate((el) => getComputedStyle(el).backgroundColor),
    "rgb(238, 229, 250)",
  );
  const badges = await historyRow
    .locator(".transaction-status-badges .transaction-state")
    .evaluateAll((es) => es.map((el) => el.getBoundingClientRect().top));
  assert.equal(badges.length, 2);
  assert.ok(
    Math.abs(badges[0] - badges[1]) < 1,
    "Selos de identificação e rateio na mesma linha",
  );
  await historyRow
    .getByRole("button", { name: /Identificar movimento de/ })
    .click();
  const review = page.getByRole("dialog", {
    name: "Revisar Identificação",
    exact: true,
  });
  await review
    .getByRole("button", { name: "Visualizar Rateio", exact: true })
    .click();
  const details = page.getByRole("dialog", {
    name: "Visualizar Rateio",
    exact: true,
  });
  try {
    await details.getByRole("table").waitFor({ timeout: 10000 });
  } catch (error) {
    console.error(
      "RATEIO DIALOG",
      await details.innerText().catch(() => page.locator("body").innerText()),
    );
    await page.screenshot({
      path: "import-layout-history-rateio-error.png",
      fullPage: true,
    });
    throw error;
  }
  assert.match(await details.innerText(), /60,01/);
  assert.match(await details.innerText(), /40,00/);
  await details.getByText("Compartilhado Matriz", { exact: true }).waitFor();
  await page.screenshot({
    path: "import-layout-history-rateio-details.png",
    fullPage: true,
  });
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  await page.screenshot({
    path: "import-layout-history-rateio-mobile.png",
    fullPage: true,
  });
  await details.getByRole("button", { name: "Fechar", exact: true }).click();
  await review.waitFor();
  console.log(
    "Critérios abertos, percentuais, aplicação auditada e linha Rateio roxa na DRE: OK",
  );
} finally {
  await browser.close();
}
