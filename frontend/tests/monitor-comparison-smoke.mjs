import { checkHeaderTooltip } from "./header-tooltip.mjs";
import { selectSingleOption } from "./filter-selection.mjs";
import { selectPeriod } from "./period-selector.mjs";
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
const org = await api("/organizations", { name: "Fluxo sintético" });
const base = "/organizations/" + org.id;
const account = await api(base + "/bank-accounts", {
  label: "Conta sintética",
  bank_code: "033",
  branch: "0001",
  account_number: "12345",
  account_digit: "6",
  currency: "BRL",
  active: true,
});
const category = await api(base + "/categories", {
  name: "Despesas Estruturais Sintéticas",
  kind: "EXPENSE",
});
const sub = await api(base + "/subcategories", {
  name: "Água Sintética",
  category_id: category.id,
});
const oldCategory = await api(base + "/categories", {
  name: "Despesa só anterior",
  kind: "EXPENSE",
});
const oldSub = await api(base + "/subcategories", {
  name: "Serviço encerrado",
  category_id: oldCategory.id,
});
const revenue = await api(base + "/categories", {
  name: "Receita nova",
  kind: "REVENUE",
});
const revenueSub = await api(base + "/subcategories", {
  name: "Recebimento novo",
  category_id: revenue.id,
});
const center = await api(base + "/cost-centers", { name: "Unidade Sintética" });
let csv =
  "AGENCIA;0001;CONTA;123456\n;;;;\nData;Histórico;Documento;Valor (R$);Saldo (R$)\n";
for (let m = 6; m >= 1; m--) {
  if (m === 6) csv += "20/06/2026;RECEITA NOVA;novo;200;7050\n";
  if (m === 5) csv += "18/05/2026;DESPESA ANTIGA;antigo;-100;7400\n";
  csv += `15/${String(m).padStart(2, "0")}/2026;AGUA SINTETICA;${m};${m === 6 ? "-550" : "-500"};${m === 6 ? 6850 : 10000 - m * 500}\n`;
}
csv +=
  "15/05/2025;AGUA SINTETICA;ano-maio;-500;10000\n15/01/2025;AGUA SINTETICA;ano-janeiro;-500;10500\n";
