import { drizzle } from "drizzle-orm/postgres-js";

import * as schema from "./schema.js";

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  throw new Error("DATABASE_URL non impostata: copia packages/api/.env.example in .env");
}

export const db = drizzle(connectionString, { schema });
