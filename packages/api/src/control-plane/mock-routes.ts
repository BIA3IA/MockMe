/**
 * CRUD di Mock Route (Milestone 3). Vedi docs/technical-spec.md, sezione
 * "Interfaces and contracts", e docs/product-spec.md, FR-02..FR-07.
 *
 * Group/Tag e Dynamic Rules non fanno parte di questo milestone (arrivano in
 * M4/M6/M7). Nessun controllo di concorrenza ottimistica bloccante sulla
 * `version` (arriva in M5): `version` viene comunque incrementata ad ogni
 * update riuscito, così M5 non dovrà toccare di nuovo questo file.
 *
 * Nota RPC: tutte le route sono registrate incatenando le chiamate
 * direttamente sull'istanza, come richiesto da Hono per un'inferenza
 * corretta di `AppType` (vedi packages/api/src/control-plane/management.ts).
 */
import { and, eq, ne } from "drizzle-orm";
import type { InferSelectModel } from "drizzle-orm";
import { Hono } from "hono";
import type { Context } from "hono";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import {
  createMockRouteRequestSchema,
  updateMockRouteRequestSchema,
  type MockRoute,
} from "@mockme/shared";

import { db } from "../db/client.js";
import { getEnvironmentId } from "../db/environment.js";
import { mockRoutes } from "../db/schema.js";
import { rebuildRouterCache } from "../runtime/router-cache.js";
import type { AuthVariables } from "./auth-middleware.js";
import { errorResponse } from "./errors.js";

type MockRouteRow = InferSelectModel<typeof mockRoutes>;

const idParamSchema = z.object({ id: z.string().uuid("Id non valido.") });

const DUPLICATE_ACTIVE_ROUTE_MESSAGE =
  "Esiste già una route attiva con lo stesso method e path in questo environment.";
const MOCK_ROUTE_NOT_FOUND_MESSAGE = "Mock route non trovata.";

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

function serializeMockRoute(row: MockRouteRow): MockRoute {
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
    version: row.version,
    createdBy: row.createdBy,
    updatedBy: row.updatedBy,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export const mockRoutesRoutes = new Hono<{ Variables: AuthVariables }>()
  .get("/", async (c) => {
    const environmentId = await getEnvironmentId();
    const rows = await db
      .select()
      .from(mockRoutes)
      .where(eq(mockRoutes.environmentId, environmentId));
    return c.json({ mockRoutes: rows.map(serializeMockRoute) });
  })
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

        // Invalidazione DOPO il commit su DB, PRIMA di rispondere con successo
        // (docs/technical-spec.md, "Data flow / state ownership").
        await rebuildRouterCache();

        return c.json({ mockRoute: serializeMockRoute(created) }, 201);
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
      const [row] = await db.select().from(mockRoutes).where(eq(mockRoutes.id, id)).limit(1);
      if (!row) {
        return errorResponse(c, 404, "MOCK_ROUTE_NOT_FOUND", MOCK_ROUTE_NOT_FOUND_MESSAGE);
      }
      return c.json({ mockRoute: serializeMockRoute(row) });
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

      const [existing] = await db.select().from(mockRoutes).where(eq(mockRoutes.id, id)).limit(1);
      if (!existing) {
        return errorResponse(c, 404, "MOCK_ROUTE_NOT_FOUND", MOCK_ROUTE_NOT_FOUND_MESSAGE);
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

      try {
        const [updated] = await db
          .update(mockRoutes)
          .set({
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
            version: existing.version + 1,
            updatedBy: user.id,
            updatedAt: new Date(),
          })
          .where(eq(mockRoutes.id, id))
          .returning();

        await rebuildRouterCache();

        return c.json({ mockRoute: serializeMockRoute(updated) });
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
      const [deleted] = await db.delete(mockRoutes).where(eq(mockRoutes.id, id)).returning();
      if (!deleted) {
        return errorResponse(c, 404, "MOCK_ROUTE_NOT_FOUND", MOCK_ROUTE_NOT_FOUND_MESSAGE);
      }

      await rebuildRouterCache();

      return c.body(null, 204);
    },
  );

export type MockRoutesAppType = typeof mockRoutesRoutes;
