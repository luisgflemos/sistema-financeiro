import { useState } from "react";

export type AllocationScope = {
  category_id: string;
  subcategory_id: string | null;
};
export type SourceRelation = {
  source_center_id: string;
  category_id: string;
  subcategory_id: string;
};
type Entry = {
  id: string;
  name: string;
  active: boolean;
  category_id?: string;
};
const normalized = (value: string) =>
  value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();

export function AllocationScopePicker({
  origin,
  occupied,
  categories,
  subcategories,
  relations,
  value,
  onChange,
}: {
  origin: string;
  occupied: (AllocationScope & { name: string })[];
  categories: Entry[];
  subcategories: Entry[];
  relations: SourceRelation[];
  value: AllocationScope[];
  onChange: (scopes: AllocationScope[]) => void;
}) {
  const source = relations.filter((r) => r.source_center_id === origin);
  const availableCategories = categories.filter(
    (c) =>
      c.active &&
      source.some(
        (r) =>
          r.category_id === c.id &&
          subcategories.some((s) => s.id === r.subcategory_id && s.active),
      ),
  );
  const availableSubs = subcategories.filter(
    (s) => s.active && source.some((r) => r.subcategory_id === s.id),
  );
  const owner = (s: Entry) =>
    occupied.find(
      (v) =>
        v.category_id === s.category_id &&
        (!v.subcategory_id || v.subcategory_id === s.id),
    );
  const freeSubs = availableSubs.filter((s) => !owner(s));
  const freeCategory = (id: string) =>
    freeSubs.some((s) => s.category_id === id);
  const [selectedCategories, setSelectedCategories] = useState([
    ...new Set(value.map((s) => s.category_id)),
  ]);
  const [selectedSubs, setSelectedSubs] = useState(
    availableSubs
      .filter((s) =>
        value.some(
          (v) =>
            v.category_id === s.category_id &&
            (!v.subcategory_id || v.subcategory_id === s.id),
        ),
      )
      .map((s) => s.id),
  );
  const [categorySearch, setCategorySearch] = useState("");
  const [subSearch, setSubSearch] = useState("");
  const categoryRows = availableCategories.filter((c) =>
    normalized(c.name).includes(normalized(categorySearch)),
  );
  const subRows = availableSubs.filter(
    (s) =>
      selectedCategories.includes(s.category_id!) &&
      normalized(
        s.name +
          " " +
          (categories.find((c) => c.id === s.category_id)?.name ?? ""),
      ).includes(normalized(subSearch)),
  );
  function update(nextCategories: string[], nextSubs: string[]) {
    setSelectedCategories(nextCategories);
    setSelectedSubs(nextSubs);
    const scopes: AllocationScope[] = [];
    for (const category of nextCategories) {
      const all = availableSubs.filter((s) => s.category_id === category);
      const selected = all.filter((s) => nextSubs.includes(s.id) && !owner(s));
      if (!selected.length) {
        onChange([]);
        return;
      }
      if (selected.length === all.length)
        scopes.push({ category_id: category, subcategory_id: null });
      else
        scopes.push(
          ...selected.map((s) => ({
            category_id: category,
            subcategory_id: s.id,
          })),
        );
    }
    onChange(scopes);
  }
  function toggleCategory(id: string) {
    const removing = selectedCategories.includes(id);
    const subs = freeSubs.filter((s) => s.category_id === id).map((s) => s.id);
    update(
      removing
        ? selectedCategories.filter((v) => v !== id)
        : [...selectedCategories, id],
      removing
        ? selectedSubs.filter((v) => !subs.includes(v))
        : [...new Set([...selectedSubs, ...subs])],
    );
  }
  return (
    <section
      className="allocation-scopes"
      aria-label="Escopos do centro de origem"
    >
      <section
        className="allocation-scope-list"
        aria-label="Classificações da origem"
      >
        <strong>
          Classificações <small>({selectedCategories.length})</small>
        </strong>
        <input
          aria-label="Pesquisar classificações da origem"
          placeholder="Pesquisar classificações…"
          value={categorySearch}
          onChange={(e) => setCategorySearch(e.target.value)}
          disabled={!origin}
        />
        <div className="actions">
          <button
            type="button"
            disabled={!categoryRows.some((c) => freeCategory(c.id))}
            onClick={() => {
              const added = categoryRows
                .filter(
                  (c) =>
                    freeCategory(c.id) && !selectedCategories.includes(c.id),
                )
                .map((c) => c.id);
              update(
                [...selectedCategories, ...added],
                [
                  ...new Set([
                    ...selectedSubs,
                    ...freeSubs
                      .filter((s) => added.includes(s.category_id!))
                      .map((s) => s.id),
                  ]),
                ],
              );
            }}
          >
            Selecionar Todas
          </button>
          <button
            type="button"
            disabled={!selectedCategories.length}
            onClick={() => update([], [])}
          >
            Limpar Seleção
          </button>
        </div>
        <div className="allocation-scope-options">
          {categoryRows.map((c) => (
            <label key={c.id}>
              <input
                type="checkbox"
                disabled={!freeCategory(c.id)}
                checked={selectedCategories.includes(c.id)}
                onChange={() => toggleCategory(c.id)}
              />
              <span>
                {c.name}
                {!freeCategory(c.id) && (
                  <small className="allocation-scope-assigned">
                    Já definida em:{" "}
                    {[
                      ...new Set(
                        availableSubs
                          .filter((s) => s.category_id === c.id)
                          .map((s) => owner(s)?.name)
                          .filter(Boolean),
                      ),
                    ].join(" · ")}
                  </small>
                )}
              </span>
            </label>
          ))}
          {!categoryRows.length && (
            <p>
              {!origin
                ? "Escolha o centro de origem."
                : "Nenhuma classificação com movimentos identificados nesta origem."}
            </p>
          )}
        </div>
      </section>
      <section
        className="allocation-scope-list"
        aria-label="Subclassificações da origem"
      >
        <strong>
          Subclassificações <small>({selectedSubs.length})</small>
        </strong>
        <input
          aria-label="Pesquisar subclassificações da origem"
          placeholder="Pesquisar subclassificações…"
          value={subSearch}
          onChange={(e) => setSubSearch(e.target.value)}
          disabled={!selectedCategories.length}
        />
        <div className="actions">
          <button
            type="button"
            disabled={!subRows.some((s) => !owner(s))}
            onClick={() =>
              update(selectedCategories, [
                ...new Set([
                  ...selectedSubs,
                  ...subRows.filter((s) => !owner(s)).map((s) => s.id),
                ]),
              ])
            }
          >
            Selecionar Todas
          </button>
          <button
            type="button"
            disabled={!selectedSubs.length}
            onClick={() => update(selectedCategories, [])}
          >
            Limpar Seleção
          </button>
        </div>
        <div className="allocation-scope-options">
          {availableCategories
            .filter((c) => selectedCategories.includes(c.id))
            .map((c) => {
              const children = subRows.filter((s) => s.category_id === c.id);
              return children.length ? (
                <div key={c.id}>
                  <h3>{c.name}</h3>
                  {children.map((s) => (
                    <label key={s.id}>
                      <input
                        type="checkbox"
                        aria-label={s.name + " · " + c.name}
                        disabled={Boolean(owner(s))}
                        checked={selectedSubs.includes(s.id)}
                        onChange={() =>
                          update(
                            selectedCategories,
                            selectedSubs.includes(s.id)
                              ? selectedSubs.filter((v) => v !== s.id)
                              : [...selectedSubs, s.id],
                          )
                        }
                      />
                      <span>
                        {s.name}
                        {owner(s) && (
                          <small className="allocation-scope-assigned">
                            Já definida em: {owner(s)!.name}
                          </small>
                        )}
                      </span>
                    </label>
                  ))}
                </div>
              ) : null;
            })}
          {!subRows.length && (
            <p>
              Escolha uma classificação para ver suas subclassificações
              relacionadas à origem.
            </p>
          )}
        </div>
      </section>
      {!!selectedCategories.length &&
        selectedCategories.some(
          (c) =>
            !availableSubs.some(
              (s) => s.category_id === c && selectedSubs.includes(s.id),
            ),
        ) && (
          <p className="allocation-scope-warning">
            Selecione pelo menos uma subclassificação de cada classificação
            escolhida.
          </p>
        )}
    </section>
  );
}