const files = [
  {
    file_name: "fluxo-sintetico.csv",
    content: Buffer.from(csv).toString("base64"),
  },
];
const preview = await api(base + "/statements/preview", { files });
await api(base + "/statements/commit", { files, token: preview.token });
for (const t of (await api(base + "/transactions")).rows)
  await api(
    base + "/transactions/" + t.id + "/identification",
    {
      category_id: t.raw_description.includes("RECEITA")
        ? revenue.id
        : t.raw_description.includes("ANTIGA")
          ? oldCategory.id
          : category.id,
      subcategory_id: t.raw_description.includes("RECEITA")
        ? revenueSub.id
        : t.raw_description.includes("ANTIGA")
          ? oldSub.id
          : sub.id,
      cost_center_id: center.id,
      movement_kind: "NORMAL",
    },
    "PUT",
  );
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
  await nav.getByRole("button", { name: "Gerencial", exact: true }).click();
  await nav
    .getByRole("button", { name: "Acompanhamento Financeiro", exact: true })
    .click();
  await page
    .getByRole("heading", { name: "Realizado por Mês", exact: true })
    .waitFor();
  await page
    .getByRole("button", { name: "Comparar períodos", exact: true })
    .click();
  await page
    .getByRole("heading", { name: "Comparativo de Períodos", exact: true })
    .waitFor();
  const shortcut = page.getByRole("combobox", {
    name: "Atalho de comparação",
    exact: true,
  });
  async function choose(label) {
    await shortcut.fill(label);
    await selectSingleOption(
      page.getByRole("option", { name: label, exact: true }),
    );
  }
  async function apply() {
    await page.getByRole("button", { name: "Comparar", exact: true }).click();
    await page
      .getByRole("heading", { name: "Comparativo de Períodos", exact: true })
      .waitFor();
  }
  // A new draft must not leave the old monthly comparison visible underneath.
  await choose("Mesmo período do ano anterior");
  await page
    .getByText("Comparação aguardando atualização", { exact: true })
    .waitFor();
  assert.equal(await page.locator(".monitor-pivot").count(), 0);
  await apply();
  await page
    .getByRole("columnheader", { name: /Período Base.*01\/01\/2025/ })
    .waitFor();
  await page
    .getByRole("columnheader", { name: /Período Comparado.*01\/01\/2026/ })
    .waitFor();
  await page.screenshot({
    path: "import-layout-comparison-year-applied.png",
    fullPage: true,
  });
  await choose("Mês");
  await page
    .getByText("Comparação aguardando atualização", { exact: true })
    .waitFor();
  assert.equal(await page.locator(".monitor-pivot").count(), 0);
  const prior = page.getByRole("combobox", {
    name: "Período Base",
    exact: true,
  });
  const current = page.getByRole("combobox", {
    name: "Período Comparado",
    exact: true,
  });
  assert.equal(await prior.inputValue(), "maio de 2026");
  assert.equal(await current.inputValue(), "junho de 2026");
  await prior.fill("2024");
  assert.equal(await page.getByRole("option").count(), 0);
  await prior.press("Escape");
  assert.equal(
    await page.locator(".monitor-comparison-controls input[type=date]").count(),
    0,
  );
  const beforeBox = await prior.boundingBox(),
    afterBox = await current.boundingBox();
  assert.ok(beforeBox.x < afterBox.x);
  await apply();
  const table = page.locator(".monitor-pivot");
  assert.equal(
    await page
      .locator(".monitor-filters")
      .getByRole("button", { name: "Comparar", exact: true })
      .count(),
    0,
  );
  assert.equal(
    await page
      .locator(".monitor-comparison-controls")
      .getByRole("button", { name: "Comparar", exact: true })
      .count(),
    1,
  );
  assert.match(await table.locator("thead").innerText(), /Período Base/);
  assert.match(
    await table.locator("thead .sortable-header-subtitle").first().innerText(),
    /01\/05\/2026.*20\/05\/2026/,
  );
  assert.match(
    await table.locator("thead .sortable-header-subtitle").nth(1).innerText(),
    /01\/06\/2026.*20\/06\/2026/,
  );
  const help = page.locator(".monitor-comparison-help");
  assert.equal(await help.getAttribute("open"), null);
  await help.locator("summary").click();
  assert.equal(await help.locator("p").isVisible(), true);
  await help.locator("summary").click();

  const water = table
    .locator("tbody tr")
    .filter({ hasText: "Despesas Estruturais Sintéticas" });
  assert.match(await water.innerText(), /-R\$\s+500,00/);
  assert.match(await water.innerText(), /-R\$\s+550,00/);
  assert.match(await water.innerText(), /\+10,0%/);
  assert.equal(
    await water
      .locator("td")
      .last()
      .evaluate((e) => getComputedStyle(e).color),
    "rgb(185, 28, 28)",
  );
  assert.match(
    await table
      .locator("tbody tr")
      .filter({ hasText: "Despesa só anterior" })
      .innerText(),
    /−100,0%/,
  );
  assert.match(
    await table
      .locator("tbody tr")
      .filter({ hasText: "Receita nova" })
      .innerText(),
    /Sem base/,
  );
  await page
    .getByRole("button", {
      name: "Expandir Acompanhamento para Tela Inteira",
      exact: true,
    })
    .click();
  const fullReport = page.getByRole("region", {
    name: "Acompanhamento Financeiro em Tela Inteira",
    exact: true,
  });
  await fullReport
    .getByRole("heading", { name: "Comparativo de Períodos", exact: true })
    .waitFor();
  await checkHeaderTooltip(
    page,
    fullReport,
    "Sair da Tela Inteira do Acompanhamento",
  );
  await page.screenshot({
    path: "import-layout-header-monitor-comparison.png",
  });
  await page.screenshot({
    path: "import-layout-comparison-fullscreen.png",
    fullPage: true,
  });
  await water
    .getByRole("button", {
      name: "Ver período de comparação de Despesas Estruturais Sintéticas",
      exact: true,
    })
    .click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("cell", { name: /AGUA SINTETICA/ }).waitFor();
  assert.match(await dialog.innerText(), /-R\$\s+500,00/);
  await dialog.getByRole("button", { name: "Fechar", exact: true }).click();
  await water
    .getByRole("button", {
      name: "Ver período analisado de Despesas Estruturais Sintéticas",
      exact: true,
    })
    .click();
  await dialog.getByRole("cell", { name: /AGUA SINTETICA/ }).waitFor();
  assert.match(await dialog.innerText(), /-R\$\s+550,00/);
  await dialog.getByRole("button", { name: "Fechar", exact: true }).click();
  await fullReport.waitFor();
  await page
    .getByRole("button", {
      name: "Sair da Tela Inteira do Acompanhamento",
      exact: true,
    })
    .click();
  assert.equal(await page.locator(".monitor-panel.is-full-view").count(), 0);
  await page.screenshot({
    path: "import-layout-monitor-comparison-desktop.png",
    fullPage: true,
  });
  // Personalizado exposes all four editable dates.
  await choose("Personalizado");
  assert.equal(
    await page.locator(".monitor-comparison-controls input[type=date]").count(),
    0,
  );
  assert.equal(
    await page
      .getByRole("group", { name: "Período Comparado", exact: true })
      .count(),
    1,
  );
  assert.equal(
    await page
      .getByRole("group", { name: "Período Base", exact: true })
      .count(),
    1,
  );
  await selectPeriod(page, "2026-05-01", "2026-05-31", "Período Base");
  await page.getByRole("button", { name: "Comparar", exact: true }).click();
  await page
    .getByRole("alert")
    .filter({ hasText: "meses completos" })
    .waitFor();
  // Both quarter selectors contain only periods with historical movements.
  await choose("Trimestre");
  assert.equal(
    await page.locator(".monitor-comparison-controls input[type=date]").count(),
    0,
  );
  assert.match(await prior.inputValue(), /1º trimestre.*2026/);
  assert.match(await current.inputValue(), /2º trimestre.*2026/);
  await apply();
  assert.match(
    await table.locator("thead .sortable-header-subtitle").nth(1).innerText(),
    /01\/04\/2026.*20\/06\/2026/,
  );
  await choose("Semestre");
  assert.match(await prior.inputValue(), /1º semestre.*2025/);
  assert.match(await current.inputValue(), /1º semestre.*2026/);
  await apply();
  await page.screenshot({
    path: "import-layout-monitor-comparison-semester.png",
    fullPage: true,
  });
  await choose("Personalizado");
  await selectPeriod(page, "2025-01-01", "2025-03-31", "Período Base");
  await selectPeriod(page, "2026-01-01", "2026-03-31", "Período Comparado");
  await page.getByRole("button", { name: "Comparar", exact: true }).click();
  await page
    .getByRole("heading", { name: "Comparativo de Períodos", exact: true })
    .waitFor();
  await page.screenshot({
    path: "import-layout-monitor-comparison-custom.png",
    fullPage: true,
  });
  await choose("Mesmo período do ano anterior");
  assert.equal(
    await page
      .getByRole("group", { name: "Período Comparado", exact: true })
      .locator(".planning-period-trigger")
      .isDisabled(),
    true,
  );
  assert.equal(
    await page
      .getByRole("group", { name: "Período Base", exact: true })
      .locator(".planning-period-trigger")
      .isDisabled(),
    false,
  );
  await choose("Personalizado");
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  await page.screenshot({
    path: "import-layout-monitor-comparison-mobile.png",
    fullPage: true,
  });
  await page
    .getByRole("button", { name: "Voltar à visão mensal", exact: true })
    .click();
  await page
    .getByRole("heading", { name: "Realizado por Mês", exact: true })
    .waitFor();
  console.log(
    "Comparativo: grupos exclusivos, percentuais, despesas, composição, atalhos, validação e mobile aprovados.",
  );
} catch (error) {
  await page.screenshot({
    path: "import-layout-monitor-comparison-error.png",
    fullPage: true,
  });
  throw error;
} finally {
  await browser.close();
}
