/**
 * CRUD di Group (Milestone 4). Vedi docs/technical-spec.md, sezione
 * "Interfaces and contracts", e docs/product-spec.md, FR-14.
 *
 * Scelta di design per `DELETE /:id` (documentata anche in
 * docs/roadmap.md): il Group è l'organizzazione **primaria** di una route
 * (FR-14, una sola per route). Cancellarlo silenziosamente sganciando le
 * route che lo referenziano cambierebbe la loro organizzazione senza
 * un'azione esplicita dell'utente su ciascuna route — comportamento
 * sorprendente per l'entità primaria. Si preferisce quindi impedire la
 * cancellazione con `409 GROUP_IN_USE` finché almeno una route lo
 * referenzia, simmetrico alla scelta opposta fatta per i Tag (vedi
 * `tags.ts`), che sono invece pensati come trasversali e non bloccanti.
 *
 * Nota RPC: stesso pattern di `mock-routes.ts` (route incatenate
 * direttamente sull'istanza per la corretta inferenza di `AppType`).
 */
import { eq } from "drizzle-orm";
import type { InferSelectModel } from "drizzle-orm";
import { Hono } from "hono";
import type { Context } from "hono";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import { createGroupRequestSchema, updateGroupRequestSchema, type Group } from "@mockme/shared";

import { db } from "../db/client.js";
import { getEnvironmentId } from "../db/environment.js";
import { groups, mockRoutes } from "../db/schema.js";
import type { AuthVariables } from "./auth-middleware.js";
import { errorResponse } from "./errors.js";

type GroupRow = InferSelectModel<typeof groups>;

const idParamSchema = z.object({ id: z.string().uuid("Id non valido.") });

const GROUP_NOT_FOUND_MESSAGE = "Group non trovato.";
const GROUP_IN_USE_MESSAGE =
  "Impossibile eliminare il group: una o più mock route lo referenziano ancora.";

function validationErrorResponse(c: Context, issues: unknown) {
  return errorResponse(c, 400, "VALIDATION_ERROR", "Richiesta non valida.", issues);
}

function serializeGroup(row: GroupRow): Group {
  return { id: row.id, environmentId: row.environmentId, name: row.name };
}

export const groupsRoutes = new Hono<{ Variables: AuthVariables }>()
  .get("/", async (c) => {
    const environmentId = await getEnvironmentId();
    const rows = await db.select().from(groups).where(eq(groups.environmentId, environmentId));
    return c.json({ groups: rows.map(serializeGroup) });
  })
  .post(
    "/",
    zValidator("json", createGroupRequestSchema, (result, c) => {
      if (!result.success) return validationErrorResponse(c, result.error.issues);
    }),
    async (c) => {
      const input = c.req.valid("json");
      const environmentId = await getEnvironmentId();
      const [created] = await db
        .insert(groups)
        .values({ environmentId, name: input.name })
        .returning();
      return c.json({ group: serializeGroup(created) }, 201);
    },
  )
  .patch(
    "/:id",
    zValidator("param", idParamSchema, (result, c) => {
      if (!result.success) return validationErrorResponse(c, result.error.issues);
    }),
    zValidator("json", updateGroupRequestSchema, (result, c) => {
      if (!result.success) return validationErrorResponse(c, result.error.issues);
    }),
    async (c) => {
      const { id } = c.req.valid("param");
      const input = c.req.valid("json");
      const [updated] = await db
        .update(groups)
        .set({ name: input.name })
        .where(eq(groups.id, id))
        .returning();
      if (!updated) {
        return errorResponse(c, 404, "GROUP_NOT_FOUND", GROUP_NOT_FOUND_MESSAGE);
      }
      return c.json({ group: serializeGroup(updated) });
    },
  )
  .delete(
    "/:id",
    zValidator("param", idParamSchema, (result, c) => {
      if (!result.success) return validationErrorResponse(c, result.error.issues);
    }),
    async (c) => {
      const { id } = c.req.valid("param");

      const [referencingRoute] = await db
        .select({ id: mockRoutes.id })
        .from(mockRoutes)
        .where(eq(mockRoutes.groupId, id))
        .limit(1);
      if (referencingRoute) {
        return errorResponse(c, 409, "GROUP_IN_USE", GROUP_IN_USE_MESSAGE);
      }

      const [deleted] = await db.delete(groups).where(eq(groups.id, id)).returning();
      if (!deleted) {
        return errorResponse(c, 404, "GROUP_NOT_FOUND", GROUP_NOT_FOUND_MESSAGE);
      }
      return c.body(null, 204);
    },
  );

export type GroupsAppType = typeof groupsRoutes;
