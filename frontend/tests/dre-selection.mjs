import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import ts from "typescript";
const source = await readFile(
  new URL("../src/dre-selection.ts", import.meta.url),
  "utf8",
);
const compiled = ts.transpileModule(source, {
  compilerOptions: {
    module: ts.ModuleKind.ESNext,
    target: ts.ScriptTarget.ES2022,
  },
}).outputText;
const { toggleComponent, selectionState, normalizeSelection } = await import(
  "data:text/javascript;base64," + Buffer.from(compiled).toString("base64")
);
const leaf = (id) => ({ id, label: id, kind: "member", children: [] });
const parent = {
  id: "receita",
  label: "Recebimento",
  kind: "member",
  children: [leaf("pix"), leaf("boleto"), leaf("sem-sub")],
};
const previous = {
  id: "net",
  label: "Total anterior",
  kind: "total",
  children: [],
};
const nodes = [parent, previous];
assert.deepEqual(toggleComponent(nodes, [], "receita", true), ["receita"]);
assert.deepEqual(selectionState(parent, ["receita"]), {
  checked: true,
  mixed: false,
});
assert.deepEqual(selectionState(parent, ["pix"]), {
  checked: false,
  mixed: true,
});
assert.deepEqual(
  new Set(toggleComponent(nodes, ["receita", "net"], "pix", false)),
  new Set(["boleto", "sem-sub", "net"]),
);
assert.deepEqual(toggleComponent(nodes, ["pix", "boleto"], "receita", true), [
  "receita",
]);
assert.deepEqual(toggleComponent(nodes, ["receita"], "receita", false), []);
assert.deepEqual(
  normalizeSelection(nodes, ["receita", "pix", "boleto", "net", "net"]),
  ["receita", "net"],
);
assert.deepEqual(selectionState(parent, ["pix", "boleto", "sem-sub"]), {
  checked: true,
  mixed: false,
});
const nested = {
  id: "root",
  label: "Root",
  kind: "member",
  children: [parent, leaf("other")],
};
assert.deepEqual(
  new Set(toggleComponent([nested], ["root"], "pix", false)),
  new Set(["other", "boleto", "sem-sub"]),
);
assert.deepEqual(toggleComponent(nodes, ["receita"], "pix", true), ["receita"]);
console.log(
  "Hierarchical DRE selection: whole groups, partial selection, nested exceptions and deduplication passed",
);
