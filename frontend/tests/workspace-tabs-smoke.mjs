import assert from "node:assert/strict";
import { chromium } from "playwright";
import { selectSingleOption } from "./filter-selection.mjs";
import { allPlanningPeriods } from "./planning-test-period.mjs";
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
const org = await api("/organizations", { name: "Abas sintéticas" });
const other = await api("/organizations", {
  name: "Outra organização de abas sintéticas",
});
const base = "/organizations/" + org.id;
await api(base + "/bank-accounts", {
  label: "Conta das abas",
  bank_code: "033",
  branch: "0001",
  account_number: "12345",
  account_digit: "6",
  currency: "BRL",
  active: true,
});
const category = await api(base + "/categories", {
  name: "Receita das Abas",
  kind: "REVENUE",
});
const sub = await api(base + "/subcategories", {
  name: "PIX Sintético",
  category_id: category.id,
});
const center = await api(base + "/cost-centers", { name: "Unidade das Abas" });
const dims = {
  category_id: category.id,
  subcategory_id: sub.id,
  cost_center_id: center.id,
  movement_kind: "NORMAL",
};
const files = [
  {
    file_name: "abas-sinteticas.csv",
    content: Buffer.from(
      "AGENCIA;0001;CONTA;123456\n;;;;\nData;Histórico;Documento;Valor (R$);Saldo (R$)\n06/11/2026;PIX BETA;B;200,00;300,00\n05/11/2026;PIX ALFA;A;100,00;100,00\n",
    ).toString("base64"),
  },
];
const preview = await api(base + "/statements/preview", { files });
await api(base + "/statements/commit", { files, token: preview.token });
for (const movement of (await api(base + "/transactions?state=all")).rows)
  await api(
    base + "/transactions/" + movement.id + "/identification",
    { ...dims, expected_version: movement.version },
    "PUT",
  );
for (const description of ["Título Alfa", "Título Beta"])
  await api(base + "/planned-entries", {
    request_key: crypto.randomUUID(),
    description,
    due_on: "2026-11-15",
    direction: "CREDIT",
    expected_amount: "100.00",
    category_id: category.id,
    subcategory_id: sub.id,
    cost_center_id: center.id,
  });
const browser = await chromium.launch({ channel: "chrome" });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
const errors = [];
page.on("pageerror", (error) => errors.push(error.message));
const writes = [];
page.on("request", (r) => {
  if (r.method() === "PUT" && r.url().includes("/identification"))
    writes.push(r.url());
});
const active = () => page.locator(".workspace-pane:not([hidden])");
const modal = () => page.locator("dialog[open]").last();
const rootTabs = () =>
  page.getByRole("tablist", { name: "Abas do Finare", exact: true });
const tabCount = () =>
  page.locator('.workspace-tabs:not(.is-compact) [role="tab"]').count();
