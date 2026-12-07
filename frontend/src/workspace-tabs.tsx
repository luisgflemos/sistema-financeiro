import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Plus, X, ExternalLink } from "lucide-react";
import { catalogs, type CatalogId } from "./catalogs";
import "./workspace-tabs.css";

export type WorkspaceRoute =
  | CatalogId
  | "import"
  | "history"
  | "planning"
  | "balances"
  | "cash-flow"
  | "financial-monitor"
  | "dre"
  | "allocation-rules";
export const workspaceRoutes: { value: WorkspaceRoute; label: string }[] = [
  { value: "history", label: "Histórico" },
  { value: "import", label: "Importar Extrato" },
  { value: "planning", label: "Lançamentos" },
  { value: "balances", label: "Extrato Bancário" },
  { value: "financial-monitor", label: "Acompanhamento Financeiro" },
  { value: "cash-flow", label: "Fluxo de Caixa" },
  { value: "dre", label: "DRE" },
  { value: "allocation-rules", label: "Critérios de Rateio" },
  ...Object.entries(catalogs)
    .filter(([key]) => key !== "subcategories")
    .map(([value, c]) => ({ value: value as WorkspaceRoute, label: c.label })),
];
export const routeLabel = (route: WorkspaceRoute) =>
  workspaceRoutes.find((r) => r.value === route)?.label ??
  catalogs[route as CatalogId]?.label ??
  route;
export type WorkspaceSeed = {
  accountId?: string;
  statementId?: string;
  state?: string;
};
export type WorkspaceRecord = {
  parentId?: string;
  kind: "movement" | "planned";
  id: string;
  label: string;
  data: unknown;
  mode?: "import" | "history";
};
export type WorkspaceTab = {
  seed?: WorkspaceSeed;
  id: string;
  route: WorkspaceRoute;
  record?: WorkspaceRecord;
};
type Signal = { dirty: boolean; busy: boolean };
type Manager = {
  tabs: WorkspaceTab[];
  activeId: string;
  active: WorkspaceTab;
  signals: Record<string, Record<string, Signal>>;
  navigate: (
    route: WorkspaceRoute,
    newTab?: boolean,
    seed?: WorkspaceSeed,
  ) => void;
  openRecord: (record: WorkspaceRecord) => void;
  activate: (id: string) => void;
  close: (id: string) => void;
  guardAll: () => boolean;
  reset: () => void;
  signal: (tab: string, source: string, value: Signal | null) => void;
};
const WorkspaceContext = createContext<Manager | null>(null);
const PaneContext = createContext<{
  id: string;
  active: boolean;
  record?: WorkspaceRecord;
} | null>(null);
export const WorkspaceProvider = WorkspaceContext.Provider;
export const useWorkspace = () => useContext(WorkspaceContext);
export const useWorkspacePane = () => useContext(PaneContext);
export const useWorkspaceActive = () => useContext(PaneContext)?.active ?? true;
export const tabTitle = (tab: WorkspaceTab) =>
  tab.record?.label ?? routeLabel(tab.route);
