/**
 * CRUD di Dynamic Rule (Milestone 6). Vedi docs/product-spec.md FR-08/FR-11 e
 * docs/technical-spec.md, "Interfaces and contracts".
 *
 * Due invarianti che questo modulo esiste per far rispettare:
 *
 * 1. **Compile-gate (FR-11).** Un sorgente che non compila non può essere
 *    persistito, né in creazione né in update. La validazione client-side
 *    (Monaco, M8) è solo un aiuto UX: la barriera reale è qui, server-side, e
 *    fallisce con `422 RULE_COMPILE_ERROR` + diagnostica in coordinate del
 *    sorgente utente.
 * 2. **Concorrenza ottimistica (FR-21).** La `PATCH` riusa `updateWithVersionCheck`
 *    (vedi ./optimistic-update.ts, introdotto in M5 per le Mock Route): la
 *    decisione "scrivo o no" resta una singola `UPDATE ... WHERE version = $n`
 *    presa dal database, non una select-poi-update in JS.
 *
 * Dal Milestone 7 le rule sono collegate al Gateway: il body di una Mock Route
 * può referenziarle con `{{name}}` (FR-09). Ne discende una terza invariante:
 *
 * 3. **Invalidazione della cache derivata.** Il Gateway serve i sorgenti delle
 *    rule da uno snapshot in memoria (vedi ../runtime/router-cache.ts), quindi
 *    ogni mutazione qui deve chiamare `rebuildRouterCache()` dopo il commit e
 *    prima di rispondere con successo — esattamente come già fanno le Mock
 *    Route dal Milestone 3. Senza questa chiamata una rule modificata
 *    continuerebbe a essere eseguita nella versione precedente.
 *
 * Nota RPC: tutte le route sono registrate incatenando le chiamate
 * direttamente sull'istanza, come richiesto da Hono per un'inferenza corretta
 * di `AppType` (vedi ./management.ts).
 */
import { and, eq, ne } from "drizzle-orm";
import type { InferSelectModel } from "drizzle-orm";
import { Hono } from "hono";
import type { Context } from "hono";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import {
  createDynamicRuleRequestSchema,
  updateDynamicRuleRequestSchema,
  DUPLICATE_RULE_NAME_ERROR_CODE,
  RULE_COMPILE_ERROR_CODE,
  type DynamicRule,
  type RuleDiagnostic,
} from "@mockme/shared";

import { db } from "../db/client.js";
import { getEnvironmentId } from "../db/environment.js";
import { dynamicRules } from "../db/schema.js";
import { rebuildRouterCache } from "../runtime/router-cache.js";
import { validateRuleSource } from "../runtime/rule-executor.js";
import type { AuthVariables } from "./auth-middleware.js";
import { errorResponse } from "./errors.js";
import { staleVersionResponse, updateWithVersionCheck } from "./optimistic-update.js";

type DynamicRuleRow = InferSelectModel<typeof dynamicRules>;

const idParamSchema = z.object({ id: z.string().uuid("Id non valido.") });

const DYNAMIC_RULE_NOT_FOUND_MESSAGE = "Dynamic rule non trovata.";
const DUPLICATE_RULE_NAME_MESSAGE =
  "Esiste già una dynamic rule con questo nome in questo environment.";
const RULE_COMPILE_ERROR_MESSAGE = "Il sorgente TypeScript della rule non compila.";

/** Vedi ./mock-routes.ts: stesso codice Postgres di violazione di unicità. */
function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === "object" && error !== null && (error as { code?: string }).code === "23505"
  );
}

function duplicateRuleNameResponse(c: Context) {
  return errorResponse(c, 409, DUPLICATE_RULE_NAME_ERROR_CODE, DUPLICATE_RULE_NAME_MESSAGE);
}

function compileErrorResponse(c: Context, diagnostics: RuleDiagnostic[]) {
  return errorResponse(c, 422, RULE_COMPILE_ERROR_CODE, RULE_COMPILE_ERROR_MESSAGE, {
    diagnostics,
  });
}

/**
 * Verifica applicativa dell'unicità `(environmentId, name)` — prima linea di
 * difesa, con un messaggio pulito. La seconda è l'indice unico
 * `dynamic_rules_environment_name_idx` (vedi ../db/schema.ts), che copre la
 * race tra due creazioni concorrenti dello stesso nome: entrambe le vie
 * finiscono sullo stesso `409 DUPLICATE_RULE_NAME`.
 */
async function findDuplicateName(
  environmentId: string,
  name: string,
  excludeRuleId?: string,
): Promise<boolean> {
  const conditions = [eq(dynamicRules.environmentId, environmentId), eq(dynamicRules.name, name)];
  if (excludeRuleId) {
    conditions.push(ne(dynamicRules.id, excludeRuleId));
  }
  const [existing] = await db
    .select({ id: dynamicRules.id })
    .from(dynamicRules)
    .where(and(...conditions))
    .limit(1);
  return existing !== undefined;
}

