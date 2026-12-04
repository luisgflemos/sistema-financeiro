import { selectSingleOption } from "./filter-selection.mjs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chromium } from "playwright";
const host = "http://127.0.0.1:8000";
async function api(path, body) {
  const r = await fetch(
    host + path,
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
const org = await api("/organizations", {
  name: "Importação sintética de carteira",
});
const base = `/organizations/${org.id}`;
const category = await api(base + "/categories", {
  name: "Recebimento",
  kind: "REVENUE",
});
await api(base + "/subcategories", {
  name: "PIX Faturado",
  category_id: category.id,
});
await api(base + "/cost-centers", { name: "Franquia" });
await api(base + "/parties", {
  display_name: "Cliente sintético",
  type: "CUSTOMER",
});
const python = `import base64,io
from openpyxl import Workbook
from app.receivable_parser import HEADERS
w=Workbook();s=w.active;s.title='Visão Contas a Receber';s.append(HEADERS)
for i,status in enumerate(['Quitado','Perdido/Desconsiderado','Atrasado','Em aberto']):
 r=dict.fromkeys(HEADERS,'');r.update({'Nome do cliente':'Cliente sintético','Código de referência':str(i),'Data de competência':'01/01/2025','Data de vencimento':'15/01/2025','Data prevista':'16/01/2025','Descrição':'Título de carteira '+str(i),'Situação':status,'Valor original da parcela (R$)':150 if i==1 else 100,'Valor total recebido da parcela (R$)':100 if i==0 else 90 if i==1 else 0,'Valor da parcela em aberto (R$)':100 if i>1 else 0,'Data do último pagamento':'17/01/2025' if i<2 else ''});s.append([r[h] for h in HEADERS])
b=io.BytesIO();w.save(b);print(base64.b64encode(b.getvalue()).decode())`;
const encoded = execFileSync(
  "docker",
  ["compose", "exec", "-T", "api", "python", "-c", python],
  { encoding: "utf8" },
).trim();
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
  await nav.getByRole("button", { name: "Transações", exact: true }).click();
  await nav.getByRole("button", { name: "Lançamentos", exact: true }).click();
  await page
    .getByRole("button", { name: "Importar Carteira", exact: true })
    .click();
  let dialog = page.getByRole("dialog", {
    name: "Importar Carteira do Conta Azul",
    exact: true,
  });
  await dialog.locator('input[type="file"]').setInputFiles({
    name: "carteira-sintetica.xls",
    mimeType: "application/vnd.ms-excel",
    buffer: Buffer.from(encoded, "base64"),
  });
  await dialog
    .getByRole("button", { name: "Conferir Carteira", exact: true })
    .click();
  await dialog.getByText("4 títulos", { exact: true }).waitFor();
  assert.equal((await api(base + "/planned-entries")).total, 0);
  await page.screenshot({
    path: "import-layout-receivable-preview.png",
    fullPage: true,
  });
  await dialog
    .getByRole("button", { name: "Importar 4 títulos", exact: true })
    .click();
  dialog = page.getByRole("dialog", {
    name: "Conferência da Carteira Conta Azul",
    exact: true,
  });
  await dialog.getByText("4 títulos importados", { exact: true }).waitFor();
  await page.screenshot({
    path: "import-layout-receivable-reconciled.png",
    fullPage: true,
  });
  const result = await api(
    base + "/planned-entries?import_source=Conta%20Azul",
  );
  assert.equal(result.total, 4);
  assert.equal(result.totals.paid, "190.00");
  assert.equal(result.totals.receivable, "200.00");
  assert.equal((await api(base + "/transactions?state=all")).total, 0);
  await dialog
    .getByRole("button", { name: "Fechar", exact: true })
    .last()
    .click();
  await page.getByText("4 registros", { exact: true }).waitFor();
  assert.equal(
    (await page.locator(".planning-overview-total strong").innerText()).replace(
      /\s/g,
      "",
    ),
    "R$390,00",
  );
  await page
    .getByRole("combobox", { name: "Situação dos lançamentos", exact: true })
    .fill("Sem cancelados e perdas");
  await selectSingleOption(
    page.getByRole("option", { name: "Sem cancelados e perdas", exact: true }),
  );
  await page.getByText("3 registros", { exact: true }).waitFor();
  assert.equal(await page.locator(".planning-state-loss").count(), 0);
  const row = page
    .locator("tbody tr")
    .filter({ hasText: "Título de carteira 0" });
  await row.getByRole("button", { name: "Baixas", exact: true }).click();
  dialog = page.getByRole("dialog");
  await dialog
    .getByText(/Histórico sem nova movimentação financeira/)
    .waitFor();
  assert.equal(
    await dialog
      .getByRole("button", { name: "Desvincular movimento", exact: true })
      .count(),
    0,
  );
  await dialog.getByRole("button", { name: "Fechar", exact: true }).click();
  await page.getByRole("button", { name: "Mais Filtros", exact: true }).click();
  const origin = page.getByRole("combobox", {
    name: "Origem dos Títulos",
    exact: true,
  });
  assert.equal(await origin.inputValue(), "Conta Azul");
  await page.screenshot({
    path: "import-layout-receivable-filter.png",
    fullPage: true,
  });
  await page
    .getByRole("button", { name: "Conferir Conta Azul", exact: true })
    .click();
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  await page.screenshot({
    path: "import-layout-receivable-mobile.png",
    fullPage: true,
  });
  console.log(
    "Carteira externa: prévia, quatro situações, saldo, filtro, conferência e ausência de movimentos bancários aprovados.",
  );
} catch (error) {
  await page.screenshot({
    path: "import-layout-receivable-error.png",
    fullPage: true,
  });
  throw error;
} finally {
  await browser.close();
}
