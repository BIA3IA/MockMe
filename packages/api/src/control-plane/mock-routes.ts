/**
 * CRUD di Mock Route (Milestone 3, esteso in Milestone 4 con Group/Tag e
 * ricerca/filtri). Vedi docs/technical-spec.md, sezione "Interfaces and
 * contracts", e docs/product-spec.md, FR-02..FR-07, FR-14..FR-17.
 *
 * Dynamic Rules non fanno parte di questo milestone (arrivano in M6/M7).
 *
 * A partire dal Milestone 5 la `PATCH` applica la concorrenza ottimistica
 * (FR-21): il client invia `expectedVersion` e l'update è condizionato
 * atomicamente su di essa a livello DB (vedi ./optimistic-update.ts).
 *
 * Nota RPC: tutte le route sono registrate incatenando le chiamate
 * direttamente sull'istanza, come richiesto da Hono per un'inferenza
 * corretta di `AppType` (vedi packages/api/src/control-plane/management.ts).
 */
import { and, eq, getTableColumns, ilike, inArray, ne, or } from "drizzle-orm";
import type { InferSelectModel, SQL } from "drizzle-orm";
import { Hono } from "hono";
import type { Context } from "hono";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import {
  createMockRouteRequestSchema,
  listMockRoutesQuerySchema,
  testMockRouteRequestSchema,
  updateMockRouteRequestSchema,
  type MockRoute,
} from "@mockme/shared";

import { db } from "../db/client.js";
import { getEnvironmentId } from "../db/environment.js";
import { groups, mockRouteTags, mockRoutes, tags } from "../db/schema.js";
import { executeRouteTest, loadRuleSourcesForTemplate } from "../runtime/route-tester.js";
import { rebuildRouterCache } from "../runtime/router-cache.js";
import type { AuthVariables } from "./auth-middleware.js";
import { errorResponse } from "./errors.js";
import { staleVersionResponse, updateWithVersionCheck } from "./optimistic-update.js";

type MockRouteRow = InferSelectModel<typeof mockRoutes> & { groupName?: string | null };

const idParamSchema = z.object({ id: z.string().uuid("Id non valido.") });

const DUPLICATE_ACTIVE_ROUTE_MESSAGE =
  "Esiste già una route attiva con lo stesso method e path in questo environment.";
const MOCK_ROUTE_NOT_FOUND_MESSAGE = "Mock route non trovata.";
const INVALID_GROUP_MESSAGE = "Il group indicato non esiste in questo environment.";
const INVALID_TAGS_MESSAGE = "Uno o più tag indicati non esistono in questo environment.";

/**
 * Codice Postgres per violazione di vincolo di unicità (usato anche da
 * `scripts/create-user.ts`): seconda linea di difesa contro la race
 * condition tra due creazioni/abilitazioni concorrenti, dietro l'indice
 * unico parziale `mock_routes_active_method_path_idx` (vedi
 * packages/api/src/db/schema.ts).
 */
function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === "object" && error !== null && (error as { code?: string }).code === "23505"
  );
}

function duplicateActiveRouteResponse(c: Context) {
  return errorResponse(c, 409, "DUPLICATE_ACTIVE_ROUTE", DUPLICATE_ACTIVE_ROUTE_MESSAGE);
}

/**
 * Verifica applicativa (prima linea di difesa, messaggio d'errore pulito)
 * che non esista già un'altra route attiva con lo stesso (method, path)
 * nello stesso environment (FR-03).
 */
async function findActiveDuplicate(
  environmentId: string,
  method: string,
  path: string,
  excludeRouteId?: string,
): Promise<Pick<MockRouteRow, "id"> | null> {
  const conditions = [
    eq(mockRoutes.environmentId, environmentId),
    eq(mockRoutes.method, method),
    eq(mockRoutes.path, path),
    eq(mockRoutes.enabled, true),
  ];
  if (excludeRouteId) {
    conditions.push(ne(mockRoutes.id, excludeRouteId));
  }

  const [existing] = await db
    .select({ id: mockRoutes.id })
    .from(mockRoutes)
    .where(and(...conditions))
    .limit(1);
  return existing ?? null;
}

