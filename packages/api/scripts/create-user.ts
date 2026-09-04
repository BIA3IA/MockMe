/**
 * Script CLI di provisioning account (technical-spec: "nessun self-service
 * signup nell'MVP; account creati via script/CLI amministrativo").
 *
 * Uso:
 *   pnpm --filter @mockme/api create-user -- --email=user@example.com --password=... --name="Nome Cognome"
 */
import "dotenv/config";

import { createUser, toPublicUser } from "../src/db/users.js";

interface ParsedArgs {
  email?: string;
  password?: string;
  name?: string;
}

function parseArgs(argv: string[]): ParsedArgs {
  const out: ParsedArgs = {};
  for (const arg of argv) {
    const match = /^--([^=]+)=([\s\S]*)$/.exec(arg);
    if (match) {
      const [, key, value] = match;
      if (key === "email" || key === "password" || key === "name") {
        out[key] = value;
      }
    }
  }
  return out;
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === "object" && error !== null && (error as { code?: string }).code === "23505"
  );
}

async function main(): Promise<void> {
  const { email, password, name } = parseArgs(process.argv.slice(2));

  if (!email || !password || !name) {
    console.error(
      'Uso: pnpm --filter @mockme/api create-user -- --email=user@example.com --password=... --name="Nome Cognome"',
    );
    process.exit(1);
    return;
  }

  try {
    const user = await createUser({ email, password, displayName: name });
    console.log("Utente creato:", toPublicUser(user));
  } catch (error) {
    if (isUniqueViolation(error)) {
      console.error(`Esiste già un utente con email "${email}".`);
      process.exit(1);
    }
    throw error;
  }
}

main()
  .then(() => process.exit(0))
  .catch((error: unknown) => {
    console.error("Creazione utente fallita:", error);
    process.exit(1);
  });
