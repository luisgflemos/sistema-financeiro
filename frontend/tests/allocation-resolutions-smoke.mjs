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
  name: "Exceções de rateio sintéticas",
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
    file_name: "excecoes.csv",
    content: Buffer.from(
      "AGENCIA;0001;CONTA;123456\n;;;;\nData;Histórico;Documento;Valor (R$);Saldo (R$)\n02/01/2026;ORIGEM UM;01;-100,01;\n03/01/2026;ORIGEM DOIS;02;-20;\n10/01/2026;BASE ALFA;03;-100;\n10/01/2026;BASE BETA;04;-300;\n",
    ).toString("base64"),
  },
];
const inspected = await api(base + "/statements/preview", { files });
await api(base + "/statements/commit", { files, token: inspected.token });
for (const tx of (await api(base + "/transactions")).rows)
  await api(
    base + "/transactions/" + tx.id + "/identification",
    {
      category_id: category.id,
      subcategory_id: sub.id,
      cost_center_id: tx.raw_description.startsWith("ORIGEM")
        ? centers[0].id
        : tx.raw_description === "BASE ALFA"
          ? centers[1].id
          : centers[2].id,
    },
    "PUT",
  );
await api(base + "/allocation-rules", {
  name: "Base histórica sintética",
  source_center_id: centers[0].id,
  category_id: category.id,
  method: "BASIS",
  basis_kind: "EXPENSE",
  window: 3,
  targets: centers.slice(1).map((c) => ({ center_id: c.id })),
});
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
    .getByRole("button", { name: "Aplicar ao Histórico", exact: true })
    .click();
  const modal = page.getByRole("dialog", {
    name: "Aplicar Rateio ao Histórico",
    exact: true,
  });
  await modal
    .getByRole("button", { name: "Simular Distribuição", exact: true })
    .click();
  await modal.locator(".allocation-resolution-card").first().waitFor();
  assert.equal(await modal.locator(".allocation-resolution-card").count(), 2);
  assert.equal(
    await modal
      .getByRole("button", { name: "Confirmar Aplicação", exact: true })
      .isDisabled(),
    true,
  );
  await page.screenshot({
    path: "import-layout-allocation-resolutions.png",
    fullPage: true,
  });
  let card = modal
    .locator(".allocation-resolution-card")
    .filter({ hasText: "ORIGEM UM" });
  await card
    .getByRole("button", { name: "Usar Base Deste Mês", exact: true })
    .click();
  await modal
    .locator(".allocation-resolution-card")
    .filter({ hasText: "ORIGEM DOIS" })
    .waitFor();
  card = modal
    .locator(".allocation-resolution-card")
    .filter({ hasText: "ORIGEM DOIS" });
  await card
    .getByRole("button", { name: "Informar Percentuais", exact: true })
    .click();
  await card
    .getByLabel("Percentual da exceção para Loja Alfa", { exact: true })
    .fill("60");
  await card
    .getByLabel("Percentual da exceção para Loja Beta", { exact: true })
    .fill("40");
  await card
    .getByLabel("Motivo desta exceção", { exact: true })
    .fill("Exceção sintética para validar distribuição.");
  await card
    .getByRole("button", { name: "Usar Estes Percentuais", exact: true })
    .click();
  await modal
    .getByRole("button", { name: "Confirmar Aplicação", exact: true })
    .waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  await page.screenshot({
    path: "import-layout-allocation-resolutions-mobile.png",
    fullPage: true,
  });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await modal
    .getByRole("button", { name: "Confirmar Aplicação", exact: true })
    .click();
  await modal.waitFor({ state: "hidden" });
  const result = await api(base + "/allocation-rules");
  assert.equal(result.applications.length, 2);
  assert.deepEqual(
    result.applications.map((a) => a.snapshot.resolution.method).sort(),
    ["CURRENT_MONTH", "CUSTOM"],
  );
  assert.equal(result.rules[0].version, 1);
  console.log(
    "Exceções assistidas: prévia do mês, percentuais manuais, confirmação, auditoria e mobile OK",
  );
} finally {
  await browser.close();
}
