import assert from "node:assert/strict";
import { chromium } from "playwright";
import { selectSingleOption } from "./filter-selection.mjs";
import { allPlanningPeriods } from "./planning-test-period.mjs";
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
const org = await api("/organizations", { name: "Agrupamentos sintéticos" }),
  base = "/organizations/" + org.id;
const a = await api(base + "/cost-centers", { name: "Centro Campinas" });
await api(base + "/cost-centers", { name: "Centro Franquia" });
const c = await api(base + "/categories", {
  name: "Receita Teste",
  kind: "REVENUE",
});
await api(base + "/subcategories", {
  name: "Recebimento Teste",
  category_id: c.id,
});
const browser = await chromium.launch({ channel: "chrome" });
const page = await browser.newPage({ viewport: { width: 1640, height: 1000 } });
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
const active = () => page.locator(".workspace-pane:not([hidden])");
async function menu(group, name) {
  const nav = page.getByRole("navigation"),
    toggle = nav.getByRole("button", { name: group, exact: true });
  if ((await toggle.getAttribute("aria-expanded")) !== "true")
    await toggle.click();
  await nav.getByRole("button", { name, exact: true }).click();
}
try {
  await page.goto("http://127.0.0.1:5173");
  await page.evaluate(
    (id) => localStorage.setItem("autovisao.organization", id),
    org.id,
  );
  await page.reload();
  await menu("Cadastros", "Agrupamentos de Centros de Custos");
  await active()
    .getByRole("button", { name: "Novo Agrupamento", exact: true })
    .click();
  let dialog = page.getByRole("dialog");
  await dialog
    .getByLabel("Nome do Agrupamento", { exact: true })
    .fill("Lojas Campinas");
  await dialog.getByRole("checkbox", { name: /Centro Campinas/ }).check();
  await page.screenshot({
    path: "import-layout-center-group-form.png",
    fullPage: true,
  });
  await dialog.getByRole("button", { name: /Salvar/ }).click();
  await dialog.waitFor({ state: "hidden" });
  await active()
    .getByRole("row")
    .filter({ hasText: "Lojas Campinas" })
    .waitFor();
  const g = (await api(base + "/cost-center-groups"))[0];
  assert.deepEqual(g.member_ids, [a.id]);
  await menu("Transações", "Lançamentos");
  await active()
    .getByRole("button", { name: "Nova Receita", exact: true })
    .click();
  dialog = page.getByRole("dialog");
  await dialog
    .getByLabel("Descrição", { exact: true })
    .fill("Título do agrupamento");
  await dialog.getByLabel("Vencimento", { exact: true }).fill("2026-12-20");
  await dialog
    .getByLabel("Valor previsto (R$)", { exact: true })
    .fill("123,45");
  await dialog
    .getByLabel("Classificação", { exact: true })
    .fill("Receita Teste");
  await selectSingleOption(
    page.getByRole("option", { name: "Receita Teste", exact: true }),
  );
  await dialog
    .getByLabel("Subclassificação", { exact: true })
    .fill("Recebimento Teste");
  await selectSingleOption(
    page.getByRole("option", { name: "Recebimento Teste", exact: true }),
  );
  await dialog
    .getByLabel("Agrupamento de Centros de Custos", { exact: true })
    .fill("Lojas Campinas");
  await selectSingleOption(
    page.getByRole("option", { name: "Lojas Campinas", exact: true }),
  );
  await dialog.getByLabel("Centro de Custos", { exact: true }).click();
  await page
    .getByRole("option", { name: "Centro Campinas", exact: true })
    .waitFor();
  assert.equal(
    await page
      .getByRole("option", { name: "Centro Franquia", exact: true })
      .count(),
    0,
  );
  await page.keyboard.press("Escape");
  await page.screenshot({
    path: "import-layout-center-group-planning.png",
    fullPage: true,
  });
  await dialog
    .getByRole("button", { name: "Salvar Lançamento", exact: true })
    .click();
  await dialog.waitFor({ state: "hidden" });
  const entries = await api(base + "/planned-entries");
  assert.equal(entries.total, 1);
  const e = entries.rows[0];
  await api(base + "/planned-entries", {
    description: "Título legado com centro",
    due_on: "2026-12-21",
    direction: "CREDIT",
    expected_amount: "50.00",
    category_id: e.category_id,
    subcategory_id: e.subcategory_id,
    cost_center_id: a.id,
    request_key: crypto.randomUUID(),
  });
  assert.equal(e.cost_center_id, null);
  assert.equal(e.cost_center_group_id, g.id);
  await api(base + "/planned-entries/" + e.id + "/collection-diary", {
    expected_on: "2026-12-24",
    summary: "Previsão revista pelo cliente",
    expected_version: e.version,
    request_key: crypto.randomUUID(),
  });
  await menu("Cadastros", "Agrupamentos de Centros de Custos");
  await menu("Transações", "Lançamentos");
  await allPlanningPeriods(page);
  const row = active()
    .getByRole("row")
    .filter({ hasText: "Título do agrupamento" });
  await row.waitFor();
  await active()
    .getByRole("columnheader", { name: /Vencimento Revisado/ })
    .waitFor();
  await row.getByRole("cell", { name: "24/12/2026", exact: true }).waitFor();
  await row.getByRole("cell", { name: "20/12/2026", exact: true }).waitFor();
  const legacy = active()
    .getByRole("row")
    .filter({ hasText: "Título legado com centro" });
  await legacy.getByRole("button", { name: "Editar", exact: true }).click();
  dialog = page.getByRole("dialog");
  assert.equal(
    await dialog
      .getByLabel("Agrupamento de Centros de Custos", { exact: true })
      .inputValue(),
    "Lojas Campinas",
  );
  assert.equal(
    await dialog.getByLabel("Centro de Custos", { exact: true }).inputValue(),
    "Centro Campinas",
  );
  await page.screenshot({
    path: "import-layout-center-group-legacy.png",
    fullPage: true,
  });
  await dialog.getByRole("button", { name: "Cancelar", exact: true }).click();
  await dialog.waitFor({ state: "hidden" });
  await active()
    .getByRole("button", { name: "Mais Filtros", exact: true })
    .click();
  await active()
    .getByLabel("Agrupamento de Centros de Custos", { exact: true })
    .fill("Lojas Campinas");
  await selectSingleOption(
    page.getByRole("option", { name: "Lojas Campinas", exact: true }),
  );
  await row.waitFor();
  await active().getByLabel("Centro de Custos", { exact: true }).click();
  await page
    .getByRole("option", { name: "Centro Campinas", exact: true })
    .waitFor();
  assert.equal(
    await page
      .getByRole("option", { name: "Centro Franquia", exact: true })
      .count(),
    0,
  );
  await page.keyboard.press("Escape");
  await page.screenshot({
    path: "import-layout-center-group-filter.png",
    fullPage: true,
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({
    path: "import-layout-center-group-mobile.png",
    fullPage: true,
  });
  assert.deepEqual(errors, []);
  console.log(
    "Agrupamentos: cadastro, título somente no grupo, centros vinculados, filtro e Vencimento Revisado aprovados.",
  );
} catch (e) {
  await page.screenshot({
    path: "import-layout-center-group-error.png",
    fullPage: true,
  });
  throw e;
} finally {
  await browser.close();
}