const initial = (): WorkspaceTab => ({ id: "main", route: "bank-accounts" });
export function useWorkspaceManager(): Manager {
  const [state, setState] = useState(() => ({
    tabs: [initial()],
    activeId: "main",
  }));
  const [signals, setSignals] = useState<
    Record<string, Record<string, Signal>>
  >({});
  const stateRef = useRef(state),
    signalsRef = useRef(signals);
  stateRef.current = state;
  signalsRef.current = signals;
  const flags = useCallback(
    (id: string) => Object.values(signalsRef.current[id] ?? {}),
    [],
  );
  const guard = useCallback(
    (ids: string[]) => {
      if (ids.some((id) => flags(id).some((s) => s.busy))) {
        window.alert(
          "Há uma operação em andamento nesta aba. Aguarde a conclusão antes de fechá-la.",
        );
        return false;
      }
      return (
        !ids.some((id) => flags(id).some((s) => s.dirty)) ||
        window.confirm(
          "Há alterações não salvas. Deseja descartar essas alterações e fechar?",
        )
      );
    },
    [flags],
  );
  const activate = useCallback(
    (id: string) =>
      setState((old) =>
        old.tabs.some((t) => t.id === id) ? { ...old, activeId: id } : old,
      ),
    [],
  );
  const navigate = useCallback(
    (route: WorkspaceRoute, newTab = false, seed?: WorkspaceSeed) => {
      const old = stateRef.current;
      const current = old.tabs.find((t) => t.id === old.activeId)!;
      if (!newTab && current.route === route && !current.record) return;
      // A navegação nunca descarta um formulário em andamento.
      if (newTab || flags(current.id).some((s) => s.dirty || s.busy)) {
        const tab = { id: crypto.randomUUID(), route, seed };
        setState((prev) => ({ tabs: [...prev.tabs, tab], activeId: tab.id }));
      } else
        setState((prev) => ({
          ...prev,
          tabs: prev.tabs.map((t) =>
            t.id === prev.activeId ? { id: t.id, route, seed } : t,
          ),
        }));
    },
    [flags],
  );
  const openRecord = useCallback(
    (record: WorkspaceRecord) => {
      const existing = stateRef.current.tabs.find(
        (t) => t.record?.kind === record.kind && t.record.id === record.id,
      );
      if (existing) {
        activate(existing.id);
        return;
      }
      const tab: WorkspaceTab = {
        id: crypto.randomUUID(),
        route:
          record.kind === "movement" ? (record.mode ?? "history") : "planning",
        record: {
          ...record,
          parentId: record.parentId ?? stateRef.current.activeId,
        },
      };
      setState((prev) => ({ tabs: [...prev.tabs, tab], activeId: tab.id }));
    },
    [activate],
  );
  const close = useCallback(
    (id: string) => {
      if (!guard([id])) return;
      setState((old) => {
        const index = old.tabs.findIndex((t) => t.id === id);
        const tabs = old.tabs.filter((t) => t.id !== id);
        if (!tabs.length) {
          const tab = { ...initial(), id: crypto.randomUUID() };
          return { tabs: [tab], activeId: tab.id };
        }
        return {
          tabs,
          activeId:
            old.activeId === id
              ? tabs[Math.min(index, tabs.length - 1)].id
              : old.activeId,
        };
      });
    },
    [guard],
  );
  const guardAll = useCallback(
    () => guard(stateRef.current.tabs.map((t) => t.id)),
    [guard],
  );
  const reset = useCallback(() => {
    setSignals({});
    setState({ tabs: [initial()], activeId: "main" });
  }, []);
  const signal = useCallback(
    (tab: string, source: string, value: Signal | null) =>
      setSignals((old) => {
        const previous = old[tab]?.[source];
        if (
          value &&
          previous?.dirty === value.dirty &&
          previous?.busy === value.busy
        )
          return old;
        if (!value && !previous) return old;
        const next = { ...old[tab] };
        if (value) next[source] = value;
        else delete next[source];
        return { ...old, [tab]: next };
      }),
    [],
  );
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (
        Object.values(signalsRef.current).some((group) =>
          Object.values(group).some((s) => s.dirty || s.busy),
        )
      ) {
        event.preventDefault();
        event.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, []);
  return {
    tabs: state.tabs,
    activeId: state.activeId,
    active: state.tabs.find((t) => t.id === state.activeId)!,
    signals,
    navigate,
    openRecord,
    activate,
    close,
    guardAll,
    reset,
    signal,
  };
}
export function useWorkspaceSignal(dirty: boolean, busy = false) {
  const workspace = useWorkspace(),
    pane = useWorkspacePane(),
    source = useId();
  const signal = workspace?.signal,
    id = pane?.id;
  useLayoutEffect(() => {
    if (signal && id) signal(id, source, { dirty, busy });
  }, [signal, id, source, dirty, busy]);
  useLayoutEffect(
    () => () => {
      if (signal && id) signal(id, source, null);
    },
    [signal, id, source],
  );
}
export function useWorkspaceRefresh(refresh: () => void) {
  const active = useWorkspaceActive(),
    previous = useRef(active),
    callback = useRef(refresh);
  callback.current = refresh;
  useEffect(() => {
    if (active && !previous.current) callback.current();
    previous.current = active;
  }, [active]);
}
export function WorkspaceTabStrip({ compact = false }: { compact?: boolean }) {
  const compactId = useId();
  const activePane = useWorkspaceActive();
  const pickerRef = useRef<HTMLDivElement>(null);
  const [pickerPosition, setPickerPosition] = useState({ left: 8, top: 40 });
  const workspace = useWorkspace();
  const [picker, setPicker] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!picker) return;
    const outside = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setPicker(false);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [picker]);
  useLayoutEffect(() => {
    if (!activePane) setPicker(false);
  }, [activePane]);
  useLayoutEffect(() => {
    if (!picker || !root.current) return;
    const rect = root.current.getBoundingClientRect();
    const width = Math.min(300, innerWidth * 0.9);
    setPickerPosition({
      left: Math.max(8, Math.min(rect.right - width, innerWidth - width - 8)),
      top: Math.min(
        rect.bottom + 4,
        Math.max(8, innerHeight - Math.min(innerHeight * 0.45, 390) - 8),
      ),
    });
    pickerRef.current?.showPopover();
  }, [picker]);
  if (!workspace) return null;
  return (
    <div
      ref={root}
      className={"workspace-tabs" + (compact ? " is-compact" : "")}
      onKeyDown={(e) => {
        if (e.key === "Escape" && picker) {
          e.preventDefault();
          e.stopPropagation();
          setPicker(false);
        }
      }}
    >
      <div
        className="workspace-tab-list"
        role="tablist"
        aria-label={compact ? "Abas da janela" : "Abas do Finare"}
      >
        {workspace.tabs.map((tab) => {
          const sources = Object.values(workspace.signals[tab.id] ?? {}),
            dirty = sources.some((s) => s.dirty),
            busy = sources.some((s) => s.busy),
            active = tab.id === workspace.activeId;
          return (
            <div
              key={tab.id}
              className={"workspace-tab" + (active ? " is-active" : "")}
            >
              <button
                type="button"
                role="tab"
                id={(compact ? compactId + "-tab-" : "workspace-tab-") + tab.id}
                aria-label={tabTitle(tab)}
                aria-description={dirty ? "Alterações não salvas" : undefined}
                aria-selected={active}
                aria-controls={"workspace-panel-" + tab.id}
                tabIndex={active ? 0 : -1}
                title={
                  tabTitle(tab) + (dirty ? " · Alterações não salvas" : "")
                }
                onClick={() => workspace.activate(tab.id)}
                onKeyDown={(e) => {
                  const keys = ["ArrowLeft", "ArrowRight", "Home", "End"];
                  if (!keys.includes(e.key)) return;
                  e.preventDefault();
                  const i = workspace.tabs.indexOf(tab),
                    index =
                      e.key === "Home"
                        ? 0
                        : e.key === "End"
                          ? workspace.tabs.length - 1
                          : (i +
                              (e.key === "ArrowLeft" ? -1 : 1) +
                              workspace.tabs.length) %
                            workspace.tabs.length;
                  e.currentTarget
                    .closest('[role="tablist"]')
                    ?.querySelectorAll<HTMLButtonElement>('[role="tab"]')
                    .item(index)
                    .focus();
                  workspace.activate(workspace.tabs[index].id);
                }}
              >
                <span>{tabTitle(tab)}</span>
                {dirty && (
                  <span
                    className="workspace-dirty"
                    aria-label="Alterações não salvas"
                  >
                    ●
                  </span>
                )}
              </button>
              <button
                type="button"
                className="workspace-tab-close"
                aria-label={"Fechar aba " + tabTitle(tab)}
                disabled={busy}
                title={busy ? "Operação em andamento" : "Fechar aba"}
                onClick={() => workspace.close(tab.id)}
              >
                <X size={14} />
              </button>
            </div>
          );
        })}
      </div>
      <button
        type="button"
        className="workspace-new"
        aria-label="Abrir outra tela em nova aba"
        aria-expanded={picker}
        onClick={() => setPicker((v) => !v)}
        title="Abrir outra tela em nova aba"
      >
        <Plus size={18} />
      </button>
      {picker && (
        <div
          className="workspace-tab-picker"
          role="menu"
          ref={pickerRef}
          popover="manual"
          style={pickerPosition}
          aria-label="Escolher tela para nova aba"
        >
          {workspaceRoutes.map((route) => (
            <button
              type="button"
              role="menuitem"
              key={route.value}
              onClick={() => {
                setPicker(false);
                workspace.navigate(route.value, true);
              }}
            >
              <ExternalLink size={14} />
              {route.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
export function WorkspacePane({
  tab,
  active,
  children,
}: {
  tab: WorkspaceTab;
  active: boolean;
  children: ReactNode;
}) {
  const root = useRef<HTMLDivElement>(null),
    scroll = useRef({ x: 0, y: 0 });
  const positions = useRef(new Map<Element, { x: number; y: number }>());
  useLayoutEffect(() => {
    if (!active) return;
    const frame = requestAnimationFrame(() => {
      window.scrollTo(scroll.current.x, scroll.current.y);
      positions.current.forEach((p, e) => {
        e.scrollLeft = p.x;
        e.scrollTop = p.y;
      });
    });
    const track = () => {
      scroll.current = { x: window.scrollX, y: window.scrollY };
    };
    window.addEventListener("scroll", track);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", track);
    };
  }, [active]);
  // IDs de formulários ficam isolados quando a mesma tela é aberta em várias abas.
  useLayoutEffect(() => {
    const element = root.current;
    if (!element || tab.id === "main") return;
    const prefix = "ws-" + tab.id + "-",
      mappings = new Map<string, string>();
    const scope = () => {
      element.querySelectorAll<HTMLElement>("[id]").forEach((el) => {
        if (!el.id.startsWith(prefix)) {
          const old = el.id;
          const next = prefix + old;
          mappings.set(old, next);
          el.id = next;
        }
      });
      element
        .querySelectorAll<HTMLElement>(
          "[for],[aria-labelledby],[aria-describedby],[aria-controls],[aria-activedescendant],[list]",
        )
        .forEach((el) => {
          for (const attr of [
            "for",
            "aria-labelledby",
            "aria-describedby",
            "aria-controls",
            "aria-activedescendant",
            "aria-activedescendant",
            "list",
          ]) {
            const old = el.getAttribute(attr);
            if (!old) continue;
            const next = old
              .split(" ")
              .map((id) => mappings.get(id) ?? id)
              .join(" ");
            if (next !== old) el.setAttribute(attr, next);
          }
        });
    };
    scope();
    const observer = new MutationObserver(scope);
    observer.observe(element, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: [
        "id",
        "for",
        "aria-labelledby",
        "aria-describedby",
        "aria-controls",
        "aria-activedescendant",
        "list",
      ],
    });
    return () => observer.disconnect();
  }, [tab.id, tab.route]);
  const context = useMemo(
    () => ({ id: tab.id, active, record: tab.record }),
    [tab.id, active, tab.record],
  );
  return (
    <PaneContext.Provider value={context}>
      <div
        ref={root}
        data-workspace-pane={tab.id}
        id={"workspace-panel-" + tab.id}
        role="tabpanel"
        aria-labelledby={"workspace-tab-" + tab.id}
        hidden={!active}
        inert={!active}
        className="workspace-pane"
        onScrollCapture={(e) => {
          if (active && e.target instanceof Element)
            positions.current.set(e.target, {
              x: e.target.scrollLeft,
              y: e.target.scrollTop,
            });
        }}
      >
        {children}
      </div>
    </PaneContext.Provider>
  );
}
