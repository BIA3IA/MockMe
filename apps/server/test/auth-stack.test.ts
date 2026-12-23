import { drizzleAdapter } from "@better-auth/drizzle-adapter";
import { betterAuth } from "better-auth";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { Hono } from "hono";
import { afterAll, expect, it } from "vitest";

/**
 * Prova che Better Auth, Hono 5, Drizzle e SQLite funzionano insieme, anche
 * nell'immagine Docker. Schema vero e autenticazione arrivano nel milestone 2.
 */
const date = (name: string) => integer(name, { mode: "timestamp_ms" });
const user = sqliteTable("user", {
  id: text().primaryKey(),
  name: text().notNull(),
  email: text().notNull().unique(),
  emailVerified: integer({ mode: "boolean" }).notNull(),
  image: text(),
  createdAt: date("createdAt").notNull(),
  updatedAt: date("updatedAt").notNull(),
});
const session = sqliteTable("session", {
  id: text().primaryKey(),
  token: text().notNull().unique(),
  userId: text().notNull(),
  ipAddress: text(),
  userAgent: text(),
  expiresAt: date("expiresAt").notNull(),
  createdAt: date("createdAt").notNull(),
  updatedAt: date("updatedAt").notNull(),
});
const account = sqliteTable("account", {
  id: text().primaryKey(),
  accountId: text().notNull(),
  providerId: text().notNull(),
  userId: text().notNull(),
  accessToken: text(),
  refreshToken: text(),
  idToken: text(),
  accessTokenExpiresAt: date("accessTokenExpiresAt"),
  refreshTokenExpiresAt: date("refreshTokenExpiresAt"),
  scope: text(),
  password: text(),
  createdAt: date("createdAt").notNull(),
  updatedAt: date("updatedAt").notNull(),
});
const verification = sqliteTable("verification", {
  id: text().primaryKey(),
  identifier: text().notNull(),
  value: text().notNull(),
  expiresAt: date("expiresAt").notNull(),
  createdAt: date("createdAt").notNull(),
  updatedAt: date("updatedAt").notNull(),
});

const sqlite = new Database(":memory:");
afterAll(() => sqlite.close());
sqlite.exec(`
  CREATE TABLE user (id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE,
    emailVerified INTEGER NOT NULL, image TEXT, createdAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL);
  CREATE TABLE session (id TEXT PRIMARY KEY, token TEXT NOT NULL UNIQUE, userId TEXT NOT NULL,
    ipAddress TEXT, userAgent TEXT, expiresAt INTEGER NOT NULL, createdAt INTEGER NOT NULL,
    updatedAt INTEGER NOT NULL);
  CREATE TABLE account (id TEXT PRIMARY KEY, accountId TEXT NOT NULL, providerId TEXT NOT NULL,
    userId TEXT NOT NULL, accessToken TEXT, refreshToken TEXT, idToken TEXT,
    accessTokenExpiresAt INTEGER, refreshTokenExpiresAt INTEGER, scope TEXT, password TEXT, createdAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL);
  CREATE TABLE verification (id TEXT PRIMARY KEY, identifier TEXT NOT NULL, value TEXT NOT NULL,
    expiresAt INTEGER NOT NULL, createdAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL);
`);

const ORIGIN = "http://dashboard.localhost:4000";
const auth = betterAuth({
  baseURL: ORIGIN,
  secret: "only-for-this-test-0123456789-abcdef",
  database: drizzleAdapter(drizzle(sqlite), {
    provider: "sqlite",
    schema: { user, session, account, verification },
  }),
  emailAndPassword: { enabled: true },
  telemetry: { enabled: false },
});
const app = new Hono();
app.all("/api/auth/*", (c) => auth.handler(c.req.raw));

const send = (path: string, body?: unknown, cookie = "") =>
  app.request(`${ORIGIN}/api/auth${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { "content-type": "application/json", origin: ORIGIN, cookie },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
const cookieOf = (response: Response) =>
  response.headers
    .getSetCookie()
    .map((cookie) => cookie.split(";")[0])
    .join("; ");

it("Better Auth registra, fa entrare, riconosce e fa uscire un utente", async () => {
  const ada = { email: "ada@example.com", password: "una-password-lunga" };
  expect((await send("/sign-up/email", { ...ada, name: "Ada" })).status).toBe(200);

  const wrong = await send("/sign-in/email", { ...ada, password: "un'altra-password" });
  expect(wrong.status).toBe(401);

  const signedIn = await send("/sign-in/email", ada);
  expect(signedIn.status).toBe(200);
  const cookie = cookieOf(signedIn);
  expect(await (await send("/get-session", undefined, cookie)).json()).toMatchObject({
    user: { email: ada.email, name: "Ada" },
  });
  expect(await (await send("/get-session")).json()).toBeNull();

  expect((await send("/sign-out", {}, cookie)).status).toBe(200);
  expect(await (await send("/get-session", undefined, cookie)).json()).toBeNull();
});
