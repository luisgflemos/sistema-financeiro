import { useEffect, useState } from "react";
import { api } from "./api";
import { FilterSelect } from "./filter-select";
import { useWorkspaceRefresh } from "./workspace-tabs";
export type CenterGroup = {
  id: string;
  name: string;
  active: boolean;
  member_ids: string[];
};
export function useCenterGroups(organizationId: string) {
  const [groups, setGroups] = useState<CenterGroup[]>([]);
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  useWorkspaceRefresh(() => setRevision((v) => v + 1));
  useEffect(() => {
    const c = new AbortController();
    api<CenterGroup[]>(
      "/organizations/" + organizationId + "/cost-center-groups",
      { signal: c.signal },
    )
      .then((g) => {
        setGroups(g);
        setError("");
      })
      .catch((e) => {
        if (!c.signal.aborted) setError(e.message);
      });
    return () => c.abort();
  }, [organizationId, revision]);
  return { groups, error };
}
export function CenterGroupFilter({
  groups,
  value,
  onChange,
}: {
  groups: CenterGroup[];
  value: string;
  onChange: (v: string) => void;
}) {
  return (
    <div className="field center-group-filter">
      <label>Agrupamento de Centros de Custos</label>
      <FilterSelect
        ariaLabel="Agrupamento de Centros de Custos"
        value={value}
        options={[
          { value: "", label: "Todos os agrupamentos" },
          ...groups.map((g) => ({
            value: g.id,
            label: g.name + (g.active ? "" : " (inativo)"),
          })),
        ]}
        onChange={onChange}
      />
    </div>
  );
}
