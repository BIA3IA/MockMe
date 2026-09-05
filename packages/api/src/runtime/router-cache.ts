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
 *
 * Dal Milestone 7 la cache contiene anche uno **snapshot dei sorgenti delle
 * Dynamic Rule** (`name -> sourceTs`), necessario a risolvere i placeholder
 * `{{name}}` nel body (vedi ./placeholder-resolver.ts). Vale per le rule la
 * stessa regola già valida per le route: sono una cache derivata, e ogni
 * mutazione del Control Plane su `/api/dynamic-rules` deve chiamare
 * `rebuildRouterCache()` dopo il commit e prima di rispondere al client.
 */
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import type { Context } from "hono";
import type { ContentfulStatusCode, StatusCode } from "hono/utils/http-status";
import { createMockRuleContext, type MockRuleContext } from "@mockme/shared";

// La forma errore standard `{ error: { code, message, details? } }` è una sola
// per tutto il prodotto (technical-spec, "Interfaces and contracts"): il
// Gateway riusa lo stesso helper del Control Plane invece di ricostruirne una
// copia che potrebbe divergere. `errors.ts` non ha dipendenze applicative
// (solo tipi di Hono), quindi l'import non crea alcun ciclo.
import { errorResponse } from "../control-plane/errors.js";
import { db } from "../db/client.js";
import { dynamicRules, mockRoutes } from "../db/schema.js";
import {
  resolveResponseBodyTemplate,
  templateContainsPlaceholder,
  type RuleSourceLookup,
} from "./placeholder-resolver.js";

export interface MockRouteHandlerConfig {
  id: string;
  method: string;
  path: string;
  statusCode: number;
  responseHeaders: Record<string, string>;
  /** `null`/`undefined` → nessun body scritto (es. per un 204). */
  responseBodyTemplate: unknown;
}

/** Esito della risoluzione dei placeholder, per il log strutturato (M7). */
interface PlaceholderLogOutcome {
  outcome: "resolved" | "error";
  /** Rule eseguite, in ordine e con ripetizioni (nessuna memoizzazione). */
  executedRules: string[];
  /** Presenti solo su `outcome: "error"`. */
  errorCode?: string;
  ruleName?: string;
  ruleErrorCode?: string;
}

export interface GatewayRequestLogEntry {
  timestamp: string;
  method: string;
  path: string;
  matchedRouteId: string;
  statusCode: number;
  durationMs: number;
  params: Record<string, string>;
  query: Record<string, string | string[]>;
  /**
   * Assente per una route senza placeholder: il campo distingue "route
   * statica" da "risoluzione eseguita", senza aggiungere rumore al caso più
   * frequente.
   */
  placeholders?: PlaceholderLogOutcome;
}

/**
 * Logging strutturato (stdout, JSON) per ogni richiesta *matched* del
 * Gateway (technical-spec, "Observability and operations"). Il formato dei
 * campi base (`timestamp`, `method`, `path`, `matchedRouteId`, `statusCode`,
 * `durationMs`) è scelto deliberatamente identico a quanto richiesto dal
 * futuro Request Inspector; il Milestone 7 lo ha esteso con `placeholders`
 * (esito della risoluzione, rule eseguite, rule coinvolta in un errore) come
 * previsto da docs/roadmap.md, Milestone 7, task 5 — estensione additiva, non
 * un ridisegno. Le richieste *non* matched restano con il comportamento 404 di
 * default di Hono, senza logging dedicato.
 */
function logGatewayRequest(entry: GatewayRequestLogEntry): void {
  console.log(JSON.stringify(entry));
}

/**
 * Opzioni di costruzione del router (Milestone 9). L'unico parametro esistente
 * è opzionale e il suo default riproduce **esattamente** il comportamento
 * precedente: il Gateway reale continua a chiamare `buildGatewayRouter(routes,
 * ruleSources)` senza terzo argomento e resta invariato (regressione fissata da
 * un test in test/router-cache.test.ts).
 */
