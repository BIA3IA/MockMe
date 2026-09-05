/**
 * Superficie UI per le Mock Route: lista con ricerca/filtri combinabili
 * (method, Group, Tag, stato enabled/disabled, testo su path/nome — FR-15)
 * + form di creazione/modifica basilare. Toggle enable/disable e delete
 * inline nella lista per verificare rapidamente l'invalidazione della
 * router-cache lato Gateway (comportamento invariato da M3).
 */
import { useState, type ChangeEvent } from "react";
import { HTTP_METHODS, type HttpMethod, type MockRoute } from "@mockme/shared";

import { useGroups } from "../organization/use-groups.js";
import { useTags } from "../organization/use-tags.js";
import { MockRouteForm } from "./MockRouteForm.js";
import { useMockRoutes, type MockRouteFilters } from "./use-mock-routes.js";

const ANY_VALUE = "";

export function MockRoutesPanel(): JSX.Element {
  const [method, setMethod] = useState<HttpMethod | "">("");
  const [groupId, setGroupId] = useState("");
  const [tagId, setTagId] = useState("");
  const [enabled, setEnabled] = useState<"" | "true" | "false">("");
  const [q, setQ] = useState("");
  const [editingRouteId, setEditingRouteId] = useState<string | null>(null);

  const filters: MockRouteFilters = {
    method: method === ANY_VALUE ? undefined : method,
    groupId: groupId === ANY_VALUE ? undefined : groupId,
    tagId: tagId === ANY_VALUE ? undefined : [tagId],
    enabled: enabled === ANY_VALUE ? undefined : enabled === "true",
    q: q.trim() === "" ? undefined : q.trim(),
  };

  const { mockRoutes, loading, error, createMockRoute, updateMockRoute, deleteMockRoute } =
    useMockRoutes(filters);
  const { groups } = useGroups();
  const { tags } = useTags();

  const editingRoute = mockRoutes.find((route) => route.id === editingRouteId) ?? null;

  function tagNamesFor(route: MockRoute): string {
    if (route.tagIds.length === 0) return "—";
    return route.tagIds.map((id) => tags.find((tag) => tag.id === id)?.name ?? id).join(", ");
  }

  return (
    <section>
      <h2>Mock Route</h2>

      <fieldset>
        <legend>Ricerca e filtri</legend>
        <div>
          <label htmlFor="mock-routes-filter-q">Cerca (path/nome)</label>
          <input
            id="mock-routes-filter-q"
            type="text"
            value={q}
            onChange={(event: ChangeEvent<HTMLInputElement>) => setQ(event.target.value)}
            placeholder="/internal/student/reservations"
          />
        </div>
        <div>
          <label htmlFor="mock-routes-filter-method">Method</label>
          <select
            id="mock-routes-filter-method"
            value={method}
            onChange={(event) => setMethod(event.target.value as HttpMethod | "")}
          >
            <option value="">Tutti</option>
            {HTTP_METHODS.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="mock-routes-filter-group">Group</label>
          <select
            id="mock-routes-filter-group"
            value={groupId}
            onChange={(event) => setGroupId(event.target.value)}
          >
            <option value="">Tutti</option>
            {groups.map((group) => (
              <option key={group.id} value={group.id}>
                {group.name}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="mock-routes-filter-tag">Tag</label>
          <select
            id="mock-routes-filter-tag"
            value={tagId}
            onChange={(event) => setTagId(event.target.value)}
          >
            <option value="">Tutti</option>
            {tags.map((tag) => (
              <option key={tag.id} value={tag.id}>
                {tag.name}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="mock-routes-filter-enabled">Stato</label>
          <select
            id="mock-routes-filter-enabled"
            value={enabled}
            onChange={(event) => setEnabled(event.target.value as "" | "true" | "false")}
          >
            <option value="">Tutti</option>
            <option value="true">Abilitata</option>
            <option value="false">Disabilitata</option>
          </select>
        </div>
      </fieldset>

      {loading && <p>Caricamento…</p>}
      {error && <p role="alert">{error}</p>}
      {!loading && mockRoutes.length === 0 && (
        <p>Nessuna mock route corrisponde ai filtri correnti.</p>
      )}
      {!loading && mockRoutes.length > 0 && (
        <table>
          <thead>
            <tr>
              <th>Method</th>
              <th>Path</th>
              <th>Nome</th>
              <th>Status</th>
              <th>Group</th>
              <th>Tags</th>
              <th>Stato</th>
              <th aria-label="Azioni"></th>
            </tr>
          </thead>
          <tbody>
            {mockRoutes.map((route) => (
              <tr key={route.id}>
                <td>{route.method}</td>
                <td>
                  <code>{route.path}</code>
                </td>
                <td>{route.name ?? "—"}</td>
                <td>{route.statusCode}</td>
                <td>{route.groupName ?? "—"}</td>
                <td>{tagNamesFor(route)}</td>
                <td>{route.enabled ? "Abilitata" : "Disabilitata"}</td>
                <td>
                  <button
                    type="button"
                    onClick={() => void updateMockRoute(route.id, { enabled: !route.enabled })}
                  >
                    {route.enabled ? "Disabilita" : "Abilita"}
                  </button>
                  <button type="button" onClick={() => setEditingRouteId(route.id)}>
                    Modifica
                  </button>
                  <button type="button" onClick={() => void deleteMockRoute(route.id)}>
                    Elimina
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {editingRoute ? (
        <MockRouteForm
          key={editingRoute.id}
          groups={groups}
          tags={tags}
          initialValue={editingRoute}
          onSubmit={async (input) => {
            const result = await updateMockRoute(editingRoute.id, input);
            if (result.ok) {
              setEditingRouteId(null);
            }
            return result;
          }}
          onCancel={() => setEditingRouteId(null)}
        />
      ) : (
        <MockRouteForm groups={groups} tags={tags} onSubmit={createMockRoute} />
      )}
    </section>
  );
}
