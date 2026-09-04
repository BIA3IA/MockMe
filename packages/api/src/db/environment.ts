/**
 * Helper per l'unico `environment` singleton (technical-spec: "riga singola,
 * seedata una volta in bootstrap", vedi `scripts/seed-environment.ts`).
 *
 * Riusato sia dallo script di seed sia dal Control Plane (Milestone 3): ogni
 * risorsa di Mock Route/Group/Tag/DynamicRule appartiene a questo unico
 * environment. L'id non è mai hardcoded: viene sempre letto da DB.
 */
import { eq } from "drizzle-orm";
import type { InferSelectModel } from "drizzle-orm";

import { db } from "./client.js";
import { environments } from "./schema.js";

export const DEFAULT_ENVIRONMENT_NAME = "default";

export type EnvironmentRow = InferSelectModel<typeof environments>;

export async function findSingletonEnvironment(): Promise<EnvironmentRow | null> {
  const [existing] = await db
    .select()
    .from(environments)
    .where(eq(environments.name, DEFAULT_ENVIRONMENT_NAME))
    .limit(1);
  return existing ?? null;
}

/** Lancia se l'environment non è stato ancora seedato (vedi `pnpm --filter @mockme/api run seed`). */
export async function requireSingletonEnvironment(): Promise<EnvironmentRow> {
  const environment = await findSingletonEnvironment();
  if (!environment) {
    throw new Error(
      `Environment "${DEFAULT_ENVIRONMENT_NAME}" non trovato: esegui "pnpm --filter @mockme/api run seed".`,
    );
  }
  return environment;
}

// Cache in-processo: l'environment è una riga singola e sostanzialmente
// immutabile nell'MVP (nessuna UI di gestione multi-environment). Evita una
// query DB ad ogni richiesta della Management API.
let cachedEnvironmentId: string | null = null;

export async function getEnvironmentId(): Promise<string> {
  if (cachedEnvironmentId) {
    return cachedEnvironmentId;
  }
  const environment = await requireSingletonEnvironment();
  cachedEnvironmentId = environment.id;
  return cachedEnvironmentId;
}
