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
const org = await api("/organizations", { name: "Desfazimento sintético" });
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
  name: "Receita sintética",
  kind: "REVENUE",
});
const sub = await api(base + "/subcategories", {
  name: "Subclasse sintética",
  category_id: category.id,
});
const center = await api(base + "/cost-centers", { name: "Centro sintético" });
const content =
  "AGENCIA;0001;CONTA;123456\n;;;;\nData;Histórico;Documento;Valor (R$);Saldo (R$)\n" +
  [1, 2, 3]
    .map(
      (i) =>
        `02/01/2026;RECEBIMENTO SINTETICO ${i};${i};100;${(4 - i) * 100}\n`,
    )
    .join("");
const files = [
  {
    file_name: "desfazer-sintetico.csv",
    content: Buffer.from(content).toString("base64"),
  },
];
const preview = await api(base + "/statements/preview", { files });
await api(base + "/statements/commit", { files, token: preview.token });
const rows = (await api(base + "/transactions")).rows;
for (const row of rows.slice(0, 2))
  await api(
    base + "/transactions/" + row.id + "/identification",
    {
      category_id: category.id,
      subcategory_id: sub.id,
      cost_center_id: center.id,
      movement_kind: "NORMAL",
      expected_version: 0,
    },
    "PUT",
  );
const browser = await chromium.launch({ channel: "chrome" });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
try {
  await page.goto("http://127.0.0.1:5173");
  await page.evaluate(
    (id) => localStorage.setItem("autovisao.organization", id),
    org.id,
  );
  await page.reload();
  const nav = page.getByRole("navigation");
  await nav.getByRole("button", { name: "Transações", exact: true }).click();
  await nav
    .getByRole("button", { name: "Importar Extrato", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Desfazer classificações", exact: true })
    .click();
  let dialog = page.getByRole("dialog", {
    name: "Desfazer Classificações",
    exact: true,
  });
  await dialog.getByRole("checkbox").first().waitFor();
  assert.equal(await dialog.getByRole("checkbox").count(), 2);
  await dialog.getByRole("checkbox").nth(0).check();
  await dialog.getByRole("checkbox").nth(1).check();
  await page.screenshot({
    path: "import-layout-identification-undo.png",
    fullPage: true,
  });
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollWidth > innerWidth,
    ),
    false,
  );
  await page.screenshot({
    path: "import-layout-identification-undo-mobile.png",
    fullPage: true,
  });
  await dialog
    .getByRole("button", { name: "Desfazer 2 selecionada(s)", exact: true })
    .click();
  await dialog
    .getByRole("button", { name: "Confirmar desfazimento", exact: true })
    .click();
  await dialog.waitFor({ state: "hidden" });
  assert.equal((await api(base + "/transactions?state=identified")).total, 0);
  assert.equal((await api(base + "/transactions?state=pending")).total, 3);
  await page
    .getByRole("button", { name: "Desfazer classificações", exact: true })
    .click();
  dialog = page.getByRole("dialog", {
    name: "Desfazer Classificações",
    exact: true,
  });
  await dialog.getByRole("checkbox").first().waitFor();
  assert.equal(
    await dialog
      .getByRole("checkbox")
      .evaluateAll((nodes) => nodes.every((n) => n.disabled)),
    true,
  );
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
