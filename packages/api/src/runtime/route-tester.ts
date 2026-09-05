/**
 * Tester integrato (Milestone 9, FR-20): esegue una Mock Route già salvata con
 * input forniti dall'utente e ne restituisce la risposta che il Mock Gateway
 * reale avrebbe prodotto.
 *
 * ## Perché non c'è una pipeline separata
 * Il technical-spec è esplicito ("Data flow / state ownership"): «Il Tester non
 * ha uno stato separato: esegue la stessa pipeline di matching/esecuzione del
 * Gateway, chiamata in-process dalla Management API (nessuna duplicazione di
 * logica)». Questo modulo prende quel vincolo alla lettera: **non**
 * ricostruisce il contesto della rule, non riapplica status/header, non
 * reimplementa la forma dell'errore. Costruisce una `Request` sintetica dagli
 * input dell'utente e la fa attraversare un router creato con lo stesso
 * `buildGatewayRouter` del Gateway (`./router-cache.ts`), popolato con la sola
 * route sotto test.
 *
 * Conseguenze volute:
 * - `MockRuleContext` (method, path concreto, params, query con chiavi
 *   ripetute, header in minuscolo, body JSON o `null`) è prodotto dallo stesso
 *   codice che lo produce per una richiesta reale: non può divergere.
 * - status, header e body — compreso il `content-type` aggiunto da Hono e la
 *   serializzazione JSON esatta — sono quelli veri, byte per byte.
 * - un errore di rule esce già nella forma errore standard del Gateway
 *   (`500 { error: { code, message, details: { ruleName, ruleErrorCode } } }`),
 *   senza che questo modulo debba saperla riprodurre.
 *
 * Non passa comunque da una richiesta HTTP reale sulla porta del Gateway
 * (requisito esplicito del milestone): `router.fetch(request)` è una chiamata
 * di funzione in-process, nessun socket viene aperto.
 *
 * ## Freschezza dei dati
 * La route e i sorgenti delle rule sono letti **da DB ad ogni test**, non dallo
 * snapshot in memoria della router-cache. La cache è corretta per il Gateway
 * (ogni mutazione del Control Plane la ricostruisce prima di rispondere), ma il
 * Tester è lo strumento che l'utente usa proprio quando sospetta che qualcosa
 * non torni: farlo leggere da una cache renderebbe impossibile distinguere "la
 * mia rule è sbagliata" da "sto guardando uno snapshot vecchio". Il costo è una
 * query in più su un'azione manuale ed esplicita.
 *
 * ## Divergenze note e dichiarate rispetto a una chiamata reale
 * 1. **Route disabilitata**: il Gateway risponderebbe `404` (una route
 *    disabilitata è "nessun match"). Il Tester la esegue comunque — testare una
 *    route mentre la si sta ancora scrivendo è il caso d'uso normale — e lo
 *    segnala con un `warning` esplicito.
 * 2. **Body su `GET`**: le API di `fetch`/`undici` vietano un body su
 *    `GET`/`HEAD`, mentre `curl` può inviarlo. Il body viene quindi ignorato su
 *    `GET` e segnalato con un `warning`, invece di rifiutare il test.
 * 3. **Header impliciti**: una richiesta reale porta con sé `host`,
 *    `user-agent`, `accept`… Il Tester invia esattamente e solo gli header
 *    indicati dall'utente (più un `content-type: application/json` di default
 *    quando c'è un body): il test è riproducibile, ma una rule che legge un
 *    header aggiunto dal client reale vedrà un valore diverso.
 */
import { and, eq, inArray } from "drizzle-orm";
import {
  extractPathParamNames,
  readPathParamValue,
  substitutePathParams,
  type TestMockRouteResult,
} from "@mockme/shared";

import { db } from "../db/client.js";
import { dynamicRules } from "../db/schema.js";
import { collectPlaceholderNames, type RuleSourceLookup } from "./placeholder-resolver.js";
import {
  buildGatewayRouter,
  type GatewayRequestLogEntry,
  type MockRouteHandlerConfig,
} from "./router-cache.js";

/** Route sotto test, così come letta da DB. */
export interface RouteUnderTest extends MockRouteHandlerConfig {
  enabled: boolean;
}

export interface RouteTestInput {
  params: Record<string, string>;
  query: Record<string, string | string[]>;
  headers: Record<string, string>;
  /** `undefined` (o `null`) → nessun body inviato. */
  body?: unknown;
}

export const MISSING_PATH_PARAMS_ERROR_CODE = "MISSING_PATH_PARAMS";
export const INVALID_TEST_REQUEST_ERROR_CODE = "INVALID_TEST_REQUEST";

