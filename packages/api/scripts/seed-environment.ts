/**
 * Seed idempotente dell'unico `environment` (technical-spec: "riga singola,
 * seedata una volta in bootstrap"). Esegue sempre una select preliminare
 * (non si affida solo a un vincolo di unicità implicito, che non esiste sulla
 * colonna `name` di `environments`).
 *
 * Uso: pnpm --filter @mockme/api run seed
 */
import "dotenv/config";
import { eq } from "drizzle-orm";

import { db } from "../src/db/client.js";
import { environments } from "../src/db/schema.js";

const DEFAULT_ENVIRONMENT_NAME = "default";

async function main(): Promise<void> {
  const [existing] = await db
    .select()
    .from(environments)
    .where(eq(environments.name, DEFAULT_ENVIRONMENT_NAME))
    .limit(1);

  if (existing) {
    console.log(
      `Environment "${DEFAULT_ENVIRONMENT_NAME}" già presente (id=${existing.id}), nessuna azione.`,
    );
    return;
  }

  const [created] = await db
    .insert(environments)
    .values({ name: DEFAULT_ENVIRONMENT_NAME })
    .returning();
  console.log(`Environment "${DEFAULT_ENVIRONMENT_NAME}" creato (id=${created.id}).`);
}

main()
  .then(() => process.exit(0))
  .catch((error: unknown) => {
    console.error("Seed dell'environment fallito:", error);
    process.exit(1);
  });
