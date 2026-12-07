import { selectSingleOption } from "./filter-selection.mjs";
import assert from "node:assert/strict";
import { chromium } from "playwright";

async function api(path, body) {
  const response = await fetch(
    "http://127.0.0.1:8000" + path,
    body
      ? {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }
      : undefined,
  );
  assert.ok(response.ok, await response.clone().text());
  return response.json();
}
const org = await api("/organizations", {
  name: "Mapeamento de extratos sintéticos",
});
const base = "/organizations/" + org.id;
await api(base + "/bank-accounts", {
  label: "Conta sintética mapeada",
  bank_code: "001",
  branch: "9999",
  account_number: "1234",
  account_digit: "5",
  currency: "BRL",
  active: true,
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
  await page
    .getByRole("navigation")
    .getByRole("button", { name: "Transações", exact: true })
    .click();
  await page
    .getByRole("navigation")
    .getByRole("button", { name: "Importar Extrato", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Importar Extratos", exact: true })
    .click();
  let checks = 0;
  page.on("request", (request) => {
    if (request.url().endsWith("/statements/preview")) checks++;
  });
  await page.getByLabel("Arquivos de extrato", { exact: true }).setInputFiles({
    name: "outro-banco.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(
      "Data;Descrição;Documento;Valor;Saldo\n02/01/2026;ENTRADA SINTETICA;001;100,00;150,00\n03/01/2026;SAIDA SINTETICA;002;-30,00;120,00\n",
    ),
  });
  const mapper = page.getByRole("region", {
    name: "Mapear colunas do extrato",
  });
  await mapper.waitFor();
  await mapper.getByLabel("Conta bancária", { exact: true }).click();
  await selectSingleOption(
    page.getByRole("option", { name: /Conta sintética mapeada/ }),
  );
  await page.getByRole("listbox").waitFor({ state: "hidden" });
  await page
    .getByRole("button", { name: "Conferir dados mapeados", exact: true })
    .waitFor({ state: "visible" });
  await page.screenshot({
    path: "import-layout-statement-mapping-desktop.png",
    fullPage: true,
  });
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  await page.screenshot({
    path: "import-layout-statement-mapping-mobile.png",
    fullPage: true,
  });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page
    .getByRole("button", { name: "Conferir dados mapeados", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Verificar duplicidades", exact: true })
    .waitFor();
  assert.equal(checks, 0);
  await page.getByRole("checkbox", { name: /^02\/01\/2026/ }).uncheck();
  await page
    .getByRole("button", { name: "Verificar duplicidades", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Importar e identificar", exact: true })
    .click();
  await page.getByText("SAIDA SINTETICA", { exact: true }).waitFor();
  assert.equal((await api(base + "/transactions?state=all")).total, 1);
  console.log(
    "Mapeamento multibanco, datas antes de duplicidades e layout responsivo: OK",
  );
} finally {
  await browser.close();
}