export type RouteTestOutcome =
  | { ok: true; result: TestMockRouteResult }
  | {
      ok: false;
      error: {
        code: typeof MISSING_PATH_PARAMS_ERROR_CODE | typeof INVALID_TEST_REQUEST_ERROR_CODE;
        message: string;
        details?: unknown;
      };
    };

/** Query string con supporto per chiavi ripetute (`?tag=a&tag=b`, FR-05). */
function buildQueryString(query: Record<string, string | string[]>): string {
  const search = new URLSearchParams();
  for (const key of Object.keys(query)) {
    const value = query[key];
    if (Array.isArray(value)) {
      for (const item of value) search.append(key, item);
    } else {
      search.append(key, value);
    }
  }
  const serialized = search.toString();
  return serialized === "" ? "" : `?${serialized}`;
}

/**
 * Esegue la route sotto test. Non lancia per cause imputabili all'input
 * dell'utente: le restituisce come `ok: false` perché il chiamante le mappi
 * sulla forma errore standard.
 */
export async function executeRouteTest(
  route: RouteUnderTest,
  input: RouteTestInput,
  ruleSources: RuleSourceLookup,
): Promise<RouteTestOutcome> {
  const warnings: string[] = [];

  // Path parameter mancanti: un `/users/:id` senza `id` non produrrebbe un URL
  // sensato (né un match). È un errore dell'input di test, non un esito del
  // mock: va segnalato come tale, con l'elenco esatto di ciò che manca.
  // `readPathParamValue` (non `input.params[name]` diretto): un nome come
  // `constructor` altrimenti leggerebbe la proprietà ereditata da
  // `Object.prototype` (mai `undefined`) e il controllo lascerebbe passare un
  // parametro mai fornito dall'utente.
  const requiredParams = extractPathParamNames(route.path);
  const missingParams = requiredParams.filter((name) => {
    const value = readPathParamValue(input.params, name);
    return value === undefined || value === "";
  });
  if (missingParams.length > 0) {
    return {
      ok: false,
      error: {
        code: MISSING_PATH_PARAMS_ERROR_CODE,
        message: `Valori mancanti per i path parameter: ${missingParams.join(", ")}.`,
        details: { missingParams },
      },
    };
  }

  if (!route.enabled) {
    warnings.push(
      "La route è disabilitata: il Mock Gateway reale risponderebbe 404. Il Tester la esegue comunque per permetterti di verificarla prima di attivarla.",
    );
  }

  const concretePath = substitutePathParams(route.path, input.params);
  const url = `http://mockme.test${concretePath}${buildQueryString(input.query)}`;

  // Nomi degli header in minuscolo come li vedrebbe il Gateway (`c.req.header()`
  // restituisce sempre nomi minuscoli): normalizzarli qui evita che due varianti
  // di maiuscole/minuscole finiscano per sovrascriversi in modo diverso da come
  // farebbe un client reale.
  const headers = new Headers();
  let headersError: string | null = null;
  for (const key of Object.keys(input.headers)) {
    try {
      headers.set(key.toLowerCase(), input.headers[key]);
    } catch {
      headersError = `Header non valido: "${key}". Nome o valore contengono caratteri non ammessi in una richiesta HTTP.`;
      break;
    }
  }
  if (headersError !== null) {
    return {
      ok: false,
      error: { code: INVALID_TEST_REQUEST_ERROR_CODE, message: headersError },
    };
  }

  // `null` e `undefined` sono equivalenti a "nessun body": il Gateway parserebbe
  // comunque un body `null` come `null` (vedi `readRequestBody`), quindi non
  // c'è alcuna differenza osservabile per la rule.
  const hasBody = input.body !== undefined && input.body !== null;
  const methodForbidsBody = route.method === "GET" || route.method === "HEAD";
  let serializedBody: string | undefined;
  if (hasBody) {
    if (methodForbidsBody) {
      warnings.push(
        `Il body non viene inviato su una richiesta ${route.method}: la specifica di fetch lo vieta. La rule vedrà request.body === null.`,
      );
    } else {
      serializedBody = JSON.stringify(input.body);
      if (!headers.has("content-type")) {
        headers.set("content-type", "application/json");
      }
    }
  }

  let request: Request;
  try {
    request = new Request(url, {
      method: route.method,
      headers,
      ...(serializedBody !== undefined ? { body: serializedBody } : {}),
    });
  } catch (error) {
    return {
      ok: false,
      error: {
        code: INVALID_TEST_REQUEST_ERROR_CODE,
        message: `Impossibile costruire la richiesta di test: ${error instanceof Error ? error.message : String(error)}`,
      },
    };
  }

  // Il log strutturato viene **raccolto**, non scritto su stdout: una chiamata
  // del Tester non è traffico del Gateway e non deve comparire nel suo log
  // (vedi `GatewayRouterOptions.onRequestLog`). L'entry è anche la fonte
  // strutturata dell'esito della risoluzione dei placeholder: rule eseguite e
  // rule coinvolta in un errore arrivano da lì, non da un'ispezione del body.
  // Array e non una variabile riassegnata: l'analisi di flusso di TypeScript
  // non sa che una callback è stata invocata e restringerebbe il tipo a `null`.
  const collectedLog: GatewayRequestLogEntry[] = [];
  const router = buildGatewayRouter([route], ruleSources, {
    onRequestLog: (logEntry) => collectedLog.push(logEntry),
  });

  const startedAt = Date.now();
  const response = await router.fetch(request);
  const elapsedMs = Date.now() - startedAt;
  const entry = collectedLog[0] ?? null;

  const rawText = await response.text();
  let parsedBody: unknown = null;
  if (rawText !== "") {
    try {
      parsedBody = JSON.parse(rawText);
    } catch {
      parsedBody = null;
    }
  }

  // Difesa in profondità: il router contiene esattamente la route sotto test e
  // il path è costruito dal suo stesso pattern, quindi il match non può
  // mancare. Se accadesse (path con costrutti che il Tester non sa
  // materializzare, es. un wildcard), è preferibile un errore esplicito a un
  // risultato silenziosamente vuoto.
  if (entry === null) {
    return {
      ok: false,
      error: {
        code: INVALID_TEST_REQUEST_ERROR_CODE,
        message: `La richiesta di test su "${concretePath}" non corrisponde al path della route ("${route.path}").`,
      },
    };
  }

  const placeholders = entry.placeholders;
  const isRuleError = placeholders?.outcome === "error";

  return {
    ok: true,
    result: {
      outcome: isRuleError ? "ruleError" : "success",
      request: {
        method: route.method as TestMockRouteResult["request"]["method"],
        path: concretePath,
      },
      status: response.status,
      headers: Object.fromEntries(response.headers.entries()),
      body: parsedBody,
      bodyText: rawText === "" ? null : rawText,
      executedRules: placeholders?.executedRules ?? [],
      ...(isRuleError && placeholders?.ruleName !== undefined
        ? {
            ruleError: {
              code: placeholders.errorCode ?? "RULE_EXECUTION_ERROR",
              // Il messaggio leggibile è quello già scritto nel body dalla
              // forma errore standard del Gateway: nessuna seconda formulazione
              // che possa divergere da quella servita a un client reale.
              message: extractErrorMessage(parsedBody),
              ruleName: placeholders.ruleName,
              ...(placeholders.ruleErrorCode !== undefined
                ? { ruleErrorCode: placeholders.ruleErrorCode }
                : {}),
            },
          }
        : {}),
      warnings,
      durationMs: entry.durationMs > 0 ? entry.durationMs : elapsedMs,
    },
  };
}

