// Schema applicativo Drizzle (Milestone 2).
//
// Vedi docs/technical-spec.md, sezione "Data model and migrations", per la
// descrizione delle tabelle e dei vincoli. L'indice unico parziale su
// `mock_routes (environment_id, method, path) WHERE enabled = true` applica
// FR-03 a livello di database (difesa in profondità), non solo applicativo.

import { sql } from "drizzle-orm";
import {
  boolean,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

export const users = pgTable("users", {
  id: uuid("id").primaryKey().defaultRandom(),
  email: text("email").notNull().unique(),
  passwordHash: text("password_hash").notNull(),
  displayName: text("display_name").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Riga singola, seedata una volta in bootstrap (vedi scripts/seed-environment.ts).
 * Ogni risorsa sotto ha FK verso l'environment per non chiudere la porta a
 * più environment in futuro, pur non esponendo nella UI alcuna gestione di
 * environment multipli nell'MVP.
 */
export const environments = pgTable("environments", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
});

/** Sessioni server-side, revocabili (vedi docs/technical-spec.md, "Security and privacy"). */
export const sessions = pgTable("sessions", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id")
    .notNull()
    .references(() => users.id),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const groups = pgTable("groups", {
  id: uuid("id").primaryKey().defaultRandom(),
  environmentId: uuid("environment_id")
    .notNull()
    .references(() => environments.id),
  name: text("name").notNull(),
});

export const tags = pgTable("tags", {
  id: uuid("id").primaryKey().defaultRandom(),
  environmentId: uuid("environment_id")
    .notNull()
    .references(() => environments.id),
  name: text("name").notNull(),
});

export const mockRoutes = pgTable(
  "mock_routes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    environmentId: uuid("environment_id")
      .notNull()
      .references(() => environments.id),
    method: text("method").notNull(),
    path: text("path").notNull(),
    name: text("name"),
    enabled: boolean("enabled").notNull().default(true),
    statusCode: integer("status_code").notNull().default(200),
    responseHeaders: jsonb("response_headers").notNull().default({}),
    responseBodyTemplate: jsonb("response_body_template"),
    groupId: uuid("group_id").references(() => groups.id),
    version: integer("version").notNull().default(0),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id),
    updatedBy: uuid("updated_by")
      .notNull()
      .references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    // Vincolo critico (technical-spec): applica FR-03 (unicità method+path attiva)
    // a livello DB, evitando race condition tra due creazioni concorrenti.
    uniqueIndex("mock_routes_active_method_path_idx")
      .on(table.environmentId, table.method, table.path)
      .where(sql`${table.enabled} = true`),
  ],
);

/** Tabella di join molti-a-molti route <-> tag. */
export const mockRouteTags = pgTable(
  "mock_route_tags",
  {
    mockRouteId: uuid("mock_route_id")
      .notNull()
      .references(() => mockRoutes.id),
    tagId: uuid("tag_id")
      .notNull()
      .references(() => tags.id),
  },
  (table) => [primaryKey({ columns: [table.mockRouteId, table.tagId] })],
);

export const dynamicRules = pgTable(
  "dynamic_rules",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    environmentId: uuid("environment_id")
      .notNull()
      .references(() => environments.id),
    name: text("name").notNull(),
    sourceTs: text("source_ts").notNull(),
    version: integer("version").notNull().default(0),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id),
    updatedBy: uuid("updated_by")
      .notNull()
      .references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("dynamic_rules_environment_name_idx").on(table.environmentId, table.name),
  ],
);
