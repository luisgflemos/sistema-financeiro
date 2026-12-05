import assert from "node:assert/strict";
export async function checkHeaderTooltip(page, scope, name) {
  const button = scope.getByRole("button", { name, exact: true });
  await button.hover();
  const help = button.locator("..").getByRole("tooltip");
  await help.waitFor();
  const rect = await help.boundingBox();
  const viewport = page.viewportSize();
  assert.ok(
    rect.x >= 0 &&
      rect.y >= 0 &&
      rect.x + rect.width <= viewport.width &&
      rect.y + rect.height <= viewport.height,
    "Ajuda do cabeçalho deve permanecer inteira na área visível",
  );
}