/** Messaggio della forma errore standard, se il body ne ha la forma. */
function extractErrorMessage(body: unknown): string {
  if (typeof body === "object" && body !== null && "error" in body) {
    const error = (body as { error?: unknown }).error;
    if (typeof error === "object" && error !== null && "message" in error) {
      const message = (error as { message?: unknown }).message;
      if (typeof message === "string") return message;
    }
  }
  return "Esecuzione della dynamic rule non riuscita.";
}

/**
 * Sorgenti freschi delle sole rule referenziate dal template, limitati
 * all'environment della route.
 *
 * Lo scoping per environment è più stretto della lettura globale che fa
 * `rebuildRouterCache` (che carica tutte le rule senza filtro): con
 * l'environment singleton dell'MVP i due insiemi coincidono, quindi Tester e
 * Gateway restano identici; se un giorno gli environment diventassero più di
 * uno, questa query resterebbe corretta e sarebbe la router-cache a dover
 * essere ristretta.
 */
export async function loadRuleSourcesForTemplate(
  environmentId: string,
  template: unknown,
): Promise<RuleSourceLookup> {
  const names = [...collectPlaceholderNames(template)];
  if (names.length === 0) return new Map();

  const rows = await db
    .select({ name: dynamicRules.name, sourceTs: dynamicRules.sourceTs })
    .from(dynamicRules)
    .where(and(eq(dynamicRules.environmentId, environmentId), inArray(dynamicRules.name, names)));

  return new Map(rows.map((row) => [row.name, row.sourceTs]));
}
