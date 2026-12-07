export async function allPlanningPeriods(page) {
  await page.locator(".planning-period-trigger:visible").click();
  await page
    .getByRole("dialog", { name: "Escolher período", exact: true })
    .getByRole("button", { name: "Todo Período", exact: true })
    .click();
}
