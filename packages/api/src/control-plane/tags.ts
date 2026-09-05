/**
 * CRUD di Tag (Milestone 4). Stesso pattern di `groups.ts`, con una scelta
 * deliberatamente diversa per `DELETE /:id` (documentata anche in
 * docs/roadmap.md): i Tag sono pensati come trasversali e non bloccanti
 * (product-spec, "Organizzazione tramite Group... e Tags (multipli)"), a
 * differenza del Group che è l'organizzazione primaria di una route.
 * Cancellare un tag ancora in uso rimuove quindi automaticamente le sole
 * associazioni in `mock_route_tags` (le route restano intatte in tutto il
 * resto): nessun blocco `409`, coerente con un'etichetta che può essere
 * introdotta/rimossa liberamente senza impattare la configurazione
 * sostanziale della route. Verificato contro product-spec/technical-spec:
 * nessun requisito richiede di impedire la cancellazione di un tag in uso.
 */
import { eq } from "drizzle-orm";
import type { InferSelectModel } from "drizzle-orm";
import { Hono } from "hono";
import type { Context } from "hono";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import { createTagRequestSchema, updateTagRequestSchema, type Tag } from "@mockme/shared";

import { db } from "../db/client.js";
import { getEnvironmentId } from "../db/environment.js";
import { mockRouteTags, tags } from "../db/schema.js";
import type { AuthVariables } from "./auth-middleware.js";
import { errorResponse } from "./errors.js";

type TagRow = InferSelectModel<typeof tags>;

const idParamSchema = z.object({ id: z.string().uuid("Id non valido.") });

const TAG_NOT_FOUND_MESSAGE = "Tag non trovato.";

function validationErrorResponse(c: Context, issues: unknown) {
  return errorResponse(c, 400, "VALIDATION_ERROR", "Richiesta non valida.", issues);
}

function serializeTag(row: TagRow): Tag {
  return { id: row.id, environmentId: row.environmentId, name: row.name };
}

export const tagsRoutes = new Hono<{ Variables: AuthVariables }>()
  .get("/", async (c) => {
    const environmentId = await getEnvironmentId();
    const rows = await db.select().from(tags).where(eq(tags.environmentId, environmentId));
    return c.json({ tags: rows.map(serializeTag) });
  })
  .post(
    "/",
    zValidator("json", createTagRequestSchema, (result, c) => {
      if (!result.success) return validationErrorResponse(c, result.error.issues);
    }),
    async (c) => {
      const input = c.req.valid("json");
      const environmentId = await getEnvironmentId();
      const [created] = await db
        .insert(tags)
        .values({ environmentId, name: input.name })
        .returning();
      return c.json({ tag: serializeTag(created) }, 201);
    },
  )
  .patch(
    "/:id",
    zValidator("param", idParamSchema, (result, c) => {
      if (!result.success) return validationErrorResponse(c, result.error.issues);
    }),
    zValidator("json", updateTagRequestSchema, (result, c) => {
      if (!result.success) return validationErrorResponse(c, result.error.issues);
    }),
    async (c) => {
      const { id } = c.req.valid("param");
      const input = c.req.valid("json");
      const [updated] = await db
        .update(tags)
        .set({ name: input.name })
        .where(eq(tags.id, id))
        .returning();
      if (!updated) {
        return errorResponse(c, 404, "TAG_NOT_FOUND", TAG_NOT_FOUND_MESSAGE);
      }
      return c.json({ tag: serializeTag(updated) });
    },
  )
  .delete(
    "/:id",
    zValidator("param", idParamSchema, (result, c) => {
      if (!result.success) return validationErrorResponse(c, result.error.issues);
    }),
    async (c) => {
      const { id } = c.req.valid("param");

      // Rimuove prima le associazioni (il tag è trasversale/non bloccante,
      // vedi commento in cima al file), poi il tag stesso, in una singola
      // transazione per evitare uno stato intermedio inconsistente se la
      // seconda query fallisse.
      const deleted = await db.transaction(async (tx) => {
        await tx.delete(mockRouteTags).where(eq(mockRouteTags.tagId, id));
        return tx.delete(tags).where(eq(tags.id, id)).returning();
      });
      if (deleted.length === 0) {
        return errorResponse(c, 404, "TAG_NOT_FOUND", TAG_NOT_FOUND_MESSAGE);
      }
      return c.body(null, 204);
    },
  );

export type TagsAppType = typeof tagsRoutes;
