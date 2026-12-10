import { catalogIds } from "./catalogs";
import { CatalogPage } from "./catalog-page";
import { ClassificationTree } from "./classification-tree";
import { CostCenterGroups } from "./cost-center-groups";
import { CustomerGroups } from "./customer-groups";

type CatalogId = (typeof catalogIds)[number];

export function CatalogWorkspace({
  organizationId,
  selected,
}: {
  organizationId: string;
  selected: CatalogId;
}) {
  return (
    <div id="catalog-section">
      {selected === "cost-center-groups" ? (
        <CostCenterGroups organizationId={organizationId} />
      ) : selected === "customer-groups" ? (
        <CustomerGroups key={organizationId} organizationId={organizationId} />
      ) : selected === "categories" ? (
        <ClassificationTree
          key={organizationId}
          organizationId={organizationId}
        />
      ) : (
        <CatalogPage
          key={organizationId + "/" + selected}
          id={selected}
          organizationId={organizationId}
        />
      )}
    </div>
  );
}
