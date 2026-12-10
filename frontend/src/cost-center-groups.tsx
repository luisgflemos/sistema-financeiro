import { useEffect, useState } from "react";
import { Pencil } from "lucide-react";
import { api } from "./api";
import { Modal } from "./modal";
import { CatalogToolbar } from "./catalog-toolbar";
import { matchesCatalog } from "./catalog-search";
import { SortHeader, useTableSort } from "./table-sort";
import { ActionButton } from "./action-button";
import "./customer-groups.css";

type Group = {
  id: string;
  code: string;
  name: string;
  active: boolean;
  member_ids: string[];
};
type Client = {
  id: string;
  name: string;

  active: boolean;
  cost_center_group_id: string | null;
};

export function CostCenterGroups({
  organizationId,
}: {
  organizationId: string;
}) {
  const base = `/organizations/${organizationId}`;
  const [groups, setGroups] = useState<Group[]>([]);
  const [clients, setClients] = useState<Client[]>([]);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("all");
  const [memberSearch, setMemberSearch] = useState("");
  const [draft, setDraft] = useState<{
    id?: string;
    name: string;
    active: boolean;
    member_ids: string[];
  } | null>(null);
  const [error, setError] = useState("");
  const [formError, setFormError] = useState("");
  const [saving, setSaving] = useState(false);
  const [loading, setLoading] = useState(true);
  const [attempt, setAttempt] = useState(0);
  const sorting = useTableSort("name");
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError("");
    Promise.all([
      api<Group[]>(base + "/cost-center-groups", { signal: controller.signal }),
      api<Client[]>(base + "/cost-centers", { signal: controller.signal }),
    ])
      .then(([g, p]) => {
        if (!controller.signal.aborted) {
          setGroups(g);
          setClients(p);
        }
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [base, attempt]);
  function begin(group?: Group) {
    setDraft(group ? { ...group } : { name: "", active: true, member_ids: [] });
    setMemberSearch("");
    setFormError("");
  }
  async function save() {
    if (!draft) return;
    setSaving(true);
    setFormError("");
    try {
      await api<Group>(
        base + "/cost-center-groups" + (draft.id ? "/" + draft.id : ""),
        {
          method: draft.id ? "PUT" : "POST",
          body: JSON.stringify({
            name: draft.name.trim(),
            active: draft.active,
            member_ids: draft.member_ids,
          }),
        },
      );
      setDraft(null);
      setAttempt((v) => v + 1);
    } catch (e) {
      setFormError(
        e instanceof Error
          ? e.message
          : "Não foi possível salvar o agrupamento.",
      );
    } finally {
      setSaving(false);
    }
  }
  const clientNames = (group: Group) =>
    clients
      .filter((p) => group.member_ids.includes(p.id))
      .map((p) => p.name)
      .join(", ");
  const visible = sorting.sorted(
    groups.filter(
      (g) =>
        (filter === "all" || g.active === (filter === "active")) &&
        matchesCatalog(query, [
          g.name,
          g.code,
          ...clients
            .filter((p) => g.member_ids.includes(p.id))
            .map((p) => p.name),
        ]),
    ),
    (g, key) =>
      key === "client_names"
        ? clientNames(g)
        : key === "members"
          ? g.member_ids.length
          : key === "active"
            ? g.active
              ? "Ativo"
              : "Inativo"
            : key === "code"
              ? g.code
              : g.name,
  );
  const options = clients.filter((c) => matchesCatalog(memberSearch, [c.name]));
  const selectable = options.filter(
    (c) => !c.cost_center_group_id || c.cost_center_group_id === draft?.id,
  );
  return (
    <>
      <div className="page-heading">
        <h1>Agrupamentos de Centros de Custos</h1>
        <button
          type="button"
          className="primary"
          disabled={loading || !!error}
          onClick={() => begin()}
        >
          Novo Agrupamento
        </button>
      </div>
      {loading ? (
        <p role="status">Carregando agrupamentos…</p>
      ) : error ? (
        <>
          <p className="error" role="alert">
            {error}
          </p>
          <button onClick={() => setAttempt((v) => v + 1)}>
            Tentar novamente
          </button>
        </>
      ) : (
        <section className="panel listing">
          <CatalogToolbar
            title="Agrupamentos"
            shown={visible.length}
            total={groups.length}
            query={query}
            onQueryChange={setQuery}
            filter={filter}
            onFilterChange={setFilter}
          />
          {visible.length === 0 ? (
            <div className="empty">
              <strong>
                {groups.length
                  ? "Nenhum resultado"
                  : "Nenhum agrupamento cadastrado"}
              </strong>
              <p>
                Crie um agrupamento e selecione os centros de custos que fazem
                parte dele.
              </p>
            </div>
          ) : (
            <div className="table-scroll">
              <table
                className="customer-groups-table"
                aria-label="Agrupamentos de Centros de Custos"
              >
                <thead>
                  <tr>
                    <SortHeader
                      field="name"
                      label="Nome"
                      order={sorting.order}
                      onChange={sorting.change}
                    />
                    <SortHeader
                      field="code"
                      label="Código"
                      order={sorting.order}
                      onChange={sorting.change}
                    />
                    <SortHeader
                      field="client_names"
                      label="Centros de Custos"
                      order={sorting.order}
                      onChange={sorting.change}
                    />
                    <SortHeader
                      field="members"
                      label="Quantidade"
                      order={sorting.order}
                      onChange={sorting.change}
                    />
                    <SortHeader
                      field="active"
                      label="Situação"
                      order={sorting.order}
                      onChange={sorting.change}
                    />
                    <th>Ações</th>
                  </tr>
                </thead>
                <tbody>
                  {visible.map((g) => (
                    <tr key={g.id}>
                      <th scope="row">{g.name}</th>
                      <td>{g.code}</td>
                      <td className="group-client-cell">
                        {clientNames(g) || "Nenhum centro de custos vinculado"}
                      </td>
                      <td className="group-client-count" data-numeric>
                        {g.member_ids.length}
                      </td>
                      <td>
                        <span className={g.active ? "status active" : "status"}>
                          {g.active ? "Ativo" : "Inativo"}
                        </span>
                      </td>
                      <td>
                        <ActionButton
                          icon={Pencil}
                          label="Editar"
                          ariaLabel={`Editar agrupamento ${g.name}`}
                          onClick={() => begin(g)}
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
      {draft && (
        <Modal
          title={
            draft.id
              ? "Editar Agrupamento de Centros de Custos"
              : "Novo Agrupamento de Centros de Custos"
          }
          busy={saving}
          onClose={() => setDraft(null)}
        >
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void save();
            }}
          >
            <fieldset disabled={saving}>
              <div className="field">
                <label htmlFor="cost-center-group-name">
                  Nome do Agrupamento
                </label>
                <input
                  id="cost-center-group-name"
                  value={draft.name}
                  maxLength={200}
                  required
                  onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                />
              </div>
              <section className="group-members">
                <div className="group-members-heading">
                  <strong>Centros de Custos do Agrupamento</strong>
                  <span>{draft.member_ids.length} selecionados</span>
                </div>
                <input
                  type="search"
                  aria-label="Pesquisar centros de custos para o agrupamento"
                  placeholder="Digite parte do nome do centro de custos…"
                  value={memberSearch}
                  onChange={(e) => setMemberSearch(e.target.value)}
                />
                <div className="group-member-list">
                  <div className="group-selection-actions">
                    <span>{options.length} resultados</span>
                    <button
                      type="button"
                      disabled={!selectable.length || saving}
                      onClick={() =>
                        setDraft({
                          ...draft,
                          member_ids: [
                            ...new Set([
                              ...draft.member_ids,
                              ...selectable.map((c) => c.id),
                            ]),
                          ],
                        })
                      }
                    >
                      Selecionar todos os resultados
                    </button>
                    <button
                      type="button"
                      disabled={
                        !selectable.some((c) =>
                          draft.member_ids.includes(c.id),
                        ) || saving
                      }
                      onClick={() =>
                        setDraft({
                          ...draft,
                          member_ids: draft.member_ids.filter(
                            (id) => !selectable.some((c) => c.id === id),
                          ),
                        })
                      }
                    >
                      Desmarcar resultados
                    </button>
                  </div>
                  {options.map((c) => {
                    const other =
                      c.cost_center_group_id &&
                      c.cost_center_group_id !== draft.id;
                    return (
                      <label key={c.id} className="group-member">
                        <input
                          type="checkbox"
                          checked={draft.member_ids.includes(c.id)}
                          disabled={!!other || saving}
                          onChange={(e) =>
                            setDraft({
                              ...draft,
                              member_ids: e.target.checked
                                ? [...draft.member_ids, c.id]
                                : draft.member_ids.filter((id) => id !== c.id),
                            })
                          }
                        />
                        <span>
                          {c.name}
                          {other && (
                            <small>
                              Já pertence a{" "}
                              {groups.find(
                                (g) => g.id === c.cost_center_group_id,
                              )?.name || "outro agrupamento"}
                            </small>
                          )}
                          {!c.active && <small>Centro de custos inativo</small>}
                        </span>
                      </label>
                    );
                  })}
                  {options.length === 0 && (
                    <p>Nenhum centro de custos encontrado.</p>
                  )}
                </div>
              </section>
              <button
                type="button"
                className="group-active"
                role="switch"
                aria-checked={draft.active}
                aria-label="Agrupamento ativo"
                onClick={() => setDraft({ ...draft, active: !draft.active })}
              >
                <span className="group-switch" data-active={draft.active}>
                  <span />
                </span>
                Agrupamento ativo
              </button>
              {formError && (
                <p className="error" role="alert">
                  {formError}
                </p>
              )}
              <div className="actions">
                <button className="primary" type="submit">
                  {saving ? "Salvando…" : "Salvar Agrupamento"}
                </button>
                <button type="button" onClick={() => setDraft(null)}>
                  Cancelar
                </button>
              </div>
            </fieldset>
          </form>
        </Modal>
      )}
    </>
  );
}
