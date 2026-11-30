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
const org = await api("/organizations", {
  name: "DRE de demonstração sintética",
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
const categories = {};
for (const [key, name, kind] of [
  ["sale", "Receita Sintética", "REVENUE"],
  ["tax", "Impostos Sintéticos", "EXPENSE"],
  ["pay", "Pessoal Sintético", "EXPENSE"],
]) {
  const category = await api(base + "/categories", { name, kind });
  const sub = await api(base + "/subcategories", {
    name: name + " detalhado",
    category_id: category.id,
  });
  categories[key] = { category_id: category.id, subcategory_id: sub.id };
}
const a = await api(base + "/cost-centers", { name: "Loja Alfa" });
const b = await api(base + "/cost-centers", { name: "Loja Beta" });
const csv =
  "AGENCIA;0001;CONTA;123456\n;;;;\nData;Histórico;Documento;Valor (R$);Saldo (R$)\n15/01/2026;PESSOAL;P;-20,00;120,00\n15/01/2026;IMPOSTO;T;-10,00;140,00\n15/01/2026;VENDA B;B;49,99;150,00\n15/01/2026;VENDA A;A;100,01;100,01\n";
const files = [
  {
    file_name: "dre-sintetica.csv",
    content: Buffer.from(csv).toString("base64"),
  },
];
const preview = await api(base + "/statements/preview", { files });
await api(base + "/statements/commit", { files, token: preview.token });
for (const row of (await api(base + "/transactions")).rows) {
  const fields = row.raw_description.startsWith("VENDA")
    ? categories.sale
    : row.raw_description === "IMPOSTO"
      ? categories.tax
      : categories.pay;
  await api(
    base + "/transactions/" + row.id + "/identification",
    {
      ...fields,
      cost_center_id: row.raw_description === "VENDA B" ? b.id : a.id,
      movement_kind: "NORMAL",
      expected_version: row.version,
    },
    "PUT",
  );
}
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
  await nav.getByRole("button", { name: "Gerencial", exact: true }).click();
  await nav.getByRole("button", { name: "DRE", exact: true }).click();
  const fields = page.getByRole("complementary", {
    name: "Lista de campos da DRE",
  });
  await fields.getByLabel("Adicionar Classificação", { exact: true }).waitFor();
  await fields.getByLabel("Adicionar Ano/Mês", { exact: true }).waitFor();
  assert.equal(
    await fields.getByLabel("Adicionar Ano", { exact: true }).count(),
    0,
  );
  assert.equal(
    await fields.getByLabel("Adicionar Mês", { exact: true }).count(),
    0,
  );
  await fields
    .locator(".dre-field-list > details")
    .nth(0)
    .locator("summary")
    .first()
    .click();
  await fields
    .getByLabel("Adicionar Receita Sintética", { exact: true })
    .selectOption("rows");
  await fields
    .getByLabel("Adicionar Impostos Sintéticos", { exact: true })
    .selectOption("rows");
  const area = page.locator(".dre-areas > .dre-drop");
  async function total(axis, name, components) {
    await area
      .nth(axis)
      .getByRole("button", { name: "+ Totalização", exact: true })
      .click();
    const modal = page.getByRole("dialog", {
      name: "Definir totalização",
      exact: true,
    });
    await modal.getByLabel("Nome", { exact: true }).fill(name);
    for (const component of components)
      await modal
        .getByRole("checkbox", { name: component, exact: true })
        .check();
    await modal.getByRole("button", { name: "Aplicar", exact: true }).click();
    await page
      .locator(".dre-matrix")
      .getByText(name, { exact: true })
      .waitFor();
  }
  await total(0, "Receita Líquida", [
    "Receita Sintética",
    "Impostos Sintéticos",
  ]);
  await fields
    .getByLabel("Adicionar Pessoal Sintético", { exact: true })
    .selectOption("rows");
  await total(0, "Margem de Contribuição", [
    "Receita Líquida",
    "Pessoal Sintético",
  ]);
  await fields
    .locator(".dre-field-list > details")
    .nth(1)
    .locator("summary")
    .first()
    .click();
  const draggable = fields
    .locator(".dre-field")
    .filter({ hasText: "Loja Alfa" });
  const transfer = await page.evaluateHandle(() => new DataTransfer());
  await draggable.dispatchEvent("dragstart", { dataTransfer: transfer });
  await area.nth(1).dispatchEvent("drop", { dataTransfer: transfer });
  await fields
    .getByLabel("Adicionar Loja Beta", { exact: true })
    .selectOption("columns");
  await total(1, "Lojas Operação", ["Loja Alfa", "Loja Beta"]);
  await area
    .nth(1)
    .getByRole("button", { name: "+ Coluna percentual", exact: true })
    .click();
  const pct = page.getByRole("dialog", {
    name: "Definir percentual",
    exact: true,
  });
  await pct.getByLabel("Nome", { exact: true }).fill("% Receita Líquida");
  await pct
    .getByRole("combobox", { name: "Coluna de valores", exact: true })
    .click();
  await pct
    .getByRole("option", { name: "Lojas Operação", exact: true })
    .click();
  await pct
    .getByRole("combobox", {
      name: "Totalizador que representa 100%",
      exact: true,
    })
    .click();
  await pct
    .getByRole("option", { name: "Receita Líquida", exact: true })
    .click();
  await pct.getByRole("button", { name: "Aplicar", exact: true }).click();
  const table = page.locator(".dre-matrix");
  await table.getByText("100,00%", { exact: true }).waitFor();
  const margin = table.getByRole("row").filter({
    has: page
      .getByRole("rowheader")
      .filter({ hasText: "Margem de Contribuição" }),
  });
  assert.match(await margin.innerText(), /120,00/);
  assert.match(await margin.innerText(), /85,71%/);
  await page
    .getByRole("button", { name: "Expandir Receita Sintética", exact: true })
    .click();
  await table
    .getByText("Receita Sintética detalhado", { exact: true })
    .waitFor();
  await page
    .getByRole("button", { name: "Fechar lista de campos", exact: true })
    .click();
  await page
    .getByLabel("Nome do modelo", { exact: true })
    .fill("DRE de Lojas Sintéticas");
  await page
    .getByRole("button", { name: "Salvar modelo", exact: true })
    .click();
  await page.getByText("Modelo salvo.", { exact: true }).waitFor();
  const saved = (await api(base + "/dre/models"))[0];
  assert.equal(saved.config.rows.filter((r) => r.kind === "total").length, 2);
  await page.screenshot({ path: "import-layout-dre.png", fullPage: true });
  await nav
    .getByRole("button", { name: "Fluxo de Caixa", exact: true })
    .click();
  await nav.getByRole("button", { name: "DRE", exact: true }).click();
  await page.getByRole("combobox", { name: "Modelo", exact: true }).click();
  await page.getByRole("option", { name: saved.name, exact: true }).click();
  await page
    .getByRole("button", { name: "Fechar lista de campos", exact: true })
    .click();
  await table.getByText("100,00%", { exact: true }).waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({
    path: "import-layout-dre-mobile.png",
    fullPage: true,
  });
  assert.equal(
    await page
      .locator(".dre-page")
      .evaluate((el) => el.scrollWidth > el.clientWidth + 2),
    false,
  );
  console.log(
    "DRE drag/drop, custom totals, percentages and persisted models passed",
  );
} catch (error) {
  await page.screenshot({
    path: "import-layout-dre-failure.png",
    fullPage: true,
  });
  throw error;
} finally {
  await browser.close();
}
