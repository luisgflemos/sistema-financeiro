import "@fontsource-variable/inter";
import {
  Layers3,
  ArrowLeftRight,
  ChevronDown,
  ChartNoAxesCombined,
  ExternalLink,
} from "lucide-react";
import { useEffect, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { api } from "./api";
import { Modal } from "./modal";
import { Brand } from "./brand";
import { CashFlowPage } from "./cash-flow-page";
import { FinancialMonitor } from "./financial-monitor";
import { DrePage } from "./dre-page";
import { AllocationRulesPage } from "./allocation-rules";
import { CatalogWorkspace } from "./catalog-workspace";
import { catalogIds, catalogs } from "./catalogs";
import { TransactionsPage, type Movement } from "./transactions-page";
import { PlanningPage, type PlannedEntry } from "./planning-page";
import {
  WorkspaceProvider,
  WorkspacePane,
  WorkspaceTabStrip,
  useWorkspaceManager,
  routeLabel,
  type WorkspaceRoute,
  type WorkspaceTab,
} from "./workspace-tabs";
import { TransactionsWorkspace } from "./transactions-workspace";
import { SessionGate } from "./session";
import { Assistant } from "./assistant";
import { SearchSelect } from "./search-select";
import "./style.css";
import "./transactions.css";
import "./sidebar-navigation.css";
import "./density.css";

type CatalogId = (typeof catalogIds)[number];

type Organization = { id: string; name: string };

function OrganizationForm({
  onCreate,
  onCancel,
}: {
  onCreate: (organization: Organization) => void;
  onCancel?: () => void;
}) {
  const [name, setName] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setSaving(true);
    try {
      const organization = await api<Organization>("/organizations", {
        method: "POST",
        body: JSON.stringify({ name: name.trim() }),
      });
      onCreate(organization);
    } catch (problem) {
      setError((problem as Error).message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <form className="panel setup" onSubmit={submit}>
      <h2>Nova organização</h2>
      <p>Crie a organização que vai reunir os seus cadastros.</p>
      <fieldset disabled={saving}>
        <label>
          Nome da organização
          <input
            value={name}
            onChange={(event) => setName(event.target.value)}
            maxLength={200}
            required
          />
        </label>
        <div className="actions">
          <button className="primary" disabled={!name.trim()}>
            {saving ? "Criando…" : "Criar organização"}
          </button>
          {onCancel && (
            <button type="button" onClick={onCancel}>
              Cancelar
            </button>
          )}
        </div>
      </fieldset>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
    </form>
  );
}

function WorkspaceScreen({
  tab,
  organizationId,
}: {
  tab: WorkspaceTab;
  organizationId: string;
}) {
  if (tab.record?.kind === "movement")
    return (
      <TransactionsPage
        organizationId={organizationId}
        mode={tab.record.mode ?? "history"}
        initialMovement={tab.record.data as Movement}
        editorOnly
      />
    );
  if (tab.record?.kind === "planned")
    return (
      <PlanningPage
        organizationId={organizationId}
        initialEntry={tab.record.data as PlannedEntry}
        editorOnly
      />
    );
  if (tab.route === "allocation-rules")
    return <AllocationRulesPage organizationId={organizationId} />;
  if (tab.route === "dre") return <DrePage organizationId={organizationId} />;
  if (tab.route === "financial-monitor")
    return <FinancialMonitor organizationId={organizationId} />;
  if (tab.route === "cash-flow")
    return <CashFlowPage organizationId={organizationId} />;
  if (["import", "history", "planning", "balances"].includes(tab.route))
    return (
      <TransactionsWorkspace
        organizationId={organizationId}
        view={tab.route as "import" | "history" | "planning" | "balances"}
        initialFilters={tab.seed}
      />
    );
  return (
    <CatalogWorkspace
      organizationId={organizationId}
      selected={tab.route as CatalogId}
    />
  );
}
function App({ onLogout }: { onLogout?: () => void }) {
  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [organizationId, setOrganizationId] = useState("");
  const workspace = useWorkspaceManager();
  const [openMenu, setOpenMenu] = useState<
    "catalogs" | "transactions" | "managerial" | null
  >("catalogs");
  const [lastCatalog, setLastCatalog] = useState<CatalogId>("bank-accounts");
  const [lastTransaction, setLastTransaction] =
    useState<WorkspaceRoute>("import");
  const [creating, setCreating] = useState(false),
    [loading, setLoading] = useState(true),
    [error, setError] = useState(""),
    [attempt, setAttempt] = useState(0);
  const transactionRoutes: WorkspaceRoute[] = [
    "import",
    "history",
    "planning",
    "balances",
  ];
  const managerialRoutes: WorkspaceRoute[] = [
    "financial-monitor",
    "cash-flow",
    "dre",
    "allocation-rules",
  ];
  const group = transactionRoutes.includes(workspace.active.route)
    ? "transactions"
    : managerialRoutes.includes(workspace.active.route)
      ? "managerial"
      : "catalogs";
  useEffect(() => {
    setOpenMenu(group);
  }, [group]);
  useEffect(() => {
    const controller = new AbortController();
    api<Organization[]>("/organizations", { signal: controller.signal })
      .then((data) => {
        if (controller.signal.aborted) return;
        setOrganizations(data);
        const saved = localStorage.getItem("autovisao.organization");
        setOrganizationId(
          data.find((o) => o.id === saved)?.id ?? data[0]?.id ?? "",
        );
      })
      .catch(() => {
        if (!controller.signal.aborted)
          setError("Não foi possível carregar as organizações.");
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [attempt]);
  function selectOrganization(id: string) {
    if (id === organizationId) return;
    if (!workspace.guardAll()) return;
    workspace.reset();
    localStorage.setItem("autovisao.organization", id);
    setOrganizationId(id);
    setCreating(false);
  }
  function navigate(route: WorkspaceRoute, newTab = false) {
    workspace.navigate(route, newTab);
    setCreating(false);
    if (transactionRoutes.includes(route)) setLastTransaction(route);
    else if (!managerialRoutes.includes(route))
      setLastCatalog(route as CatalogId);
  }
  function navEntry(route: WorkspaceRoute, label = routeLabel(route)) {
    return (
      <div className="workspace-nav-entry" key={route}>
        <button
          type="button"
          disabled={!organizationId || loading}
          aria-current={workspace.active.route === route ? "page" : undefined}
          onClick={(event) => navigate(route, event.ctrlKey || event.metaKey)}
          onAuxClick={(event) => {
            if (event.button === 1) {
              event.preventDefault();
              navigate(route, true);
            }
          }}
        >
          {label}
        </button>
        <button
          type="button"
          className="workspace-nav-new"
          disabled={!organizationId || loading}
          aria-label={`Abrir ${label} em nova aba`}
          title="Abrir em nova aba"
          onClick={() => navigate(route, true)}
        >
          <ExternalLink size={14} />
        </button>
      </div>
    );
  }
  function menuToggle(
    menu: "catalogs" | "transactions" | "managerial",
    label: string,
    icon: ReactNode,
    route: WorkspaceRoute,
  ) {
    return (
      <button
        type="button"
        className="menu-group-toggle"
        aria-expanded={openMenu === menu}
        aria-controls={menu + "-sidebar-menu"}
        disabled={!organizationId || loading}
        onClick={() => {
          setOpenMenu((old) => (old === menu ? null : menu));
        }}
      >
        {icon}
        {label}
        <ChevronDown size={16} aria-hidden="true" />
      </button>
    );
  }
  return (
    <WorkspaceProvider value={workspace}>
      <div className="workspace">
        <aside className="sidebar">
          <Brand />
          <nav aria-label="Menu principal">
            {menuToggle(
              "catalogs",
              "Cadastros",
              <Layers3 size={18} aria-hidden="true" />,
              lastCatalog,
            )}
            {openMenu === "catalogs" && (
              <div id="catalogs-sidebar-menu" className="side-submenu">
                {catalogIds.map((id) => navEntry(id, catalogs[id].label))}
              </div>
            )}
            {menuToggle(
              "transactions",
              "Transações",
              <ArrowLeftRight size={18} aria-hidden="true" />,
              lastTransaction,
            )}
            {openMenu === "transactions" && (
              <div id="transactions-sidebar-menu" className="side-submenu">
                {transactionRoutes.map((route) => navEntry(route))}
              </div>
            )}
            {menuToggle(
              "managerial",
              "Gerencial",
              <ChartNoAxesCombined size={18} aria-hidden="true" />,
              "cash-flow",
            )}
            {openMenu === "managerial" && (
              <div id="managerial-sidebar-menu" className="side-submenu">
                {managerialRoutes.map((route) => navEntry(route))}
              </div>
            )}
          </nav>
        </aside>
        <main>
          <header className="toolbar">
            <span className="toolbar-title">
              {group === "managerial"
                ? "Gerencial"
                : group === "transactions"
                  ? "Transações"
                  : "Cadastros"}
            </span>
            <div className="organization-tools">
              {!!organizations.length && (
                <SearchSelect
                  ariaLabel="Organização"
                  value={organizationId}
                  onChange={selectOrganization}
                  options={organizations.map((o) => ({
                    value: o.id,
                    label: o.name,
                  }))}
                />
              )}
              {organizationId && !creating && (
                <button type="button" onClick={() => setCreating(true)}>
                  Nova organização
                </button>
              )}
              {onLogout && (
                <button
                  type="button"
                  onClick={() => {
                    if (workspace.guardAll()) onLogout();
                  }}
                >
                  Sair
                </button>
              )}
            </div>
          </header>
          {organizationId && !loading && <WorkspaceTabStrip />}
          {creating && (
            <Modal title="Nova organização" onClose={() => setCreating(false)}>
              <OrganizationForm
                onCreate={(organization) => {
                  setOrganizations((old) => [...old, organization]);
                  selectOrganization(organization.id);
                }}
                onCancel={() => setCreating(false)}
              />
            </Modal>
          )}
          <div className="content">
            {loading ? (
              <p role="status">Carregando organizações…</p>
            ) : error ? (
              <>
                <p role="alert" className="error">
                  {error}
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setLoading(true);
                    setError("");
                    setAttempt((v) => v + 1);
                  }}
                >
                  Tentar novamente
                </button>
              </>
            ) : !organizationId ? (
              <>
                <h1>Organizações</h1>
                <button
                  type="button"
                  className="primary"
                  onClick={() => setCreating(true)}
                >
                  Nova organização
                </button>
              </>
            ) : (
              workspace.tabs.map((tab) => (
                <WorkspacePane
                  key={organizationId + tab.id}
                  tab={tab}
                  active={tab.id === workspace.activeId}
                >
                  <WorkspaceScreen
                    key={
                      tab.record ? tab.record.kind + tab.record.id : tab.route
                    }
                    tab={tab}
                    organizationId={organizationId}
                  />
                  <Assistant
                    organizationId={organizationId}
                    screen={routeLabel(tab.route)}
                    active={tab.id === workspace.activeId}
                  />
                </WorkspacePane>
              ))
            )}
          </div>
        </main>
      </div>
    </WorkspaceProvider>
  );
}

createRoot(document.getElementById("root")!).render(
  <SessionGate>{(onLogout) => <App onLogout={onLogout} />}</SessionGate>,
);