async function activate(name) {
  const open = await page.locator("dialog[open]").count();
  const tabs = open
    ? modal().getByRole("tablist", { name: "Abas da janela", exact: true })
    : rootTabs();
  await tabs
    .getByRole("tab", { name, exact: typeof name === "string" })
    .click();
}
async function closeTab(name, accept) {
  const open = await page.locator("dialog[open]").count();
  const scope = open
    ? modal()
    : page.locator(".workspace-tabs:not(.is-compact)");
  const dialog = page.waitForEvent("dialog").then(async (d) => {
    assert.equal(d.type(), "confirm");
    if (accept) await d.accept();
    else await d.dismiss();
  });
  await Promise.all([scope.getByRole("button", { name }).click(), dialog]);
}
try {
  await page.goto("http://127.0.0.1:5173");
  await page.evaluate(
    (id) => localStorage.setItem("autovisao.organization", id),
    org.id,
  );
  await page.reload();
  const nav = page.getByRole("navigation");
  await nav.getByRole("button", { name: "Transações", exact: true }).click();
  await nav.getByRole("button", { name: "Histórico", exact: true }).click();
  await active().getByRole("searchbox").fill("PIX");
  await active().getByText("2 resultados", { exact: true }).waitFor();
  await active()
    .getByRole("button", {
      name: "Abrir transação em nova aba · PIX ALFA",
      exact: true,
    })
    .click();
  await modal()
    .getByLabel("Descrição Complementar (opcional)", { exact: true })
    .fill("rascunho alfa");
  await modal().locator(".workspace-dirty").first().waitFor();
  // A native modal itself offers navigation; no form has to be closed.
  await modal()
    .getByRole("button", { name: "Abrir outra tela em nova aba", exact: true })
    .click();
  await modal()
    .getByRole("menuitem", { name: "Lançamentos", exact: true })
    .click();
  await active()
    .getByRole("heading", { name: "Lançamentos", exact: true })
    .waitFor();
  await activate(/^PIX ALFA/);
  assert.equal(
    await modal()
      .getByLabel("Descrição Complementar (opcional)", { exact: true })
      .inputValue(),
    "rascunho alfa",
  );
  await activate("Histórico");
  assert.equal(await active().getByRole("searchbox").inputValue(), "PIX");
  const count = await tabCount();
  await active()
    .getByRole("button", {
      name: "Abrir transação em nova aba · PIX ALFA",
      exact: true,
    })
    .click();
  assert.equal(await tabCount(), count);
  assert.equal(
    await modal()
      .getByLabel("Descrição Complementar (opcional)", { exact: true })
      .inputValue(),
    "rascunho alfa",
  );
  await activate("Histórico");
  await active()
    .getByRole("button", {
      name: "Abrir transação em nova aba · PIX BETA",
      exact: true,
    })
    .click();
  assert.equal(
    await modal()
      .getByLabel("Descrição Complementar (opcional)", { exact: true })
      .inputValue(),
    "",
  );
  await modal()
    .getByLabel("Descrição Complementar (opcional)", { exact: true })
    .fill("rascunho beta");
  await modal().locator(".workspace-dirty").first().waitFor();
  await activate(/^PIX ALFA/);
  assert.equal(
    await modal()
      .getByLabel("Descrição Complementar (opcional)", { exact: true })
      .inputValue(),
    "rascunho alfa",
  );
  assert.equal(writes.length, 0);
  await page.screenshot({
    path: "import-layout-workspace-transactions.png",
    fullPage: true,
  });
  await closeTab(/^Fechar aba PIX ALFA/, false);
  assert.equal(
    await modal()
      .getByLabel("Descrição Complementar (opcional)", { exact: true })
      .inputValue(),
    "rascunho alfa",
  );
  await closeTab(/^Fechar aba PIX ALFA/, true);
  await activate(/^PIX BETA/);
  assert.equal(
    await modal()
      .getByLabel("Descrição Complementar (opcional)", { exact: true })
      .inputValue(),
    "rascunho beta",
  );
  await modal().getByRole("button", { name: "Salvar", exact: true }).click();
  await page.locator("dialog[open]").waitFor({ state: "hidden" });
  assert.equal(writes.length, 1);
  const stored = (await api(base + "/transactions?state=all")).rows;
  assert.equal(
    stored.find((r) => r.raw_description === "PIX ALFA").notes,
    null,
  );
  assert.equal(
    stored.find((r) => r.raw_description === "PIX BETA").notes,
    "rascunho beta",
  );
  await activate("Histórico");
  assert.equal(await active().getByRole("searchbox").inputValue(), "PIX");
  await activate("Lançamentos");
  await allPlanningPeriods(page);
  await active()
    .getByRole("button", {
      name: "Abrir lançamento em nova aba · Título Alfa",
      exact: true,
    })
    .click();
  await modal()
    .getByLabel("Descrição", { exact: true })
    .fill("Título Alfa em edição");
  await modal().locator(".workspace-dirty").first().waitFor();
  await activate("Lançamentos");
  await active()
    .getByRole("button", {
      name: "Abrir lançamento em nova aba · Título Beta",
      exact: true,
    })
    .click();
  assert.equal(
    await modal().getByLabel("Descrição", { exact: true }).inputValue(),
    "Título Beta",
  );
  await activate(/^Título Alfa/);
  assert.equal(
    await modal().getByLabel("Descrição", { exact: true }).inputValue(),
    "Título Alfa em edição",
  );
  await activate("Lançamentos");
  // Expanding a menu does not navigate away or destroy the active page.
  await nav.getByRole("button", { name: "Gerencial", exact: true }).click();
  await active()
    .getByRole("heading", { name: "Lançamentos", exact: true })
    .waitFor();
  await nav
    .getByRole("button", { name: "Abrir DRE em nova aba", exact: true })
    .click();
  await active()
    .getByRole("button", { name: "Adicionar Receita das Abas", exact: true })
    .click();
  await active()
    .getByRole("button", { name: "Salvar modelo", exact: true })
    .click();
  await active().getByText("Modelo salvo.", { exact: true }).waitFor();
  await active()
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
  await full.getByRole("tab", { name: "Lançamentos", exact: true }).click();
  await active()
    .getByRole("heading", { name: "Lançamentos", exact: true })
    .waitFor();
  assert.notEqual(
    await page.evaluate(() => document.body.style.overflow),
    "hidden",
  );
  await activate("DRE");
  await full.waitFor();
  await page.keyboard.press("Escape");
  await activate("Lançamentos");
  await page.screenshot({
    path: "import-layout-workspace-pages.png",
    fullPage: true,
  });
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  await page.screenshot({
    path: "import-layout-workspace-mobile.png",
    fullPage: true,
  });
  await page.setViewportSize({ width: 1440, height: 1000 });
  const before = await tabCount();
  await page
    .getByRole("combobox", { name: "Organização", exact: true })
    .fill(other.name);
  const cancelled = page.waitForEvent("dialog").then((d) => d.dismiss());
  await Promise.all([
    selectSingleOption(
      page.getByRole("option", { name: other.name, exact: true }),
    ),
    cancelled,
  ]);
  assert.equal(await tabCount(), before);
  assert.equal(
    await page
      .getByRole("combobox", { name: "Organização", exact: true })
      .inputValue(),
    org.name,
  );
  await closeTab(/^Fechar aba Título Alfa/, true);
  assert.equal(
    (await api(base + "/planned-entries")).rows.find(
      (r) => r.description === "Título Alfa",
    )?.description,
    "Título Alfa",
  );
  await page
    .getByRole("combobox", { name: "Organização", exact: true })
    .fill(other.name);
  await selectSingleOption(
    page.getByRole("option", { name: other.name, exact: true }),
  );
  await active()
    .getByRole("heading", { name: "Contas Bancárias", exact: true })
    .waitFor();
  assert.equal(await tabCount(), 1);
  assert.equal(
    await page.getByText("rascunho beta", { exact: true }).count(),
    0,
  );
  assert.deepEqual(errors, []);
  console.log(
    "Abas: rascunhos isolados, modais suspensos, deduplicação, fechamento protegido, consultas preservadas, tela inteira e isolamento por organização aprovados.",
  );
} catch (error) {
  await page.screenshot({
    path: "import-layout-workspace-error.png",
    fullPage: true,
  });
  throw error;
} finally {
  await browser.close();
}
