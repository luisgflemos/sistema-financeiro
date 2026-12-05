import { checkHeaderTooltip } from "./header-tooltip.mjs";
import { selectSingleOption } from "./filter-selection.mjs";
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
const center = await api(base + "/cost-centers", { name: "Unidade Sintética" });
let csv =
  "AGENCIA;0001;CONTA;123456\n;;;;\nData;Histórico;Documento;Valor (R$);Saldo (R$)\n";
for (let m = 6; m >= 1; m--)
  csv += `15/${String(m).padStart(2, "0")}/2026;AGUA SINTETICA;${m};-500;${10000 - m * 500}\n`;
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
      category_id: category.id,
      subcategory_id: sub.id,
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
    .getByRole("button", { name: "Fluxo de Caixa", exact: true })
    .click();
  await page.locator("details.cash-suggestions > summary").waitFor();
  assert.ok(
    (await page.locator(".toolbar-title").innerText()).includes("Gerencial"),
  );
  assert.equal((await api(base + "/planned-entries")).total, 0);
  let report = await api(base + "/cash-flow");
  assert.ok(Number(report.totals.forecast_debit) > 0);
  await page
    .getByRole("combobox", { name: "Cenário", exact: true })
    .fill("Pessimista");
  await selectSingleOption(
    page.getByRole("option", { name: "Pessimista", exact: true }),
  );
  await page.locator("details.cash-suggestions > summary").waitFor();
  await page
    .getByRole("combobox", { name: "Cenário", exact: true })
    .fill("Realista");
  await selectSingleOption(
    page.getByRole("option", { name: "Realista", exact: true }),
  );
  await page.locator("details.cash-suggestions > summary").waitFor();
  await page.screenshot({
    path: "import-layout-cash-flow-desktop.png",
    fullPage: true,
  });
  await page
    .getByRole("button", {
      name: "Expandir Agenda para Tela Inteira",
      exact: true,
    })
    .click();
  const agenda = page.getByRole("region", {
    name: "Agenda de Caixa em Tela Inteira",
    exact: true,
  });
  await agenda.waitFor();
  await checkHeaderTooltip(page, agenda, "Sair da Tela Inteira da Agenda");
  await page.screenshot({ path: "import-layout-header-cash-flow.png" });

  const bounds = await agenda.boundingBox();
  assert.equal(bounds.x, 0);
  assert.equal(bounds.y, 0);
  assert.equal(Math.round(bounds.width), 1440);
  assert.equal(Math.round(bounds.height), 1000);
  await agenda
    .getByRole("button", { name: "Expandir toda a agenda", exact: true })
    .click();
  await agenda
    .getByRole("button", { name: "Revisar projeção de Despesas", exact: true })
    .click();
  const fullReview = page.getByRole("dialog");
  await fullReview.waitFor();
  await page.keyboard.press("Escape");
  await fullReview.waitFor({ state: "hidden" });
  await agenda.waitFor();
  await agenda
    .getByRole("button", { name: "Ver composição de Despesas", exact: true })
    .click();
  const composition = page.getByRole("dialog");
  await composition.waitFor();
  await composition
    .getByRole("button", { name: "Fechar", exact: true })
    .click();
  await agenda.waitFor();
  await agenda
    .getByRole("button", { name: "Questionar Fin sobre Despesas", exact: true })
    .click();
  const fin = page.getByRole("region", {
    name: "Conversa com Assistente Finare",
    exact: true,
  });
  await fin.waitFor();
  assert.ok(
    await fin.evaluate(
      (el) =>
        el.getBoundingClientRect().width > 0 &&
        getComputedStyle(el).zIndex === "10020",
    ),
  );
  await fin.getByRole("textbox").focus();
  await page.keyboard.press("Escape");
  await fin.waitFor({ state: "hidden" });
  await agenda.waitFor();
  await page.screenshot({
    path: "import-layout-cash-agenda-fullscreen.png",
    fullPage: true,
  });
  await page.setViewportSize({ width: 390, height: 844 });
  const mobileBounds = await agenda.boundingBox();
  assert.equal(Math.round(mobileBounds.width), 390);
  await page.screenshot({
    path: "import-layout-cash-agenda-fullscreen-mobile.png",
    fullPage: true,
  });
  await page.keyboard.press("Escape");
  assert.equal(await page.locator(".cash-agenda.is-full-view").count(), 0);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.locator("details.cash-suggestions > summary").click();
  const july = page
    .getByRole("row")
    .filter({ hasText: "jul." })
    .filter({ hasText: "Água Sintética" });
  await page.getByRole("button", { name: "Sintético", exact: true }).focus();
  await page
    .getByRole("tooltip")
    .filter({ hasText: "Consolida as sugestões" })
    .waitFor();
  await page.getByRole("button", { name: "Sintético", exact: true }).click();
  await page.getByRole("button", { name: "Sintético", exact: true }).hover();
  assert.equal(
    await page
      .getByRole("button", { name: "Sintético", exact: true })
      .evaluate((e) => getComputedStyle(e).backgroundColor),
    "rgb(12, 33, 61)",
  );
  await july.getByText("1 grupos consolidados").waitFor();
  assert.equal(
    await july
      .getByRole("button", { name: "Revisar Projeção", exact: true })
      .count(),
    1,
  );
  assert.equal(
    await july
      .getByRole("button", { name: "Ajustar estimativa", exact: true })
      .count(),
    0,
  );
  await page.screenshot({
    path: "import-layout-cash-synthetic.png",
    fullPage: true,
  });
  await page.getByRole("button", { name: "Analítico", exact: true }).click();
  await july
    .getByRole("button", { name: "Revisar Projeção", exact: true })
    .click();
  let dialog = page.getByRole("dialog");
  await dialog
    .getByRole("textbox", {
      name: "Orçamento Mensal por Grupo",
      exact: false,
    })
    .fill("600,00");
  await dialog
    .getByRole("textbox", { name: "Motivo", exact: true })
    .fill("Revisão sintética de teste");
  await dialog
    .getByRole("button", { name: "Ver Impacto", exact: true })
    .click();
  await dialog
    .getByRole("button", { name: "Confirmar Alteração", exact: true })
    .click();
  await dialog.waitFor({ state: "hidden" });
  await page
    .getByText(
      "Premissa confirmada. Somente as estimativas foram recalculadas.",
      {
        exact: true,
      },
    )
    .waitFor();
  await july.getByText("Revisado pelo operador", { exact: true }).waitFor();
  report = await api(base + "/cash-flow");
  assert.equal(
    report.patterns.find((p) => p.period === "2026-07-01").projected,
    "600.00",
  );
  await july
    .getByRole("button", { name: "Restaurar estimativa", exact: true })
    .click();
  dialog = page.getByRole("dialog");
  await dialog
    .getByRole("textbox", { name: "Motivo", exact: true })
    .fill("Restaurar cenário sintético");
  await dialog
    .getByRole("button", { name: "Ver Impacto", exact: true })
    .click();
  await dialog
    .getByRole("button", { name: "Confirmar Alteração", exact: true })
    .click();
  await dialog.waitFor({ state: "hidden" });
  await july
    .getByRole("button", { name: "Desconsiderar estimativa", exact: true })
    .waitFor();
  await page.getByRole("button", { name: "Sintético", exact: true }).click();
  await july
    .getByRole("button", { name: "Criar lançamento", exact: true })
    .click();
  dialog = page.getByRole("dialog");
  await dialog.getByLabel("Vencimento", { exact: true }).fill("2026-07-15");
  await dialog
    .getByRole("combobox", { name: "Recorrência da projeção", exact: true })
    .fill("Mensal");
  await selectSingleOption(
    page.getByRole("option", { name: "Mensal", exact: true }),
  );
  await dialog.getByLabel("Quantidade de meses", { exact: true }).fill("3");
  await page.screenshot({
    path: "import-layout-cash-flow-convert.png",
    fullPage: true,
  });
  await dialog
    .getByRole("button", { name: "Confirmar criação", exact: true })
    .click();
  await dialog.waitFor({ state: "hidden" });
  await page
    .getByText(
      "3 lançamento(s) criado(s). A projeção será recalculada para evitar duplicidade.",
      { exact: true },
    )
    .waitFor();
  report = await api(base + "/cash-flow");
  assert.equal(report.totals.forecast_debit, "0.00");
  assert.equal(report.totals.registered_debit, "1500.00");
  const plannedAfter = await api(base + "/planned-entries");
  assert.equal(plannedAfter.total, 3);
  assert.ok(
    plannedAfter.rows.every(
      (p) => p.account_id === null && p.cost_center_id === null,
    ),
  );
  assert.equal(
    await page.getByLabel("Fluxo de", { exact: true }).getAttribute("min"),
    report.as_of,
  );
  await page
    .getByRole("heading", { name: "Agenda de Caixa", exact: true })
    .waitFor();
  await page
    .getByRole("button", { name: "Recolher Despesas", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Expandir Despesas", exact: true })
    .click();
  await api(base + "/planned-entries", {
    description: "Vencido sintético",
    due_on: "2026-06-01",
    direction: "DEBIT",
    expected_amount: "100.00",
    account_id: account.id,
    category_id: category.id,
    subcategory_id: sub.id,
    cost_center_id: center.id,
    request_key: crypto.randomUUID(),
  });
  await page.getByRole("button", { name: "Atualizar", exact: true }).click();
  await page
    .getByText("1 títulos precisam de uma data prevista", { exact: true })
    .waitFor();
  await page
    .getByRole("button", { name: "Preparar Datas", exact: true })
    .click();
  dialog = page.getByRole("dialog");
  const nature = dialog.getByRole("combobox", {
    name: "Natureza dos títulos",
    exact: true,
  });
  await nature.click();
  await page
    .locator(".multi-filter-popup")
    .getByLabel("Pesquisar opções", { exact: true })
    .press("Escape");
  assert.equal(await dialog.isVisible(), true);
  await nature.fill("Créditos");
  await selectSingleOption(
    page.getByRole("option", { name: "Créditos", exact: true }),
  );
  assert.equal(await dialog.locator("tbody tr").count(), 0);
  await nature.fill("Débitos");
  await selectSingleOption(
    page.getByRole("option", { name: "Débitos", exact: true }),
  );
  assert.equal(await dialog.locator("tbody tr").count(), 1);
  await dialog
    .getByRole("checkbox", {
      name: "Selecionar todos os títulos filtrados",
      exact: true,
    })
    .check();
  await nature.fill("Créditos e débitos");
  await selectSingleOption(
    page.getByRole("option", { name: "Créditos e débitos", exact: true }),
  );
  assert.equal(await dialog.locator("tbody tr").count(), 1);
  assert.equal(
    await dialog
      .getByRole("checkbox", {
        name: "Selecionar todos os títulos filtrados",
        exact: true,
      })
      .isChecked(),
    false,
  );
  await dialog
    .getByRole("checkbox", {
      name: "Selecionar todos os títulos filtrados",
      exact: true,
    })
    .check();
  await dialog
    .getByLabel("Data para os selecionados", { exact: true })
    .fill("2026-07-10");
  await dialog
    .getByRole("button", { name: "Aplicar a 1 títulos", exact: true })
    .click();
  await dialog
    .getByLabel("Motivo da programação", { exact: true })
    .fill("Programação de teste sintética");
  await page.screenshot({
    path: "import-layout-cash-preparation.png",
    fullPage: true,
  });
  await dialog
    .getByRole("button", { name: "Confirmar 1 datas", exact: true })
    .click();
  await dialog.waitFor({ state: "hidden" });
  await page
    .getByText("Datas dos títulos preparadas", { exact: true })
    .waitFor();
  report = await api(base + "/cash-flow");
  assert.equal(report.overdue.length, 0);
  assert.equal(
    report.open_entries.find((i) => i.description === "Vencido sintético")
      .due_on,
    "2026-06-01",
  );
  assert.equal(
    report.open_entries.find((i) => i.description === "Vencido sintético").date,
    "2026-07-10",
  );
  await page
    .getByRole("button", { name: "Expandir toda a agenda", exact: true })
    .click();
  await page.screenshot({
    path: "import-layout-cash-agenda.png",
    fullPage: true,
  });
  const agendaLeaf = page
    .locator(".cash-pivot tbody tr")
    .filter({ hasText: "Vencido sintético" });
  await agendaLeaf.locator("button.cash-cell:not(:disabled)").first().click();
  dialog = page.getByRole("dialog");
  await dialog
    .getByRole("button", { name: "Reprogramar data prevista", exact: true })
    .click();
  await page
    .getByRole("heading", { name: "Preparar Datas do Fluxo", exact: true })
    .waitFor();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Voltar à Prévia", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Questionar Fin sobre Despesas", exact: true })
    .click();
  await page
    .getByRole("region", {
      name: "Conversa com Assistente Finare",
      exact: true,
    })
    .waitFor();
  await page
    .getByRole("button", { name: "Minimizar assistente", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Conversar com Fin", exact: true })
    .click();
  await page
    .getByRole("region", {
      name: "Conversa com Assistente Finare",
      exact: true,
    })
    .waitFor();

  await page
    .getByRole("button", { name: "Minimizar assistente", exact: true })
    .click();
  await page
    .getByRole("combobox", { name: "Agrupar fluxo", exact: true })
    .fill("Diário");
  await selectSingleOption(
    page.getByRole("option", { name: "Diário", exact: true }),
  );
  assert.equal(
    await page.locator("details.cash-monthly").getAttribute("open"),
    null,
  );
  await page.locator("details.cash-monthly > summary").click();
  await page.screenshot({
    path: "import-layout-cash-monthly-refined.png",
    fullPage: true,
  });
  await page.locator("details.cash-evolution > summary").click();
  const chart = page.getByRole("img", { name: /Gráfico interativo do saldo/ });
  await chart.hover({ position: { x: 150, y: 100 } });
  const tooltip = page.getByRole("tooltip");
  await tooltip.waitFor();
  assert.match(await tooltip.innerText(), /\d{2}\/\d{2}\/\d{4}/);
  assert.match(await tooltip.innerText(), /R\$/);
  await page.getByRole("button", { name: "Semanal", exact: true }).click();
  assert.equal(
    await page
      .getByRole("button", { name: "Semanal", exact: true })
      .getAttribute("aria-pressed"),
    "true",
  );
  await chart.focus();
  await chart.press("ArrowRight");
  await tooltip.waitFor();
  await page.screenshot({
    path: "import-layout-cash-chart-tooltip.png",
    fullPage: true,
  });
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  await page.screenshot({
    path: "import-layout-cash-flow-mobile.png",
    fullPage: true,
  });
  console.log(
    "Fluxo preditivo sem compromissos, revisão, criação recorrente, redução da estimativa e menu Gerencial aprovados.",
  );
} finally {
  await browser.close();
}