/**
 * Verifica che il group esista in questo environment e ne restituisce il
 * nome (FR-14) — usato sia per la validazione sia per popolare `groupName`
 * nella risposta, senza una seconda query di lookup separata.
 */
async function findGroupName(environmentId: string, groupId: string): Promise<string | null> {
  const [row] = await db
    .select({ name: groups.name })
    .from(groups)
    .where(and(eq(groups.id, groupId), eq(groups.environmentId, environmentId)))
    .limit(1);
  return row?.name ?? null;
}

/** Verifica che tutti i tag indicati esistano in questo environment (FR-14). */
async function allTagsExist(environmentId: string, tagIds: string[]): Promise<boolean> {
  if (tagIds.length === 0) return true;
  const rows = await db
    .select({ id: tags.id })
    .from(tags)
    .where(and(inArray(tags.id, tagIds), eq(tags.environmentId, environmentId)));
  return rows.length === tagIds.length;
}

/**
 * Sostituisce l'intero set di associazioni `mock_route_tags` di una route
 * (delete-all-insert-all in transazione): un "set diff" letterale non è
 * necessario, il risultato su DB è identico e il codice resta più semplice
 * (docs/roadmap.md, Milestone 4).
 */
async function syncMockRouteTags(mockRouteId: string, tagIds: string[]): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.delete(mockRouteTags).where(eq(mockRouteTags.mockRouteId, mockRouteId));
    if (tagIds.length > 0) {
      await tx.insert(mockRouteTags).values(tagIds.map((tagId) => ({ mockRouteId, tagId })));
    }
  });
}

/** Mappa routeId -> tagIds per un insieme di route, in un'unica query. */
async function fetchTagIdsByRoute(routeIds: string[]): Promise<Map<string, string[]>> {
  const tagIdsByRoute = new Map<string, string[]>();
  if (routeIds.length === 0) return tagIdsByRoute;

  const rows = await db
    .select({ mockRouteId: mockRouteTags.mockRouteId, tagId: mockRouteTags.tagId })
    .from(mockRouteTags)
    .where(inArray(mockRouteTags.mockRouteId, routeIds));

  for (const row of rows) {
    const existing = tagIdsByRoute.get(row.mockRouteId);
    if (existing) {
      existing.push(row.tagId);
    } else {
      tagIdsByRoute.set(row.mockRouteId, [row.tagId]);
    }
  }
  return tagIdsByRoute;
}

/**
 * Ricostruisce uno dei record di input del Tester (`params`/`query`/`headers`)
 * dal JSON **grezzo** della richiesta invece che dal risultato di Zod.
 *
 * Motivo puntuale: `z.record(...)` scarta silenziosamente una chiave
 * `__proto__`, mentre `JSON.parse` la conserva come proprietà propria e il Mock
 * Gateway reale la preserva fino alla Dynamic Rule (fix del Milestone 7 in
 * ../runtime/router-cache.ts, dopo il rilievo di Codex). Senza questa
 * ricostruzione il Tester direbbe "la tua rule non riceve `__proto__`" mentre
 * il Gateway gliela consegna: esattamente la divergenza che il milestone vieta.
 *
 * La validazione di forma resta quella di Zod (che ha già rifiutato la
 * richiesta se un valore non è del tipo atteso); qui si riapplica solo un
 * type-guard alle chiavi che Zod non ha potuto vedere, e si usa
 * `Object.defineProperty` per non ricadere nello stesso problema in scrittura.
 */
