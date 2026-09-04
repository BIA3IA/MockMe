/**
 * Superficie UI minimale per le Mock Route (Milestone 3): lista (senza
 * filtri/ricerca, arrivano in M4) + form di creazione basilare. Toggle
 * enable/disable e delete inline nella lista per verificare rapidamente
 * l'invalidazione della router-cache lato Gateway.
 */
import { MockRouteForm } from "./MockRouteForm.js";
import { useMockRoutes } from "./use-mock-routes.js";

export function MockRoutesPanel(): JSX.Element {
  const { mockRoutes, loading, error, createMockRoute, updateMockRoute, deleteMockRoute } =
    useMockRoutes();

  return (
    <section>
      <h2>Mock Route</h2>
      {loading && <p>Caricamento…</p>}
      {error && <p role="alert">{error}</p>}
      {!loading && mockRoutes.length === 0 && <p>Nessuna mock route ancora creata.</p>}
      {!loading && mockRoutes.length > 0 && (
        <table>
          <thead>
            <tr>
              <th>Method</th>
              <th>Path</th>
              <th>Nome</th>
              <th>Status</th>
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
                <td>{route.enabled ? "Abilitata" : "Disabilitata"}</td>
                <td>
                  <button
                    type="button"
                    onClick={() => void updateMockRoute(route.id, { enabled: !route.enabled })}
                  >
                    {route.enabled ? "Disabilita" : "Abilita"}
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
      <MockRouteForm onSubmit={createMockRoute} />
    </section>
  );
}
