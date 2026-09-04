/**
 * Router-cache del Mock Gateway ("rebuild-and-swap", vedi docs/technical-spec.md,
 * sezioni "Data flow / state ownership" e "Decisions and alternatives": router
 * del Gateway ricostruito e sostituito atomicamente ad ogni mutazione,
 * costruito sopra il router nativo di Hono).
 *
 * Il database Postgres è l'unica fonte di verità; questo modulo mantiene una
 * cache derivata, mai autoritativa, del router Hono compilato dalle mock
 * route `enabled = true`. Ogni operazione della Management API che cambia lo
 * stato "attivo" di una route (create/update/enable/disable/delete) deve
 * chiamare `rebuildRouterCache()` DOPO che la scrittura su DB è andata a buon
 * fine, PRIMA di rispondere con successo al client — così una richiesta
 * successiva al Gateway vede sempre lo stato aggiornato in questo processo
 * (limite noto e documentato: la cache è per-processo, vedi technical-spec,
 * "Performance / concurrency / scaling").
 *
 * `buildGatewayRouter` è volutamente una funzione pura (nessun accesso a DB):
 * separata da `rebuildRouterCache` per essere testabile senza Postgres reale
 * (vedi test/router-cache.test.ts).
 */
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import type { ContentfulStatusCode, StatusCode } from "hono/utils/http-status";

import { db } from "../db/client.js";
import { mockRoutes } from "../db/schema.js";

export interface MockRouteHandlerConfig {
  id: string;
  method: string;
  path: string;
  statusCode: number;
  responseHeaders: Record<string, string>;
  /** `null`/`undefined` → nessun body scritto (es. per un 204). */
  responseBodyTemplate: unknown;
}

interface GatewayRequestLogEntry {
  timestamp: string;
  method: string;
  path: string;
  matchedRouteId: string;
  statusCode: number;
  durationMs: number;
  params: Record<string, string>;
  query: Record<string, string | string[]>;
}

/**
 * Logging strutturato (stdout, JSON) per ogni richiesta *matched* del
 * Gateway (technical-spec, "Observability and operations"). Il formato dei
 * campi base (`timestamp`, `method`, `path`, `matchedRouteId`, `statusCode`,
 * `durationMs`) è scelto deliberatamente identico a quanto richiesto dal
 * futuro Request Inspector; il Milestone 7 estenderà questa funzione con
 * l'esito della risoluzione placeholder, senza ridisegnarla. Le richieste
 * *non* matched restano con il comportamento 404 di default di Hono, senza
 * logging dedicato in questo milestone.
 */
function logGatewayRequest(entry: GatewayRequestLogEntry): void {
  console.log(JSON.stringify(entry));
}

/**
 * Costruisce una nuova istanza Hono a partire da un elenco di route (già
 * filtrate `enabled = true` dal chiamante). Ogni handler estrae `params` e
 * `query` (FR-04/FR-05) per il logging e per il futuro `MockRuleContext`
 * (Milestone 6/7); applica gli header e lo status code configurati; scrive
 * il body JSON esattamente come salvato — NESSUNA risoluzione di placeholder
 * `{{name}}` in questo milestone (arriva in Milestone 7): un body che
 * contiene placeholder letterali viene restituito così com'è.
 */
export function buildGatewayRouter(routes: MockRouteHandlerConfig[]): Hono {
  const router = new Hono();

  for (const route of routes) {
    router.on(route.method, route.path, (c) => {
      const startedAt = Date.now();
      const params = c.req.param();
      const query = c.req.query();

      const hasBody =
        route.responseBodyTemplate !== null && route.responseBodyTemplate !== undefined;

      const response = hasBody
        ? c.json(
            route.responseBodyTemplate,
            route.statusCode as ContentfulStatusCode,
            route.responseHeaders,
          )
        : c.body(null, route.statusCode as StatusCode, route.responseHeaders);

      logGatewayRequest({
        timestamp: new Date().toISOString(),
        method: c.req.method,
        path: c.req.path,
        matchedRouteId: route.id,
        statusCode: route.statusCode,
        durationMs: Date.now() - startedAt,
        params,
        query,
      });

      return response;
    });
  }

  return router;
}

let currentRouter: Hono = buildGatewayRouter([]);

/** Riferimento sempre aggiornato al router corrente, usato dal Gateway ad ogni richiesta. */
export function getGatewayRouter(): Hono {
  return currentRouter;
}

/**
 * Ricostruisce la cache da DB e la sostituisce atomicamente (riassegnazione
 * di riferimento: nessuna finestra in cui `getGatewayRouter()` possa
 * restituire uno stato parzialmente aggiornato).
 */
export async function rebuildRouterCache(): Promise<void> {
  const rows = await db
    .select({
      id: mockRoutes.id,
      method: mockRoutes.method,
      path: mockRoutes.path,
      statusCode: mockRoutes.statusCode,
      responseHeaders: mockRoutes.responseHeaders,
      responseBodyTemplate: mockRoutes.responseBodyTemplate,
    })
    .from(mockRoutes)
    .where(eq(mockRoutes.enabled, true));

  currentRouter = buildGatewayRouter(
    rows.map((row) => ({
      ...row,
      responseHeaders: row.responseHeaders as Record<string, string>,
    })),
  );
}
