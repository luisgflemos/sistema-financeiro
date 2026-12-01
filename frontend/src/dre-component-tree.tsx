import { useState } from "react";
import { ChevronDown, ChevronRight, Layers, Sigma } from "lucide-react";
import {
  normalizeSelection,
  selectionState,
  toggleComponent,
  type ComponentNode,
} from "./dre-selection";

export function DreComponentTree({
  nodes,
  refs,
  onChange,
  search,
  rows,
}: {
  nodes: ComponentNode[];
  refs: string[];
  onChange: (refs: string[]) => void;
  search: string;
  rows: boolean;
}) {
  const [expanded, setExpanded] = useState(new Set<string>());
  const query = search.trim().toLocaleLowerCase();
  const matches = (node: ComponentNode): boolean =>
    node.label.toLocaleLowerCase().includes(query) ||
    node.children.some(matches);
  function render(
    node: ComponentNode,
    depth = 0,
    covered = false,
    parentMatched = false,
  ) {
    if (query && !parentMatched && !matches(node)) return null;
    const selfMatched =
      !!query && node.label.toLocaleLowerCase().includes(query);
    const state = selectionState(node, refs, covered);
    const opened = expanded.has(node.id) || !!query;
    const total = node.kind === "total";
    return (
      <li
        key={node.id}
        className={
          "dre-component-node " +
          (total ? "is-total" : depth === 0 ? "is-parent" : "is-child")
        }
      >
        <div className="dre-component-row">
          {node.children.length ? (
            <button
              type="button"
              className="dre-component-expand"
              aria-expanded={opened}
              aria-label={`${opened ? "Recolher" : "Expandir"} componentes de ${node.label}`}
              onClick={() =>
                setExpanded((old) => {
                  const next = new Set(old);
                  if (next.has(node.id)) next.delete(node.id);
                  else next.add(node.id);
                  return next;
                })
              }
            >
              {opened ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
            </button>
          ) : (
            <span className="dre-component-spacer" />
          )}
          <label>
            <input
              type="checkbox"
              checked={state.checked}
              aria-checked={state.mixed ? "mixed" : state.checked}
              ref={(input) => {
                if (input) input.indeterminate = state.mixed;
              }}
              onChange={(event) =>
                onChange(
                  toggleComponent(nodes, refs, node.id, event.target.checked),
                )
              }
            />
            {total ? (
              <Sigma size={15} aria-hidden="true" />
            ) : depth === 0 ? (
              <Layers size={15} aria-hidden="true" />
            ) : null}
            <span>{node.label}</span>
          </label>
          {total ? (
            <small className="dre-component-tag">Totalização anterior</small>
          ) : depth === 0 && node.children.length ? (
            <small
              className={
                state.mixed
                  ? "dre-component-tag is-partial"
                  : "dre-component-tag"
              }
            >
              {state.mixed
                ? "Seleção parcial"
                : state.checked
                  ? "Tudo selecionado"
                  : rows
                    ? "Classificação"
                    : "Grupo"}
            </small>
          ) : null}
        </div>
        {opened && node.children.length > 0 && (
          <ul aria-label={`Componentes de ${node.label}`}>
            {node.children.map((child) =>
              render(
                child,
                depth + 1,
                covered || refs.includes(node.id),
                parentMatched || selfMatched,
              ),
            )}
          </ul>
        )}
      </li>
    );
  }
  return (
    <div className="dre-component-selector">
      <div className="dre-component-legend">
        <span>{rows ? "Classificação" : "Grupo"}</span>
        <span>Subclasses / detalhes</span>
        <span>Totalização anterior</span>
      </div>
      <div className="dre-component-tree">
        <ul aria-label="Componentes da totalização">
          {nodes.map((node) => render(node))}
        </ul>
        {!nodes.some(matches) && <p>Nenhum componente encontrado.</p>}
      </div>
      <small className="dre-component-summary">
        {normalizeSelection(nodes, refs).length} componente(s) selecionado(s).
        Marcar o grupo inclui todos os itens abaixo dele.
      </small>
    </div>
  );
}
