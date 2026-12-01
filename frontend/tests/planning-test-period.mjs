export async function allPlanningPeriods(page) {
  await page.locator(".planning-period-trigger").click();
  await page
    .getByRole("dialog", { name: "Escolher período", exact: true })
    .getByRole("button", { name: "Todo o período", exact: true })
    .click();
}