export interface GatewayRouterOptions {
  /**
   * Destinazione del log strutturato di ogni richiesta *matched*. Default:
   * stdout in JSON (il comportamento del Gateway).
   *
   * Il Tester integrato (`./route-tester.ts`) esegue la stessa pipeline
   * in-process ma passa un collettore: (a) una chiamata del Tester **non deve**
   * comparire nel log del Gateway come se fosse traffico reale — quel log è già
   * progettato come sorgente del futuro Request Inspector, e una richiesta
   * simulata dalla dashboard vi apparirebbe indistinguibile da una vera; (b) il
   * campo `placeholders` dell'entry è la descrizione *strutturata* dell'esito
   * della risoluzione prodotta dalla pipeline stessa (rule eseguite, rule
   * coinvolta in un errore), che il Tester può quindi riportare all'utente
   * senza doverla dedurre ispezionando il body della risposta.
   */
  onRequestLog?: (entry: GatewayRequestLogEntry) => void;
}

/**
 * Query parameters (FR-05) nella forma dichiarata sia dal log sia da
 * `MockRuleContext`: un valore singolo resta una stringa, una chiave ripetuta
 * (`?tag=a&tag=b`) diventa un array. `c.req.queries()` è l'unica API di Hono
 * che espone i valori ripetuti; `c.req.query()` ne restituirebbe solo il primo.
 */
