/**
 * Autenticazione (Control Plane): login/logout/sessione corrente.
 * Vedi docs/technical-spec.md, sezione "Interfaces and contracts".
 */
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { deleteCookie, setSignedCookie } from "hono/cookie";
import { zValidator } from "@hono/zod-validator";
import argon2 from "argon2";
import { loginRequestSchema } from "@mockme/shared";

import { db } from "../db/client.js";
import { sessions, users } from "../db/schema.js";
import { toPublicUser } from "../db/users.js";
import type { AuthVariables } from "./auth-middleware.js";
import { errorResponse } from "./errors.js";
import { getSessionSecret, SESSION_COOKIE_NAME, SESSION_TTL_MS } from "./session.js";

// Stesso messaggio generico per email inesistente o password errata: non deve
// rivelare quali email esistono (technical-spec, "Security and privacy").
const INVALID_CREDENTIALS_MESSAGE = "Email o password non validi.";

export const authRoutes = new Hono<{ Variables: AuthVariables }>()
  .post(
    "/login",
    zValidator("json", loginRequestSchema, (result, c) => {
      // Forma errore standard anche per gli errori di validazione ai bordi
      // (technical-spec, "Interfaces and contracts"), invece della forma
      // di default di @hono/zod-validator.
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
      const { email, password } = c.req.valid("json");

      const [user] = await db.select().from(users).where(eq(users.email, email)).limit(1);
      if (!user) {
        return errorResponse(c, 401, "INVALID_CREDENTIALS", INVALID_CREDENTIALS_MESSAGE);
      }

      const passwordValid = await argon2.verify(user.passwordHash, password).catch(() => false);
      if (!passwordValid) {
        return errorResponse(c, 401, "INVALID_CREDENTIALS", INVALID_CREDENTIALS_MESSAGE);
      }

      const expiresAt = new Date(Date.now() + SESSION_TTL_MS);
      const [session] = await db
        .insert(sessions)
        .values({ userId: user.id, expiresAt })
        .returning();

      await setSignedCookie(c, SESSION_COOKIE_NAME, session.id, getSessionSecret(), {
        httpOnly: true,
        secure: process.env.NODE_ENV === "production",
        sameSite: "Lax",
        path: "/",
        maxAge: Math.floor(SESSION_TTL_MS / 1000),
      });

      return c.json({ user: toPublicUser(user) });
    },
  )
  .post("/logout", async (c) => {
    const sessionId = c.get("sessionId");
    if (sessionId) {
      await db.delete(sessions).where(eq(sessions.id, sessionId));
    }
    deleteCookie(c, SESSION_COOKIE_NAME, { path: "/" });
    return c.body(null, 204);
  })
  .get("/me", (c) => {
    return c.json({ user: c.get("user") });
  });
