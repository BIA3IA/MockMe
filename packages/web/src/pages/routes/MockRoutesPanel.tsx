/**
 * Superficie UI per le Mock Route: lista con ricerca/filtri combinabili
 * (method, Group, Tag, stato enabled/disabled, testo su path/nome — FR-15)
 * + Route Editor completo a tab (General/Response/Dynamic Rules/Test,
 * Milestone 8 — vedi ./editor/RouteEditor.tsx, che sostituisce il form
 * minimale a campo unico di M3/M4). Toggle enable/disable e delete inline
 * nella lista per verificare rapidamente l'invalidazione della router-cache
 * lato Gateway (comportamento invariato da M3).
 *
 * Dal Milestone 5 (FR-21) ogni update invia `expectedVersion` e un
 * `409 STALE_VERSION` non è più un errore generico: mostra un banner di
 * conflitto dedicato con azione "Ricarica", che rifetcha lo stato corrente e
 * rimonta l'editor (la `key` include la `version`), scartando le modifiche
 * locali non salvate.
 */
import { useState, type ChangeEvent } from "react";
import {
  HTTP_METHODS,
  STALE_VERSION_ERROR_CODE,
  type HttpMethod,
  type MockRoute,
  type UpdateMockRouteRequest,
} from "@mockme/shared";

import { useGroups } from "../organization/use-groups.js";
import { useTags } from "../organization/use-tags.js";
import { RouteEditor } from "./editor/RouteEditor.js";
import { useMockRoutes, type MockRouteFilters } from "./use-mock-routes.js";

const ANY_VALUE = "";

export function MockRoutesPanel(): JSX.Element {
  const [method, setMethod] = useState<HttpMethod | "">("");
  const [groupId, setGroupId] = useState("");
  const [tagId, setTagId] = useState("");
  const [enabled, setEnabled] = useState<"" | "true" | "false">("");
  const [q, setQ] = useState("");
  const [editingRouteId, setEditingRouteId] = useState<string | null>(null);
  const [conflict, setConflict] = useState<{
    routeId: string;
    currentVersion: number | null;
  } | null>(null);

  const filters: MockRouteFilters = {
    method: method === ANY_VALUE ? undefined : method,
    groupId: groupId === ANY_VALUE ? undefined : groupId,
    tagId: tagId === ANY_VALUE ? undefined : [tagId],
    enabled: enabled === ANY_VALUE ? undefined : enabled === "true",
    q: q.trim() === "" ? undefined : q.trim(),
  };

  const { mockRoutes, loading, error, refresh, createMockRoute, updateMockRoute, deleteMockRoute } =
    useMockRoutes(filters);
  const { groups } = useGroups();
  const { tags } = useTags();

  const editingRoute = mockRoutes.find((route) => route.id === editingRouteId) ?? null;
  const conflictedRoute = conflict
    ? (mockRoutes.find((route) => route.id === conflict.routeId) ?? null)
    : null;

  function tagNamesFor(route: MockRoute): string {
    if (route.tagIds.length === 0) return "—";
    return route.tagIds.map((id) => tags.find((tag) => tag.id === id)?.name ?? id).join(", ");
  }

  /**
   * Unico punto da cui passano tutti gli update della route: allega sempre
   * `expectedVersion` (la `version` della route così com'è stata caricata) e
   * traduce un `409 STALE_VERSION` in uno stato di conflitto mostrato
   * all'utente, invece di un messaggio d'errore generico.
   */
  async function submitUpdate(
    route: MockRoute,
    input: Omit<UpdateMockRouteRequest, "expectedVersion">,
  ) {
    const result = await updateMockRoute(route.id, { ...input, expectedVersion: route.version });
    if (!result.ok && result.code === STALE_VERSION_ERROR_CODE) {
      setConflict({ routeId: route.id, currentVersion: result.currentVersion ?? null });
    }
    return result;
  }

  /** Scarta le modifiche locali non salvate e riparte dallo stato su server. */
  async function reloadAfterConflict(): Promise<void> {
    await refresh();
    setConflict(null);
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

      {conflict && (
        <div role="alert">
          <p>
            {conflictedRoute
              ? `La route ${conflictedRoute.method} ${conflictedRoute.path} è stata modificata da qualcun altro`
              : "Questa route è stata modificata da qualcun altro"}
            {conflict.currentVersion !== null
              ? ` (versione corrente: ${conflict.currentVersion})`
              : ""}
            : le tue modifiche non sono state salvate.
          </p>
          <button type="button" onClick={() => void reloadAfterConflict()}>
            Ricarica la versione corrente (scarta le mie modifiche)
          </button>
        </div>
      )}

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
                    onClick={() => void submitUpdate(route, { enabled: !route.enabled })}
                  >
                    {route.enabled ? "Disabilita" : "Abilita"}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setConflict(null);
                      setEditingRouteId(route.id);
                    }}
                  >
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
        <RouteEditor
          // La `version` fa parte della `key`: quando "Ricarica" (o qualunque
          // altro refresh) porta una versione diversa dal server, l'editor
          // viene rimontato sui valori correnti, scartando le modifiche
          // locali non salvate — il comportamento richiesto dal flow
          // "Modifica concorrente" del product-spec.
          key={`${editingRoute.id}:${editingRoute.version}`}
          groups={groups}
          tags={tags}
          initialValue={editingRoute}
          onSubmit={async (input) => {
            const result = await submitUpdate(editingRoute, input);
            if (result.ok) {
              setEditingRouteId(null);
            }
            return result;
          }}
          onCancel={() => {
            setConflict(null);
            setEditingRouteId(null);
          }}
        />
      ) : (
        <RouteEditor groups={groups} tags={tags} onSubmit={createMockRoute} />
      )}
    </section>
  );
}
