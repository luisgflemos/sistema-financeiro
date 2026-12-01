export async function selectPeriod(page, start, end, label = "Período") {
  const picker = page.getByRole("group", { name: label, exact: true });
  await picker.locator(".planning-period-trigger").click();
  const popup = page.getByRole("dialog", {
    name: "Escolher período",
    exact: true,
  });
  await popup.getByLabel("De", { exact: true }).fill(start);
  await popup.getByLabel("Até", { exact: true }).fill(end);
  await popup
    .getByRole("button", { name: "Aplicar Período", exact: true })
    .click();
  await popup.waitFor({ state: "hidden" });
}
