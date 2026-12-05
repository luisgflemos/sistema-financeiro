import { checkHeaderTooltip } from "./header-tooltip.mjs";
import { selectSingleOption } from "./filter-selection.mjs";
import "./dre-selection.mjs";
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
await api(base + "/subcategories", {
  name: "Receita Alternativa Sintética",
  category_id: categories.sale.category_id,
});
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
  await fields
    .getByRole("button", { name: "Adicionar Receita Sintética", exact: true })
    .waitFor();
  assert.equal(await fields.locator("select").count(), 0);
  assert.equal(await fields.locator("details").count(), 0);
  assert.equal(
    await fields
      .getByText("Receita Sintética detalhado", { exact: true })
      .count(),
    0,
  );
  assert.equal(await page.locator(".dre-builder, .dre-areas").count(), 0);
  async function drag(source, target) {
    const transfer = await page.evaluateHandle(() => new DataTransfer());
    await source.dispatchEvent("dragstart", { dataTransfer: transfer });
    await target.dispatchEvent("drop", { dataTransfer: transfer });
  }
  await drag(
    fields.getByRole("button", {
      name: "Adicionar Receita Sintética",
      exact: true,
    }),
    page.locator(".dre-add-row"),
  );
  await page
    .locator(".dre-matrix")
    .getByText("Receita Sintética", { exact: true })
    .waitFor();
  const usedCategory = fields.getByRole("button", {
    name: "Adicionar Receita Sintética",
    exact: true,
  });
  assert.equal(await usedCategory.isDisabled(), true);
  assert.equal(await usedCategory.getAttribute("draggable"), "false");
  await usedCategory.getByText("Em uso", { exact: true }).waitFor();
  // A stale drag payload must not insert the same classification again.
  const duplicateTransfer = await page.evaluateHandle((value) => {
    const transfer = new DataTransfer();
    transfer.setData(
      "application/finare-dre",
      JSON.stringify({
        item: {
          id: "stale",
          kind: "member",
          dimension: "category",
          value,
          label: "Receita Sintética",
        },
      }),
    );
    return transfer;
  }, categories.sale.category_id);
  await page
    .locator(".dre-add-row")
    .dispatchEvent("drop", { dataTransfer: duplicateTransfer });
  assert.equal(
    await page
      .locator(".dre-matrix")
      .getByText("Receita Sintética", { exact: true })
      .count(),
    1,
  );
  await fields
    .getByRole("button", { name: "Adicionar Impostos Sintéticos", exact: true })
    .click();
  async function total(axis, name, components, after) {
    await page
      .getByRole("button", {
        name: after
          ? `Inserir totalização após ${after}`
          : axis === 0
            ? "+ Totalização de linhas"
            : "+ Totalização de colunas",
        exact: true,
      })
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
    if (name === "Receita Líquida") {
      await modal
        .getByRole("button", {
          name: "Expandir componentes de Receita Sintética",
          exact: true,
        })
        .click();
      const detail = modal.getByRole("checkbox", {
        name: "Receita Sintética detalhado",
        exact: true,
      });
      assert.equal(await detail.isChecked(), true);
      assert.equal(
        await modal
          .getByRole("checkbox", {
            name: "Receita Alternativa Sintética",
            exact: true,
          })
          .isChecked(),
        true,
      );
      await detail.uncheck();
      assert.equal(
        await modal
          .getByRole("checkbox", { name: "Receita Sintética", exact: true })
          .getAttribute("aria-checked"),
        "mixed",
      );
      await modal
        .getByRole("checkbox", { name: "Receita Sintética", exact: true })
        .check();
      await modal
        .getByPlaceholder("Pesquisar…", { exact: true })
        .fill("detalhado");
      await detail.waitFor();
      await modal
        .getByRole("checkbox", { name: "Receita Sintética", exact: true })
        .waitFor();
      await modal.getByPlaceholder("Pesquisar…", { exact: true }).fill("");
      await page.screenshot({
        path: "import-layout-dre-total-tree.png",
        fullPage: true,
      });
    }
    if (name === "Margem de Contribuição") {
      await modal
        .locator(".is-total")
        .getByRole("checkbox", { name: "Receita Líquida", exact: true })
        .waitFor();
    }
    await modal.getByRole("button", { name: "Aplicar", exact: true }).click();
    await page
      .locator(".dre-matrix")
      .getByText(name, { exact: true })
      .waitFor();
  }
  await total(
    0,
    "Receita Líquida",
    ["Receita Sintética", "Impostos Sintéticos"],
    "Impostos Sintéticos",
  );
  await fields
    .getByRole("button", { name: "Adicionar Pessoal Sintético", exact: true })
    .click();
  await total(0, "Margem de Contribuição", [
    "Receita Líquida",
    "Pessoal Sintético",
  ]);
  await fields.getByRole("tab", { name: "Centros", exact: true }).click();
  await drag(
    fields.getByRole("button", { name: "Adicionar Loja Alfa", exact: true }),
    page.locator(".dre-add-column"),
  );
  await fields
    .getByRole("button", { name: "Adicionar Loja Beta", exact: true })
    .click();
  await page
    .locator(".dre-column-title")
    .getByRole("button", { name: "Loja Beta", exact: true })
    .waitFor();
  await drag(
    page
      .locator(".dre-column-title")
      .getByRole("button", { name: "Loja Beta", exact: true }),
    page.getByRole("columnheader").filter({
      has: page.getByRole("button", { name: "Loja Alfa", exact: true }),
    }),
  );
  await page.waitForFunction(
    () =>
      document.querySelector(".dre-column-title .dre-node-label")
        ?.textContent === "Loja Beta",
  );
  await total(1, "Lojas Operação", ["Loja Alfa", "Loja Beta"]);
  const totalHeading = page
    .locator(".dre-column-title")
    .getByRole("button", { name: "Lojas Operação", exact: true });
  assert.match(
    await totalHeading.getAttribute("title"),
    /Composição:.*Loja Alfa.*Loja Beta/,
  );
  assert.equal(await page.locator(".dre-matrix th small[title]").count(), 0);

  await page
    .getByRole("button", {
      name: "Adicionar percentual para Lojas Operação",
      exact: true,
    })
    .click();
  const pct = page.getByRole("dialog", {
    name: "Definir percentual",
    exact: true,
  });
  await pct.getByLabel("Nome", { exact: true }).fill("% Receita Líquida");
  await pct
    .getByRole("combobox", { name: "Coluna de valores", exact: true })
    .click();
  await selectSingleOption(
    pct.getByRole("option", { name: "Lojas Operação", exact: true }),
  );
  await pct
    .getByRole("combobox", {
      name: "Totalizador que representa 100%",
      exact: true,
    })
    .click();
  await selectSingleOption(
    pct.getByRole("option", { name: "Receita Líquida", exact: true }),
  );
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
  const rowBackground = async (selector) =>
    page
      .locator(selector)
      .first()
      .evaluate((el) => getComputedStyle(el).backgroundColor);
  assert.equal(
    await rowBackground(".dre-nature-revenue th"),
    "rgb(238, 250, 242)",
  );
  assert.equal(
    await rowBackground(".dre-nature-expense td"),
    "rgb(255, 241, 242)",
  );
  assert.equal(await rowBackground(".dre-row-total th"), "rgb(11, 31, 59)");

  const periodTransfer = await page.evaluateHandle(() => {
    const transfer = new DataTransfer();
    transfer.setData(
      "application/finare-dre",
      JSON.stringify({
        item: {
          id: "test-month-filter",
          kind: "field",
          dimension: "month",
          label: "Ano/Mês",
        },
      }),
    );
    return transfer;
  });
  await page
    .getByLabel("Filtros da DRE", { exact: true })
    .dispatchEvent("drop", { dataTransfer: periodTransfer });
  const periodDialog = page.getByRole("dialog", {
    name: "Filtrar Ano/Mês",
    exact: true,
  });
  const yearBox = periodDialog.getByRole("checkbox", {
    name: "2026",
    exact: true,
  });
  await yearBox.check();
  assert.equal(
    await periodDialog
      .getByRole("checkbox", { name: "jan/2026", exact: true })
      .count(),
    0,
  );
  await periodDialog
    .getByRole("button", { name: "Expandir meses de 2026", exact: true })
    .click();
  assert.equal(
    await periodDialog
      .getByRole("checkbox", { name: "jan/2026", exact: true })
      .isChecked(),
    true,
  );
  await page.screenshot({
    path: "import-layout-dre-year-month-tree.png",
    fullPage: true,
  });
  await periodDialog
    .getByRole("button", { name: "Aplicar", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Remover filtro Ano/Mês", exact: true })
    .click();
  await drag(
    table
      .locator("thead")
      .getByRole("button", { name: "Loja Alfa", exact: true }),
    page.getByLabel("Filtros da DRE", { exact: true }),
  );
  const filter = page.getByRole("dialog", {
    name: "Filtrar Centro de Custos",
    exact: true,
  });
  await filter
    .getByRole("checkbox", { name: "Loja Alfa", exact: true })
    .waitFor();
  assert.equal(
    await filter
      .getByRole("checkbox", { name: "Loja Alfa", exact: true })
      .isChecked(),
    true,
  );
  await filter.getByRole("button", { name: "Aplicar", exact: true }).click();
  await page.waitForFunction(
    () =>
      document
        .querySelector(".dre-row-total:last-of-type")
        ?.textContent?.includes("70,01") ||
      [...document.querySelectorAll(".dre-row-total")].some((el) =>
        el.textContent.includes("77,78%"),
      ),
  );
  await page
    .getByRole("button", {
      name: "Remover filtro Centro de Custos",
      exact: true,
    })
    .click();
  await table.getByText("85,71%", { exact: true }).waitFor();
  await fields.getByRole("tab", { name: "Centros", exact: true }).click();
  const usedCenter = fields.getByRole("button", {
    name: "Adicionar Loja Alfa",
    exact: true,
  });
  assert.equal(await usedCenter.isDisabled(), true);
  await usedCenter.getByText("Em uso", { exact: true }).waitFor();
  await fields.getByRole("tab", { name: "Períodos", exact: true }).click();
  await fields
    .getByRole("button", { name: "Adicionar jan/2026", exact: true })
    .waitFor();
  const usedMonth = fields.getByRole("button", {
    name: "Adicionar jan/2026",
    exact: true,
  });
  await usedMonth.click();
  assert.equal(await usedMonth.isDisabled(), true);
  await usedMonth.getByText("Em uso", { exact: true }).waitFor();
  await page
    .locator(".dre-result")
    .getByText("Atualizando...", { exact: true })
    .waitFor({ state: "hidden" });
  await page.screenshot({
    path: "import-layout-dre-period-used.png",
    fullPage: true,
  });
  await page
    .getByRole("button", { name: "Remover coluna jan/2026", exact: true })
    .click();
  assert.equal(await usedMonth.isDisabled(), false);
  await fields.getByRole("tab", { name: "Contas", exact: true }).click();
  assert.equal(
    await fields
      .getByRole("tab", { name: "Contas", exact: true })
      .evaluate((el) => getComputedStyle(el).backgroundColor),
    "rgb(11, 31, 59)",
  );
  await page
    .locator(".dre-result")
    .getByText("Atualizando...", { exact: true })
    .waitFor({ state: "hidden" });
  await page.screenshot({
    path: "import-layout-dre-builder.png",
    fullPage: true,
  });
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
  assert.equal(
    saved.config.rows.find((r) => r.label === "Receita Líquida").refs.length,
    2,
  );
  assert.equal(
    saved.config.rows
      .find((r) => r.label === "Receita Líquida")
      .refs.some((id) => id.includes("/subcategory:")),
    false,
  );
  await page.screenshot({ path: "import-layout-dre.png", fullPage: true });
  const originalTotals = await page.locator(".dre-row-total").allTextContents();
  const originalOverflow = await page.evaluate(
    () => document.body.style.overflow,
  );
  await page
    .getByRole("button", {
      name: "Visualizar DRE em Tela Inteira",
      exact: true,
    })
    .click();
  const full = page.getByRole("dialog", {
    name: "DRE em Tela Inteira",
    exact: true,
  });
  await full.waitFor();
  await checkHeaderTooltip(page, full, "Sair da Tela Inteira (Esc)");
  await page.screenshot({ path: "import-layout-header-dre.png" });

  const box = await full.boundingBox();
  assert.deepEqual([box.x, box.y, box.width, box.height], [0, 0, 1440, 960]);
  assert.equal(await full.locator(".dre-add-column").isVisible(), false);
  assert.equal(await full.locator(".dre-add-row").isVisible(), false);
  assert.equal(await full.locator('[draggable="true"]').count(), 0);
  assert.deepEqual(
    await full.locator(".dre-row-total").allTextContents(),
    originalTotals,
  );
  await full
    .getByRole("button", { name: "Expandir tudo", exact: true })
    .click();
  await page.screenshot({ path: "import-layout-dre-fullscreen.png" });
  await page.keyboard.press("Escape");
  assert.equal(await page.locator(".dre-result.is-full-view").count(), 0);
  assert.equal(
    await page.evaluate(() => document.body.style.overflow),
    originalOverflow,
  );
  assert.equal(await nav.isVisible(), true);

  await nav
    .getByRole("button", { name: "Fluxo de Caixa", exact: true })
    .click();
  await nav.getByRole("button", { name: "DRE", exact: true }).click();
  await page.getByRole("combobox", { name: "Modelo", exact: true }).click();
  await selectSingleOption(
    page.getByRole("option", { name: saved.name, exact: true }),
  );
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
  await page
    .getByRole("button", {
      name: "Visualizar DRE em Tela Inteira",
      exact: true,
    })
    .click();
  const mobileFull = page.getByRole("dialog", {
    name: "DRE em Tela Inteira",
    exact: true,
  });
  await mobileFull.waitFor();
  const mobileBox = await mobileFull.boundingBox();
  assert.deepEqual(
    [mobileBox.x, mobileBox.y, mobileBox.width, mobileBox.height],
    [0, 0, 390, 844],
  );
  await page.screenshot({ path: "import-layout-dre-fullscreen-mobile.png" });
  await mobileFull
    .getByRole("button", { name: "Sair da Tela Inteira (Esc)", exact: true })
    .click();
  assert.equal(await page.locator(".dre-result.is-full-view").count(), 0);
  console.log(
    "DRE direct matrix drag/drop, flat fields, in-place totals, filters, percentages and saved models passed",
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
