import assert from "node:assert/strict";
import { chromium } from "playwright";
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
const org = await api("/organizations", {
  name: "Memória e comandos sintéticos",
});
const base = "/organizations/" + org.id;
const category = await api(base + "/categories", {
  name: "Despesas Sintéticas",
  kind: "EXPENSE",
});
const sub = await api(base + "/subcategories", {
  name: "Serviço Sintético",
  category_id: category.id,
});
const a = await api(base + "/cost-centers", { name: "Unidade A" });
const b = await api(base + "/cost-centers", { name: "Unidade B" });
const rules = [
  {
    title: "Terminação sintética 1 e 2",
    explanation: "Terminações inteiras identificam a unidade A.",
    kind: "RULE",
    criteria: {
      direction: "DEBIT",
      integer_only: true,
      amount_endings: [1, 2],
      description_any: ["SERVICO SINTETICO"],
    },
    suggestion: {
      category_id: category.id,
      subcategory_id: sub.id,
      cost_center_id: a.id,
    },
  },
  {
    title: "Terminação sintética 3",
    explanation: "Terminação inteira identifica a unidade B.",
    kind: "RULE",
    criteria: {
      direction: "DEBIT",
      integer_only: true,
      amount_endings: [3],
      description_any: ["SERVICO SINTETICO"],
    },
    suggestion: {
      category_id: category.id,
      subcategory_id: sub.id,
      cost_center_id: b.id,
    },
  },
];
let action = {
  kind: "TEACH",
  title: "Guardar 2 ensinamentos",
  request_key: crypto.randomUUID(),
  payload: { teachings: rules },
};
const browser = await chromium.launch({ channel: "chrome" });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
const chatRequests = [];
try {
  // Apenas a interpretação do modelo é simulada. Prévia, confirmação, auditoria e gravação usam a API real.
  await page.route("**/api" + base + "/assistant/chat", (route) => {
    const submitted = route.request().postDataJSON();
    chatRequests.push(submitted);
    if (
      submitted.messages.at(-1).content ===
      "O nome aparece abreviado ou completo?"
    )
      return route.fulfill({
        json: {
          answer:
            "No recorte sintético, 40 de 41 registros têm o texto principal. Há uma exceção para revisar.",
          action_proposal: null,
          proposal_state: "keep",
          cash_proposal: null,
          history_evidence: [
            {
              label: "Variações de descrição sintéticas",
              matched_records: 41,
              matched_bank_movements: 41,
              first_date: "2026-01-01",
              last_date: "2026-11-25",
              filters: { category: "Receita sintética" },
              groups: [
                {
                  label: "PAGADOR SINTETICO ABREVIADO",
                  records: 40,
                  amount: "4000.00",
                },
                {
                  label: "OUTRA DESCRICAO SINTETICA",
                  records: 1,
                  amount: "100.00",
                },
              ],
              omitted_records: 0,
            },
          ],
        },
      });
    return route.fulfill({
      json: {
        answer: "Confira a proposta sintética. Nada foi gravado.",
        action_proposal: action,
        cash_proposal: null,
      },
    });
  });
  await page.goto("http://127.0.0.1:5173");
  await page.evaluate(
    (id) => localStorage.setItem("autovisao.organization", id),
    org.id,
  );
  await page.reload();
  await page
    .getByRole("button", {
      name: "Conversar com Assistente Finare",
      exact: true,
    })
    .click();
  let chat = page.getByRole("region", {
    name: "Conversa com Assistente Finare",
    exact: true,
  });
  await chat
    .getByLabel("Sua mensagem", { exact: true })
    .fill("Aprenda as terminações sintéticas.");
  await chat.getByRole("button", { name: "Enviar", exact: true }).click();
  await chat
    .getByRole("button", { name: "Guardar 2 ensinamentos", exact: true })
    .waitFor();
  assert.equal((await api(base + "/assistant/knowledge")).rows.length, 0);
  await chat
    .getByLabel("Sua mensagem", { exact: true })
    .fill("O nome aparece abreviado ou completo?");
  await chat.getByRole("button", { name: "Enviar", exact: true }).click();
  await chat
    .getByText(
      "No recorte sintético, 40 de 41 registros têm o texto principal. Há uma exceção para revisar.",
      { exact: true },
    )
    .waitFor();
  await chat
    .getByRole("button", { name: "Guardar 2 ensinamentos", exact: true })
    .waitFor();
  assert.equal(chatRequests.at(-1).draft_context.kind, "TEACH");
  assert.ok(
    chatRequests.at(-1).messages.every((m) => !Object.hasOwn(m, "evidence")),
  );
  await chat
    .getByText("Histórico consultado · 41 registros", { exact: true })
    .click();
  await chat
    .getByRole("cell", { name: "OUTRA DESCRICAO SINTETICA", exact: true })
    .waitFor();
  await page.screenshot({
    path: "import-layout-fin-dialogue-evidence.png",
    fullPage: true,
  });

  await chat
    .getByRole("button", { name: "Guardar 2 ensinamentos", exact: true })
    .click();
  let dialog = page.getByRole("dialog");
  await dialog
    .getByRole("button", { name: "Confirmar ensinamento", exact: true })
    .waitFor();
  assert.match(await dialog.innerText(), /Último dígito dos reais: 1, 2/);
  assert.match(await dialog.innerText(), /Unidade B/);
  assert.equal((await api(base + "/assistant/knowledge")).rows.length, 0);
  await page.screenshot({
    path: "import-layout-fin-teaching-preview.png",
    fullPage: true,
  });
  await dialog
    .getByRole("button", { name: "Ajustar pelo chat", exact: true })
    .click();
  await chat
    .getByLabel("Sua mensagem", { exact: true })
    .fill("Revise a proposta sintética mantendo as duas regras.");
  await chat.getByRole("button", { name: "Enviar", exact: true }).click();
  await chat
    .getByRole("button", { name: "Guardar 2 ensinamentos", exact: true })
    .waitFor();
  assert.equal(chatRequests.at(-1).draft_context.kind, "TEACH");
  assert.equal(chatRequests.at(-1).draft_context.payload.teachings.length, 2);
  await chat
    .getByRole("button", { name: "Guardar 2 ensinamentos", exact: true })
    .click();
  dialog = page.getByRole("dialog");
  await dialog
    .getByRole("button", { name: "Confirmar ensinamento", exact: true })
    .waitFor();
  await dialog
    .getByRole("button", { name: "Confirmar ensinamento", exact: true })
    .click();
  await chat.getByText(/Ensinamento confirmado e guardado/).waitFor();
  assert.equal((await api(base + "/assistant/knowledge")).rows.length, 2);
  await chat.getByRole("button", { name: "Ensinamentos", exact: true }).click();
  dialog = page.getByRole("dialog");
  await dialog
    .getByText("Terminação sintética 1 e 2", { exact: true })
    .waitFor();
  const first = dialog.locator(".fin-knowledge > section").first();
  await first.getByRole("button", { name: "Desativar", exact: true }).click();
  assert.equal(
    (await api(base + "/assistant/knowledge")).rows[0].enabled,
    true,
  );
  await first
    .getByRole("button", { name: "Confirmar desativação", exact: true })
    .click();
  await first.getByText(/Desativado/).waitFor();
  assert.equal(
    (await api(base + "/assistant/knowledge")).rows[0].enabled,
    false,
  );
  await page.screenshot({
    path: "import-layout-fin-knowledge.png",
    fullPage: true,
  });
  await dialog.getByRole("button", { name: "Fechar", exact: true }).click();
  const entry = {
    description: "Recorrência sintética",
    due_on: "2027-01-31",
    direction: "DEBIT",
    expected_amount: "500.00",
    frequency: "MONTHLY",
    occurrences: 4,
    category_id: category.id,
    subcategory_id: sub.id,
    cost_center_id: a.id,
    request_key: crypto.randomUUID(),
  };
  action = {
    kind: "CREATE_ENTRIES",
    title: "Revisar lançamentos",
    request_key: entry.request_key,
    payload: entry,
  };
  await chat
    .getByLabel("Sua mensagem", { exact: true })
    .fill("Crie a recorrência sintética de quatro meses.");
  await chat.getByRole("button", { name: "Enviar", exact: true }).click();
  await chat
    .getByRole("button", { name: "Revisar lançamentos", exact: true })
    .click();
  dialog = page.getByRole("dialog");
  await dialog
    .getByRole("button", { name: "Confirmar lançamentos", exact: true })
    .waitFor();
  assert.match(await dialog.innerText(), /28\/02\/2027/);
  assert.match(await dialog.innerText(), /-R\$\s+2.000,00/);
  assert.equal((await api(base + "/planned-entries")).total, 0);
  await page.screenshot({
    path: "import-layout-fin-entry-preview.png",
    fullPage: true,
  });
  await dialog
    .getByRole("button", { name: "Confirmar lançamentos", exact: true })
    .click();
  await chat
    .getByText(/4 lançamento\(s\) previsto\(s\) gravado\(s\)/)
    .waitFor();
  assert.equal((await api(base + "/planned-entries")).total, 4);
  await chat.getByRole("button", { name: "Ensinamentos", exact: true }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  await page.screenshot({
    path: "import-layout-fin-knowledge-mobile.png",
    fullPage: true,
  });
  console.log(
    "Fin: ensino pelo chat, confirmação explícita, memória, desativação e recorrência pela API real aprovados.",
  );
} catch (error) {
  await page.screenshot({
    path: "import-layout-fin-learning-error.png",
    fullPage: true,
  });
  throw error;
} finally {
  await browser.close();
}
