export type ComponentNode = {
  id: string;
  label: string;
  kind: string;
  children: ComponentNode[];
};
export function componentIds(node: ComponentNode): string[] {
  return [node.id, ...node.children.flatMap(componentIds)];
}
export function normalizeSelection(
  nodes: ComponentNode[],
  refs: string[],
): string[] {
  const chosen = new Set(refs);
  function visit(node: ComponentNode, covered: boolean) {
    if (covered) chosen.delete(node.id);
    node.children.forEach((child) =>
      visit(child, covered || chosen.has(node.id)),
    );
  }
  nodes.forEach((node) => visit(node, false));
  return [...chosen];
}
export function selectionState(
  node: ComponentNode,
  refs: string[],
  covered = false,
): { checked: boolean; mixed: boolean } {
  if (covered || refs.includes(node.id)) return { checked: true, mixed: false };
  const children = node.children.map((child) => selectionState(child, refs));
  const checked =
    children.length > 0 && children.every((child) => child.checked);
  return {
    checked,
    mixed: !checked && children.some((child) => child.checked || child.mixed),
  };
}
export function toggleComponent(
  nodes: ComponentNode[],
  refs: string[],
  id: string,
  checked: boolean,
): string[] {
  function pathTo(
    items: ComponentNode[],
    path: ComponentNode[] = [],
  ): ComponentNode[] | null {
    for (const node of items) {
      if (node.id === id) return [...path, node];
      const found = pathTo(node.children, [...path, node]);
      if (found) return found;
    }
    return null;
  }
  const path = pathTo(nodes);
  if (!path) return refs;
  const selected = new Set(normalizeSelection(nodes, refs));
  if (checked && path.slice(0, -1).some((parent) => selected.has(parent.id)))
    return [...selected];
  if (!checked) {
    for (const parent of path.slice(0, -1)) {
      if (selected.delete(parent.id))
        parent.children.forEach((child) => selected.add(child.id));
    }
  }
  componentIds(path[path.length - 1]).forEach((value) =>
    selected.delete(value),
  );
  if (checked) selected.add(id);
  return normalizeSelection(nodes, [...selected]);
}
