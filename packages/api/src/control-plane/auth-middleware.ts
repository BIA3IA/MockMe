/**
 * Middleware di autenticazione per il Control Plane.
 *
 * Protegge tutte le route montate sotto `/api/*` TRANNE `/api/auth/login` e
 * l'health check (vedi docs/technical-spec.md, "Security and privacy", e
 * docs/roadmap.md, Milestone 2). Legge il cookie di sessione firmato, verifica
 * la sessione in DB e il suo `expiresAt`; altrimenti risponde `401`.
 *
 * Nota: confronta la fine del path (`endsWith`) invece del path assoluto
 * perché questo modulo viene montato sotto `/api` in produzione (vedi
 * `src/index.ts`) ma testato anche senza prefisso (vedi `test/health.test.ts`,
 * che chiama `managementRoutes.request("/health")` direttamente).
 */
import { eq } from "drizzle-orm";
import type { Context } from "hono";
import { createMiddleware } from "hono/factory";
import { getSignedCookie } from "hono/cookie";
import type { PublicUser } from "@mockme/shared";

import { db } from "../db/client.js";
import { sessions, users } from "../db/schema.js";
import { errorResponse } from "./errors.js";
import { getSessionSecret, SESSION_COOKIE_NAME } from "./session.js";

export interface AuthVariables {
  user: PublicUser;
  sessionId: string;
}

interface PublicRoute {
  method: string;
  suffix: string;
}

const PUBLIC_ROUTES: PublicRoute[] = [
  { method: "GET", suffix: "/health" },
  { method: "POST", suffix: "/auth/login" },
];

function isPublicRoute(method: string, path: string): boolean {
  return PUBLIC_ROUTES.some((route) => route.method === method && path.endsWith(route.suffix));
}

function unauthenticated(c: Context) {
  return errorResponse(c, 401, "UNAUTHENTICATED", "Sessione non valida o assente.");
}

export const authMiddleware = createMiddleware<{ Variables: AuthVariables }>(async (c, next) => {
  if (isPublicRoute(c.req.method, c.req.path)) {
    await next();
    return;
  }

  const sessionId = await getSignedCookie(c, getSessionSecret(), SESSION_COOKIE_NAME);
  if (!sessionId) {
    return unauthenticated(c);
  }

  const rows = await db
    .select({
      sessionId: sessions.id,
      expiresAt: sessions.expiresAt,
      userId: users.id,
      email: users.email,
      displayName: users.displayName,
      createdAt: users.createdAt,
    })
    .from(sessions)
    .innerJoin(users, eq(sessions.userId, users.id))
    .where(eq(sessions.id, sessionId))
    .limit(1);

  const row = rows[0];
  if (!row || row.expiresAt.getTime() <= Date.now()) {
    return unauthenticated(c);
  }

  c.set("sessionId", row.sessionId);
  c.set("user", {
    id: row.userId,
    email: row.email,
    displayName: row.displayName,
    createdAt: row.createdAt.toISOString(),
  });

  await next();
});
