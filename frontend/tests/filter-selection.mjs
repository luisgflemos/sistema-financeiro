// Existing single-choice regression scenarios now use the explicit filter Apply step.
// Form controls keep their original selection behavior.
export async function selectSingleOption(option) {
  await option.waitFor({ state: "visible" });
  const popup = option.locator(
    'xpath=ancestor::*[contains(concat(" ", normalize-space(@class), " "), " multi-filter-popup ")]',
  );
  if (await popup.count()) {
    const all = (await option.getAttribute("data-filter-all")) === "true";
    if (all)
      await popup
        .getByRole("button", { name: "Selecionar todos", exact: true })
        .click();
    else {
      await popup
        .getByRole("button", { name: "Limpar seleção", exact: true })
        .click();
      await option.click();
    }
    await popup.getByRole("button", { name: "Aplicar", exact: true }).click();
  } else await option.click();
}