function rebuildRawRecord<T>(
  rawBody: unknown,
  field: "params" | "query" | "headers",
  guard: (value: unknown) => value is T,
  fallback: Record<string, T>,
): Record<string, T> {
  if (typeof rawBody !== "object" || rawBody === null) return fallback;
  const rawField = (rawBody as Record<string, unknown>)[field];
  if (typeof rawField !== "object" || rawField === null || Array.isArray(rawField)) {
    return fallback;
  }

  const rebuilt: Record<string, T> = {};
  for (const key of Object.getOwnPropertyNames(rawField)) {
    const value = (rawField as Record<string, unknown>)[key];
    if (!guard(value)) continue;
    Object.defineProperty(rebuilt, key, {
      value,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return rebuilt;
}

function isString(value: unknown): value is string {
  return typeof value === "string";
}

function isStringOrStringArray(value: unknown): value is string | string[] {
  return (
    typeof value === "string" ||
    (Array.isArray(value) && value.every((item) => typeof item === "string"))
  );
}

/**
 * Body JSON già parsato della richiesta corrente. Hono lo tiene in cache dopo
 * la validazione (`zValidator` ha già chiamato `c.req.json()`), quindi questa
 * seconda lettura non ri-consuma lo stream.
 */
async function readRawJsonBody(c: Context): Promise<unknown> {
  try {
    return await c.req.json();
  } catch {
    return null;
  }
}

function serializeMockRoute(row: MockRouteRow, tagIds: string[]): MockRoute {
  return {
    id: row.id,
    environmentId: row.environmentId,
    method: row.method as MockRoute["method"],
    path: row.path,
    name: row.name,
    enabled: row.enabled,
    statusCode: row.statusCode,
    responseHeaders: row.responseHeaders as Record<string, string>,
    responseBodyTemplate: row.responseBodyTemplate ?? null,
    groupId: row.groupId,
    groupName: row.groupName ?? null,
    tagIds,
    version: row.version,
    createdBy: row.createdBy,
    updatedBy: row.updatedBy,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export const mockRoutesRoutes = new Hono<{ Variables: AuthVariables }>()
  .get(
    "/",
    zValidator("query", listMockRoutesQuerySchema, (result, c) => {
      if (!result.success) {
        return errorResponse(
          c,
          400,
          "VALIDATION_ERROR",
          "Richiesta non valida.",
          result.error.issues,
        );
      }
    }),
    async (c) => {
      const query = c.req.valid("query");
      const environmentId = await getEnvironmentId();

      const conditions: SQL[] = [eq(mockRoutes.environmentId, environmentId)];
      if (query.method) {
        conditions.push(eq(mockRoutes.method, query.method));
      }
      if (query.groupId) {
        conditions.push(eq(mockRoutes.groupId, query.groupId));
      }
      if (query.enabled !== undefined) {
        conditions.push(eq(mockRoutes.enabled, query.enabled === "true"));
      }
      if (query.q) {
        const like = `%${query.q}%`;
        conditions.push(or(ilike(mockRoutes.path, like), ilike(mockRoutes.name, like))!);
      }

      // Filtro per tag (FR-15): una route matcha se ha almeno uno dei tag
      // indicati (OR sui tag, AND con gli altri filtri). Risolto con una
      // query separata (più semplice/leggibile di un join+DISTINCT) che
      // restringe l'elenco di id di route ammesse.
      if (query.tagId && query.tagId.length > 0) {
        const matchingRouteIds = await db
          .selectDistinct({ mockRouteId: mockRouteTags.mockRouteId })
          .from(mockRouteTags)
          .where(inArray(mockRouteTags.tagId, query.tagId));
        if (matchingRouteIds.length === 0) {
          return c.json({ mockRoutes: [] });
        }
        conditions.push(
          inArray(
            mockRoutes.id,
            matchingRouteIds.map((row) => row.mockRouteId),
          ),
        );
      }

      const rows = await db
        .select({ ...getTableColumns(mockRoutes), groupName: groups.name })
        .from(mockRoutes)
        .leftJoin(groups, eq(mockRoutes.groupId, groups.id))
        .where(and(...conditions));

      const tagIdsByRoute = await fetchTagIdsByRoute(rows.map((row) => row.id));

      return c.json({
        mockRoutes: rows.map((row) => serializeMockRoute(row, tagIdsByRoute.get(row.id) ?? [])),
      });
    },
  )
  .post(
    "/",
    zValidator("json", createMockRouteRequestSchema, (result, c) => {
      if (!result.success) {
        return errorResponse(
          c,
          400,
          "VALIDATION_ERROR",
          "Richiesta non valida.",
          result.error.issues,
        );
      }
    }),
    async (c) => {
      const input = c.req.valid("json");
      const user = c.get("user");
      const environmentId = await getEnvironmentId();

      if (input.enabled) {
        const duplicate = await findActiveDuplicate(environmentId, input.method, input.path);
        if (duplicate) {
          return duplicateActiveRouteResponse(c);
        }
      }

      let groupName: string | null = null;
      if (input.groupId) {
        groupName = await findGroupName(environmentId, input.groupId);
        if (groupName === null) {
          return errorResponse(c, 400, "INVALID_GROUP", INVALID_GROUP_MESSAGE);
        }
      }
      const tagIds = input.tagIds ?? [];
      if (!(await allTagsExist(environmentId, tagIds))) {
        return errorResponse(c, 400, "INVALID_TAGS", INVALID_TAGS_MESSAGE);
      }

      try {
        const [created] = await db
          .insert(mockRoutes)
          .values({
            environmentId,
            method: input.method,
            path: input.path,
            name: input.name ?? null,
            enabled: input.enabled,
            statusCode: input.statusCode,
            responseHeaders: input.responseHeaders,
            responseBodyTemplate: input.responseBodyTemplate ?? null,
            groupId: input.groupId ?? null,
            createdBy: user.id,
            updatedBy: user.id,
          })
          .returning();

        if (tagIds.length > 0) {
          await syncMockRouteTags(created.id, tagIds);
        }

        // Invalidazione DOPO il commit su DB, PRIMA di rispondere con successo
        // (docs/technical-spec.md, "Data flow / state ownership").
        await rebuildRouterCache();

        return c.json({ mockRoute: serializeMockRoute({ ...created, groupName }, tagIds) }, 201);
      } catch (error) {
        if (isUniqueViolation(error)) {
          return duplicateActiveRouteResponse(c);
        }
        throw error;
      }
    },
  )
  .get(
    "/:id",
    zValidator("param", idParamSchema, (result, c) => {
      if (!result.success) {
        return errorResponse(
          c,
          400,
          "VALIDATION_ERROR",
          "Richiesta non valida.",
          result.error.issues,
        );
      }
    }),
    async (c) => {
      const { id } = c.req.valid("param");
      const [row] = await db
        .select({ ...getTableColumns(mockRoutes), groupName: groups.name })
        .from(mockRoutes)
        .leftJoin(groups, eq(mockRoutes.groupId, groups.id))
        .where(eq(mockRoutes.id, id))
        .limit(1);
      if (!row) {
        return errorResponse(c, 404, "MOCK_ROUTE_NOT_FOUND", MOCK_ROUTE_NOT_FOUND_MESSAGE);
      }
      const tagIdsByRoute = await fetchTagIdsByRoute([row.id]);
      return c.json({ mockRoute: serializeMockRoute(row, tagIdsByRoute.get(row.id) ?? []) });
    },
  )
  /**
   * Tester integrato (Milestone 9, FR-20): esegue **questa** route con input
   * forniti dall'utente e restituisce la risposta che il Mock Gateway reale
   * produrrebbe, senza passare da una richiesta HTTP alla porta del Gateway
   * (vedi ../runtime/route-tester.ts per il perché la pipeline è letteralmente
   * la stessa e non una sua copia).
   *
   * **Forma della risposta in caso di rule fallita**: `200` con
   * `result.outcome: "ruleError"`, non un `500` propagato. Il fallimento di una
   * rule è il *risultato* di un'azione di test richiesta esplicitamente
   * dall'utente, non un errore della richiesta di test: rispondere `500`
   * significherebbe confondere "il Tester non ha funzionato" con "la tua rule
   * ha lanciato", e obbligherebbe la UI a distinguere i due casi ispezionando
   * un body d'errore. `result.status`/`headers`/`body` contengono comunque, byte
   * per byte, la risposta `500` in forma errore standard che un client reale
   * riceverebbe dal Gateway (asserito nei test di integrazione), e
   * `result.ruleError` ne solleva il codice e il nome della rule coinvolta per
   * il rendering esplicito richiesto dalla roadmap.
   *
   * Restano `4xx` reali gli errori della *richiesta di test*: `404` se la route
   * non esiste, `400` per input non valido o path parameter mancanti.
   */
  .post(
    "/:id/test",
    zValidator("param", idParamSchema, (result, c) => {
      if (!result.success) {
        return errorResponse(
          c,
          400,
          "VALIDATION_ERROR",
          "Richiesta non valida.",
          result.error.issues,
        );
      }
    }),
    zValidator("json", testMockRouteRequestSchema, (result, c) => {
      if (!result.success) {
        return errorResponse(
          c,
          400,
          "VALIDATION_ERROR",
          "Richiesta non valida.",
          result.error.issues,
        );
      }
    }),
    async (c) => {
      const { id } = c.req.valid("param");
      const input = c.req.valid("json");

      // Lettura fresca da DB (non dalla router-cache): vedi la motivazione in
      // ../runtime/route-tester.ts, "Freschezza dei dati".
      const [row] = await db.select().from(mockRoutes).where(eq(mockRoutes.id, id)).limit(1);
      if (!row) {
        return errorResponse(c, 404, "MOCK_ROUTE_NOT_FOUND", MOCK_ROUTE_NOT_FOUND_MESSAGE);
      }

      const rawBody = await readRawJsonBody(c);
      const ruleSources = await loadRuleSourcesForTemplate(
        row.environmentId,
        row.responseBodyTemplate,
      );

      const outcome = await executeRouteTest(
        {
          id: row.id,
          method: row.method,
          path: row.path,
          statusCode: row.statusCode,
          responseHeaders: row.responseHeaders as Record<string, string>,
          responseBodyTemplate: row.responseBodyTemplate ?? null,
          enabled: row.enabled,
        },
        {
          params: rebuildRawRecord(rawBody, "params", isString, input.params),
          query: rebuildRawRecord(rawBody, "query", isStringOrStringArray, input.query),
          headers: rebuildRawRecord(rawBody, "headers", isString, input.headers),
          body: input.body,
        },
        ruleSources,
      );

      if (!outcome.ok) {
        return errorResponse(
          c,
          400,
          outcome.error.code,
          outcome.error.message,
          outcome.error.details,
        );
      }

      return c.json({ result: outcome.result });
    },
  )
  .patch(
    "/:id",
    zValidator("param", idParamSchema, (result, c) => {
      if (!result.success) {
        return errorResponse(
          c,
          400,
          "VALIDATION_ERROR",
          "Richiesta non valida.",
          result.error.issues,
        );
      }
    }),
    zValidator("json", updateMockRouteRequestSchema, (result, c) => {
      if (!result.success) {
        return errorResponse(
          c,
          400,
          "VALIDATION_ERROR",
          "Richiesta non valida.",
          result.error.issues,
        );
      }
    }),
    async (c) => {
      const { id } = c.req.valid("param");
      const input = c.req.valid("json");
      const user = c.get("user");

      // Questa lettura NON decide se scrivere (lo decide la guardia atomica
      // `WHERE id = $1 AND version = $2` in `updateWithVersionCheck`): serve
      // solo a risolvere i campi omessi dall'update parziale (`method`/`path`/
      // `enabled` correnti) per la verifica di unicità e per conoscere
      // l'environment della route.
      const [existing] = await db.select().from(mockRoutes).where(eq(mockRoutes.id, id)).limit(1);
      if (!existing) {
        return errorResponse(c, 404, "MOCK_ROUTE_NOT_FOUND", MOCK_ROUTE_NOT_FOUND_MESSAGE);
      }

      // Fail-fast: se la versione attesa è già superata al momento della
      // lettura, il conflitto è certo (`version` è monotona crescente, non può
      // tornare indietro) e va segnalato come tale invece di essere mascherato
      // da un errore di validazione derivato da uno stato che il client non
      // conosce più. Non è la guardia di concorrenza — quella resta la `WHERE`
      // atomica qui sotto, che copre la finestra tra questa lettura e la
      // scrittura — è solo un rifiuto anticipato, mai un permesso di scrivere.
      if (existing.version !== input.expectedVersion) {
        return staleVersionResponse(c, existing.version);
      }

      const nextMethod = input.method ?? existing.method;
      const nextPath = input.path ?? existing.path;
      const nextEnabled = input.enabled ?? existing.enabled;

      if (nextEnabled) {
        const duplicate = await findActiveDuplicate(
          existing.environmentId,
          nextMethod,
          nextPath,
          existing.id,
        );
        if (duplicate) {
          return duplicateActiveRouteResponse(c);
        }
      }

      if (input.groupId) {
        if ((await findGroupName(existing.environmentId, input.groupId)) === null) {
          return errorResponse(c, 400, "INVALID_GROUP", INVALID_GROUP_MESSAGE);
        }
      }
      if (input.tagIds !== undefined) {
        if (!(await allTagsExist(existing.environmentId, input.tagIds))) {
          return errorResponse(c, 400, "INVALID_TAGS", INVALID_TAGS_MESSAGE);
        }
      }

      try {
        // Concorrenza ottimistica (M5, FR-21): l'update è condizionato
        // atomicamente sulla `version` attesa dal client — se un'altra
        // richiesta ha scritto nel frattempo, zero righe aggiornate e nessuna
        // sovrascrittura silenziosa (vedi ./optimistic-update.ts).
        const outcome = await updateWithVersionCheck({
          table: mockRoutes,
          id,
          expectedVersion: input.expectedVersion,
          updatedBy: user.id,
          set: {
            ...(input.method !== undefined ? { method: input.method } : {}),
            ...(input.path !== undefined ? { path: input.path } : {}),
            ...(input.name !== undefined ? { name: input.name } : {}),
            ...(input.statusCode !== undefined ? { statusCode: input.statusCode } : {}),
            ...(input.responseHeaders !== undefined
              ? { responseHeaders: input.responseHeaders }
              : {}),
            ...(input.responseBodyTemplate !== undefined
              ? { responseBodyTemplate: input.responseBodyTemplate }
              : {}),
            ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
            ...(input.groupId !== undefined ? { groupId: input.groupId } : {}),
          },
        });

        if (outcome.status === "notFound") {
          // Route cancellata tra la lettura qui sopra e l'update.
          return errorResponse(c, 404, "MOCK_ROUTE_NOT_FOUND", MOCK_ROUTE_NOT_FOUND_MESSAGE);
        }
        if (outcome.status === "stale") {
          return staleVersionResponse(c, outcome.currentVersion);
        }
        const updated = outcome.row;

        if (input.tagIds !== undefined) {
          await syncMockRouteTags(updated.id, input.tagIds);
        }

        await rebuildRouterCache();

        const groupName = updated.groupId
          ? await findGroupName(existing.environmentId, updated.groupId)
          : null;
        const tagIdsByRoute = await fetchTagIdsByRoute([updated.id]);

        return c.json({
          mockRoute: serializeMockRoute(
            { ...updated, groupName },
            tagIdsByRoute.get(updated.id) ?? [],
          ),
        });
      } catch (error) {
        if (isUniqueViolation(error)) {
          return duplicateActiveRouteResponse(c);
        }
        throw error;
      }
    },
  )
  .delete(
    "/:id",
    zValidator("param", idParamSchema, (result, c) => {
      if (!result.success) {
        return errorResponse(
          c,
          400,
          "VALIDATION_ERROR",
          "Richiesta non valida.",
          result.error.issues,
        );
      }
    }),
    async (c) => {
      const { id } = c.req.valid("param");
      // Le associazioni in `mock_route_tags` referenziano `mockRouteId` senza
      // `ON DELETE CASCADE` (vedi packages/api/src/db/schema.ts): vanno
      // rimosse esplicitamente prima della route, in transazione, per non
      // lasciare righe orfane né far fallire la DELETE con un vincolo FK.
      const deleted = await db.transaction(async (tx) => {
        await tx.delete(mockRouteTags).where(eq(mockRouteTags.mockRouteId, id));
        return tx.delete(mockRoutes).where(eq(mockRoutes.id, id)).returning();
      });
      if (deleted.length === 0) {
        return errorResponse(c, 404, "MOCK_ROUTE_NOT_FOUND", MOCK_ROUTE_NOT_FOUND_MESSAGE);
      }

      await rebuildRouterCache();

      return c.body(null, 204);
    },
  );

export type MockRoutesAppType = typeof mockRoutesRoutes;