function serializeDynamicRule(row: DynamicRuleRow): DynamicRule {
  return {
    id: row.id,
    environmentId: row.environmentId,
    name: row.name,
    sourceTs: row.sourceTs,
    version: row.version,
    createdBy: row.createdBy,
    updatedBy: row.updatedBy,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export const dynamicRulesRoutes = new Hono<{ Variables: AuthVariables }>()
  .get("/", async (c) => {
    const environmentId = await getEnvironmentId();
    const rows = await db
      .select()
      .from(dynamicRules)
      .where(eq(dynamicRules.environmentId, environmentId));
    return c.json({ dynamicRules: rows.map(serializeDynamicRule) });
  })
  .post(
    "/",
    zValidator("json", createDynamicRuleRequestSchema, (result, c) => {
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

      // Compile-gate PRIMA di qualunque scrittura (FR-11).
      const validation = validateRuleSource(input.sourceTs);
      if (!validation.valid) {
        return compileErrorResponse(c, validation.diagnostics);
      }

      if (await findDuplicateName(environmentId, input.name)) {
        return duplicateRuleNameResponse(c);
      }

      try {
        const [created] = await db
          .insert(dynamicRules)
          .values({
            environmentId,
            name: input.name,
            sourceTs: input.sourceTs,
            createdBy: user.id,
            updatedBy: user.id,
          })
          .returning();

        // Invalidazione DOPO il commit, PRIMA di rispondere: il Gateway deve
        // poter risolvere `{{name}}` con questa rule già dalla richiesta
        // successiva (M7).
        await rebuildRouterCache();

        return c.json({ dynamicRule: serializeDynamicRule(created) }, 201);
      } catch (error) {
        if (isUniqueViolation(error)) {
          return duplicateRuleNameResponse(c);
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
      const [row] = await db.select().from(dynamicRules).where(eq(dynamicRules.id, id)).limit(1);
      if (!row) {
        return errorResponse(c, 404, "DYNAMIC_RULE_NOT_FOUND", DYNAMIC_RULE_NOT_FOUND_MESSAGE);
      }
      return c.json({ dynamicRule: serializeDynamicRule(row) });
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
    zValidator("json", updateDynamicRuleRequestSchema, (result, c) => {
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

      // Questa lettura NON decide se scrivere (lo decide la guardia atomica in
      // `updateWithVersionCheck`): serve a conoscere l'environment della rule
      // per la verifica di unicità del nome. Vedi ./mock-routes.ts, stessa
      // struttura e stesse motivazioni.
      const [existing] = await db
        .select()
        .from(dynamicRules)
        .where(eq(dynamicRules.id, id))
        .limit(1);
      if (!existing) {
        return errorResponse(c, 404, "DYNAMIC_RULE_NOT_FOUND", DYNAMIC_RULE_NOT_FOUND_MESSAGE);
      }

      // Fail-fast identico a quello delle Mock Route (M5): non è la guardia di
      // concorrenza, è un rifiuto anticipato di un conflitto già certo, che
      // evita di mascherarlo dietro un errore derivato da uno stato che il
      // client non conosce più. Non può mai concedere una scrittura.
      if (existing.version !== input.expectedVersion) {
        return staleVersionResponse(c, existing.version);
      }

      // Compile-gate anche in update: una rule valida non deve poter diventare
      // non compilabile passando dalla PATCH (FR-11).
      if (input.sourceTs !== undefined) {
        const validation = validateRuleSource(input.sourceTs);
        if (!validation.valid) {
          return compileErrorResponse(c, validation.diagnostics);
        }
      }

      if (input.name !== undefined && input.name !== existing.name) {
        if (await findDuplicateName(existing.environmentId, input.name, existing.id)) {
          return duplicateRuleNameResponse(c);
        }
      }

      try {
        const outcome = await updateWithVersionCheck({
          table: dynamicRules,
          id,
          expectedVersion: input.expectedVersion,
          updatedBy: user.id,
          set: {
            ...(input.name !== undefined ? { name: input.name } : {}),
            ...(input.sourceTs !== undefined ? { sourceTs: input.sourceTs } : {}),
          },
        });

        if (outcome.status === "notFound") {
          // Rule cancellata tra la lettura qui sopra e l'update.
          return errorResponse(c, 404, "DYNAMIC_RULE_NOT_FOUND", DYNAMIC_RULE_NOT_FOUND_MESSAGE);
        }
        if (outcome.status === "stale") {
          return staleVersionResponse(c, outcome.currentVersion);
        }

        await rebuildRouterCache();

        return c.json({ dynamicRule: serializeDynamicRule(outcome.row) });
      } catch (error) {
        if (isUniqueViolation(error)) {
          return duplicateRuleNameResponse(c);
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
      const deleted = await db.delete(dynamicRules).where(eq(dynamicRules.id, id)).returning();
      if (deleted.length === 0) {
        return errorResponse(c, 404, "DYNAMIC_RULE_NOT_FOUND", DYNAMIC_RULE_NOT_FOUND_MESSAGE);
      }

      // Una route che referenzia questa rule non deve continuare a vederla
      // risolta: dopo l'invalidazione il suo placeholder diventa un
      // `UNKNOWN_RULE` esplicito (M7).
      await rebuildRouterCache();

      return c.body(null, 204);
    },
  );

export type DynamicRulesAppType = typeof dynamicRulesRoutes;