function readQuery(c: Context): Record<string, string | string[]> {
  const query: Record<string, string | string[]> = {};
  for (const [key, values] of Object.entries(c.req.queries())) {
    // `Object.defineProperty` e non `query[key] = ...`: una query string reale
    // può contenere `?__proto__=...` (nome di chiave arbitrario lato client),
    // e un assegnamento normale con quella chiave imposterebbe il prototype
    // dell'oggetto invece di crearvi una proprietà — la query verrebbe letta
    // come `{}` sia da una Dynamic Rule (`request.query`) sia dal log
    // strutturato, silenziosamente. Stesso principio già applicato in
    // ./placeholder-resolver.ts per le chiavi del template.
    Object.defineProperty(query, key, {
      value: values.length === 1 ? values[0] : values,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return query;
}

/**
 * Body della richiesta come lo vede una Dynamic Rule: il JSON parsato quando
 * il corpo è JSON valido, `null` in ogni altro caso (contratto dichiarato in
 * `MockRuleContext`, vedi packages/shared/src/rule-context.ts).
 *
 * Si legge il corpo come testo e lo si parsa qui, invece di usare
 * `c.req.json()`: il Gateway deve accettare qualunque content-type un client
 * reale gli mandi (compresi i casi in cui l'header manca o è sbagliato) e non
 * deve **mai** far fallire la richiesta perché il corpo non è JSON — quella
 * non è una condizione d'errore del mock, è solo un contesto in cui `body` non
 * è disponibile.
 */
async function readRequestBody(c: Context): Promise<unknown> {
  try {
    const raw = await c.req.text();
    if (raw.trim() === "") return null;
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/**
 * `MockRuleContext` reale costruito dalla richiesta HTTP in corso (FR-10). I
 * default di ogni campo vivono in `createMockRuleContext` (`@mockme/shared`),
 * unico posto che li conosce, condiviso con i test di M6 e con il Tester di M9.
 */
async function buildRuleContext(
  c: Context,
  params: Record<string, string>,
  query: Record<string, string | string[]>,
): Promise<MockRuleContext> {
  return createMockRuleContext({
    request: {
      method: c.req.method,
      path: c.req.path,
      params,
      query,
      // Copia in un oggetto ordinario: `c.req.header()` restituisce un oggetto
      // con prototype `null`, che non ha ragione di attraversare il confine
      // della sandbox in quella forma.
      headers: { ...c.req.header() },
      body: await readRequestBody(c),
    },
  });
}

/**
 * Costruisce una nuova istanza Hono a partire da un elenco di route (già
 * filtrate `enabled = true` dal chiamante) e dallo snapshot dei sorgenti delle
 * Dynamic Rule. Ogni handler estrae `params` e `query` (FR-04/FR-05) per il
 * logging e per il `MockRuleContext`; applica gli header e lo status code
 * configurati; risolve i placeholder `{{name}}` nel body (FR-09) prima di
 * scrivere la risposta.
 *
 * La presenza di placeholder nel template è decisa **qui, a tempo di build**,
 * non ad ogni richiesta: una route statica conserva esattamente l'handler
 * sincrono che aveva prima di M7 (nessuna lettura del body, nessun contesto
 * costruito, nessun accesso al motore delle rule, stesso output byte per byte).
 */
export function buildGatewayRouter(
  routes: MockRouteHandlerConfig[],
  ruleSources: RuleSourceLookup = new Map(),
  options: GatewayRouterOptions = {},
): Hono {
  const router = new Hono();
  const emitLog = options.onRequestLog ?? logGatewayRequest;

  for (const route of routes) {
    const hasBody = route.responseBodyTemplate !== null && route.responseBodyTemplate !== undefined;
    const isDynamic = hasBody && templateContainsPlaceholder(route.responseBodyTemplate);

    if (!isDynamic) {
      router.on(route.method, route.path, (c) => {
        const startedAt = Date.now();
        const params = c.req.param();
        const query = readQuery(c);

        const response = hasBody
          ? c.json(
              route.responseBodyTemplate,
              route.statusCode as ContentfulStatusCode,
              route.responseHeaders,
            )
          : c.body(null, route.statusCode as StatusCode, route.responseHeaders);

        emitLog({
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
      continue;
    }

    router.on(route.method, route.path, async (c) => {
      const startedAt = Date.now();
      const params = c.req.param();
      const query = readQuery(c);

      const context = await buildRuleContext(c, params, query);
      const resolution = await resolveResponseBodyTemplate(
        route.responseBodyTemplate,
        context,
        ruleSources,
      );

      if (!resolution.ok) {
        // Errore controllato, non un'eccezione propagata né un body rotto: la
        // richiesta fallisce con la forma errore standard e il processo resta
        // integro (FR-12). L'isolate della rule è già stato distrutto
        // dall'executor, quindi nessuna richiesta successiva è influenzata.
        const response = errorResponse(c, 500, resolution.error.code, resolution.error.message, {
          ruleName: resolution.error.ruleName,
          ...(resolution.error.ruleErrorCode !== undefined
            ? { ruleErrorCode: resolution.error.ruleErrorCode }
            : {}),
        });

        emitLog({
          timestamp: new Date().toISOString(),
          method: c.req.method,
          path: c.req.path,
          matchedRouteId: route.id,
          statusCode: 500,
          durationMs: Date.now() - startedAt,
          params,
          query,
          placeholders: {
            outcome: "error",
            executedRules: resolution.executedRules,
            errorCode: resolution.error.code,
            ruleName: resolution.error.ruleName,
            ...(resolution.error.ruleErrorCode !== undefined
              ? { ruleErrorCode: resolution.error.ruleErrorCode }
              : {}),
          },
        });

        return response;
      }

      const response = c.json(
        resolution.value,
        route.statusCode as ContentfulStatusCode,
        route.responseHeaders,
      );

      emitLog({
        timestamp: new Date().toISOString(),
        method: c.req.method,
        path: c.req.path,
        matchedRouteId: route.id,
        statusCode: route.statusCode,
        durationMs: Date.now() - startedAt,
        params,
        query,
        placeholders: { outcome: "resolved", executedRules: resolution.executedRules },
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
 *
 * Legge anche i sorgenti delle Dynamic Rule: dal Milestone 7 fanno parte dello
 * stesso snapshot, perché il body di una route può dipenderne. Le due letture
 * non sono in una transazione comune — non serve: il router viene sostituito
 * in un solo assegnamento, quindi il Gateway vede sempre una coppia
 * route/rule interamente proveniente da questa ricostruzione, e ogni mutazione
 * successiva ne innescherà comunque un'altra.
 */
export async function rebuildRouterCache(): Promise<void> {
  const [rows, ruleRows] = await Promise.all([
    db
      .select({
        id: mockRoutes.id,
        method: mockRoutes.method,
        path: mockRoutes.path,
        statusCode: mockRoutes.statusCode,
        responseHeaders: mockRoutes.responseHeaders,
        responseBodyTemplate: mockRoutes.responseBodyTemplate,
      })
      .from(mockRoutes)
      .where(eq(mockRoutes.enabled, true)),
    db.select({ name: dynamicRules.name, sourceTs: dynamicRules.sourceTs }).from(dynamicRules),
  ]);

  currentRouter = buildGatewayRouter(
    rows.map((row) => ({
      ...row,
      responseHeaders: row.responseHeaders as Record<string, string>,
    })),
    new Map(ruleRows.map((row) => [row.name, row.sourceTs])),
  );
}
