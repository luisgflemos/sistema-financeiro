import type { WorkspaceSeed } from "./workspace-tabs";
import { TransactionsPage } from "./transactions-page";
import { PlanningPage } from "./planning-page";
import { BankBalancesPage } from "./bank-balances-page";

export function TransactionsWorkspace({
  organizationId,
  view,
  initialFilters,
}: {
  organizationId: string;
  view: "import" | "history" | "planning" | "balances";
  initialFilters?: WorkspaceSeed;
}) {
  return (
    <div id="transaction-section">
      {view === "balances" ? (
        <BankBalancesPage organizationId={organizationId} />
      ) : view === "planning" ? (
        <PlanningPage organizationId={organizationId} />
      ) : (
        <TransactionsPage
          key={view}
          organizationId={organizationId}
          mode={view}
          initialFilters={initialFilters}
        />
      )}
    </div>
  );
}
