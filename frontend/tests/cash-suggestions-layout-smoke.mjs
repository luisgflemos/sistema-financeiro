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
const report = await api(
  base + "/cash-flow?as_of=2026-07-20&start=2026-07-20&end=2026-08-31",
);
const browser = await chromium.launch({ channel: "chrome" });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
try {
  await page.route(
    /\/api\/organizations\/[^/]+\/cash-flow(?:\?.*)?$/,
    (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(report),
      }),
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
    .getByRole("button", { name: "Fluxo de Caixa", exact: true })
    .click();
  await page.locator("details.cash-suggestions > summary").click();
  const table = page.locator(".cash-suggestion-table");
  await table.getByRole("button", { name: /Incluído no Fluxo/ }).waitFor();
  for (const name of ["Analítico", "Sintético"]) {
    await page.getByRole("button", { name, exact: true }).click();
    const july = table.getByRole("row").filter({ hasText: "jul." });
    await july.getByText("Fora do fluxo", { exact: true }).waitFor();
    await july.getByText("-R$ 500,00 sem nova data", { exact: true }).waitFor();
    await july
      .getByText("A data habitual já passou.", { exact: true })
      .waitFor();
    const august = table.getByRole("row").filter({ hasText: "ago." });
    assert.equal(await august.locator(".cash-date-pending").count(), 0);
    const cells = await july.locator("td").evaluateAll((cells) =>
      cells.map((c) => ({
        width: c.getBoundingClientRect().width,
        align: getComputedStyle(c).textAlign,
      })),
    );
    assert.ok(cells[1].width > cells[2].width * 2);
    assert.ok(cells.slice(2, 6).every((c) => c.align === "center"));
    await page.screenshot({
      path: "import-layout-suggestions-" + name + ".png",
      fullPage: true,
    });
  }
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  await page.screenshot({
    path: "import-layout-suggestions-mobile.png",
    fullPage: true,
  });
  console.log(
    "Sugestões: espaço para grupo, valores centralizados e motivo do valor fora do fluxo aprovados.",
  );
} finally {
  await browser.close();
}
