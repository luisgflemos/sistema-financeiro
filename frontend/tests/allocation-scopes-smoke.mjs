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
const org = await api("/organizations", {
  name: "Seleções de rateio sintéticas",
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
const centers = [];
for (const name of ["Origem Alfa", "Origem Beta"])
  centers.push(await api(base + "/cost-centers", { name }));
const cats = [];
for (const name of ["Conta Alfa", "Conta Beta", "Conta Sem Relação"])
  cats.push(await api(base + "/categories", { name, kind: "EXPENSE" }));
const subs = [];
for (const [name, category_id] of [
  ["Detalhe Um", cats[0].id],
  ["Detalhe Dois", cats[0].id],
  ["Detalhe Três", cats[1].id],
  ["Detalhe de Outra Origem", cats[0].id],
])
  subs.push(await api(base + "/subcategories", { name, category_id }));
const files = [
  {
    file_name: "escopos.csv",
    content: Buffer.from(
      "AGENCIA;0001;CONTA;123456\n;;;;\nData;Histórico;Documento;Valor (R$)\n02/01/2026;A;A;-1\n02/01/2026;B;B;-2\n02/01/2026;C;C;-3\n02/01/2026;D;D;-4\n",
    ).toString("base64"),
  },
];
const pre = await api(base + "/statements/preview", { files });
await api(base + "/statements/commit", { files, token: pre.token });
for (const tx of (await api(base + "/transactions")).rows) {
  const i = "ABCD".indexOf(tx.raw_description);
  await api(
    base + "/transactions/" + tx.id + "/identification",
    {
      category_id: cats[i === 2 ? 1 : 0].id,
      subcategory_id: subs[i].id,
      cost_center_id: centers[i === 3 ? 1 : 0].id,
    },
    "PUT",
  );
}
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
  await nav.getByRole("button", { name: "Gerencial", exact: true }).click();
  await nav
    .getByRole("button", { name: "Critérios de Rateio", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Novo Critério", exact: true })
    .click();
  let modal = page.getByRole("dialog", {
    name: "Novo Critério de Rateio",
    exact: true,
  });
  async function origin(value) {
    await modal
      .getByLabel("Centro de Custos de Origem", { exact: true })
      .click();
    await selectSingleOption(
      modal.getByRole("option", { name: value, exact: true }),
    );
  }
  await origin("Origem Alfa");
  const classes = modal.getByRole("region", {
    name: "Classificações da origem",
    exact: true,
  });
  const children = modal.getByRole("region", {
    name: "Subclassificações da origem",
    exact: true,
  });
  assert.equal(await classes.getByRole("checkbox").count(), 2);
  assert.equal(
    await classes.getByText("Conta Sem Relação", { exact: true }).count(),
    0,
  );
  await classes
    .getByRole("button", { name: "Selecionar Todas", exact: true })
    .click();
  assert.equal(await children.getByRole("checkbox").count(), 3);
  assert.equal(
    await children
      .getByText("Detalhe de Outra Origem", { exact: true })
      .count(),
    0,
  );
  await children
    .getByRole("button", { name: "Limpar Seleção", exact: true })
    .click();
  await children
    .getByRole("button", { name: "Selecionar Todas", exact: true })
    .click();
  await children
    .getByRole("checkbox", { name: "Detalhe Dois · Conta Alfa", exact: true })
    .uncheck();
  await modal
    .getByLabel("Nome do critério", { exact: true })
    .fill("Várias Contas");
  await modal
    .getByRole("checkbox", { name: "Origem Beta", exact: true })
    .check();
  await page.screenshot({
    path: "import-layout-allocation-scopes-desktop.png",
    fullPage: true,
  });
  await modal
    .getByRole("button", { name: "Salvar Critério", exact: true })
    .click();
  await modal.waitFor({ state: "hidden" });
  const saved = (await api(base + "/allocation-rules")).rules;
  assert.equal(saved.length, 1);
  assert.deepEqual(saved[0].config.scopes, [
    { category_id: cats[0].id, subcategory_id: subs[0].id },
    { category_id: cats[1].id, subcategory_id: null },
  ]);
  await page
    .getByRole("button", { name: "Editar Várias Contas", exact: true })
    .click();
  modal = page.getByRole("dialog", {
    name: "Editar Critério de Rateio",
    exact: true,
  });
  await origin("Origem Beta");
  const changed = modal.getByRole("region", {
    name: "Classificações da origem",
    exact: true,
  });
  assert.equal(await changed.getByRole("checkbox").count(), 1);
  assert.equal(
    await changed
      .getByRole("checkbox", { name: "Conta Alfa", exact: true })
      .isChecked(),
    false,
  );
  assert.equal(
    await modal
      .getByRole("region", { name: "Subclassificações da origem", exact: true })
      .getByRole("checkbox")
      .count(),
    0,
  );
  console.log(
    "Classificações e subclasses por origem, seleção múltipla/todas e limpeza ao trocar origem: OK",
  );
} finally {
  await browser.close();
}
