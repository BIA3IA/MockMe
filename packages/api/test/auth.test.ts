/**
 * Test di integrazione dell'autenticazione (docs/roadmap.md, Milestone 2,
 * "Verification"): login con credenziali valide/non valide, `GET /auth/me`
 * con/senza sessione, logout invalida la sessione.
 *
 * Richiede un Postgres reale, raggiungibile e migrato (vedi
 * docs/progress.md per lo stato dell'ambiente sandbox: il daemon Docker non è
 * raggiungibile in alcuni ambienti di esecuzione degli agenti). La suite si
 * auto-esclude (`describe.skipIf`) se la connessione fallisce, così da non
 * bloccare `pnpm -r test` quando il DB non è disponibile.
 */
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { managementRoutes } from "../src/control-plane/management.js";
import { SESSION_COOKIE_NAME } from "../src/control-plane/session.js";
import { db } from "../src/db/client.js";
import { sessions, users } from "../src/db/schema.js";
import { createUser } from "../src/db/users.js";

const TEST_EMAIL = `m2-auth-test-${Date.now()}@example.test`;
const TEST_PASSWORD = "correct horse battery staple";

let dbAvailable = false;
try {
  await db.select().from(users).limit(1);
  dbAvailable = true;
} catch {
  dbAvailable = false;
}

function extractSessionCookie(res: Response): string | null {
  const setCookie = res.headers.get("set-cookie");
  if (!setCookie) return null;
  const match = new RegExp(`${SESSION_COOKIE_NAME}=[^;]+`).exec(setCookie);
  return match?.[0] ?? null;
}

describe.skipIf(!dbAvailable)("auth endpoints (richiede Postgres reale)", () => {
  let createdUserId: string | null = null;

  beforeAll(async () => {
    const user = await createUser({
      email: TEST_EMAIL,
      password: TEST_PASSWORD,
      displayName: "Utente di test M2",
    });
    createdUserId = user.id;
  });

  afterAll(async () => {
    if (createdUserId) {
      await db.delete(sessions).where(eq(sessions.userId, createdUserId));
      await db.delete(users).where(eq(users.id, createdUserId));
    }
  });

  it("rifiuta un'email inesistente con 401 e messaggio generico", async () => {
    const res = await managementRoutes.request("/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "nobody@example.test", password: "whatever123" }),
    });
    expect(res.status).toBe(401);
    const body = await res.json();
    expect(body.error.code).toBe("INVALID_CREDENTIALS");
  });

  it("rifiuta una password errata con lo stesso messaggio generico", async () => {
    const res = await managementRoutes.request("/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: TEST_EMAIL, password: "wrong-password" }),
    });
    expect(res.status).toBe(401);
    const body = await res.json();
    expect(body.error.code).toBe("INVALID_CREDENTIALS");
  });

  it("GET /auth/me senza sessione risponde 401", async () => {
    const res = await managementRoutes.request("/auth/me");
    expect(res.status).toBe(401);
  });

  it("login valido crea una sessione utilizzabile su /auth/me; logout la invalida", async () => {
    const loginRes = await managementRoutes.request("/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: TEST_EMAIL, password: TEST_PASSWORD }),
    });
    expect(loginRes.status).toBe(200);
    const cookie = extractSessionCookie(loginRes);
    expect(cookie).not.toBeNull();

    const meRes = await managementRoutes.request("/auth/me", {
      headers: { cookie: cookie ?? "" },
    });
    expect(meRes.status).toBe(200);
    const meBody = await meRes.json();
    expect(meBody.user.email).toBe(TEST_EMAIL);
    expect(meBody.user.passwordHash).toBeUndefined();

    const logoutRes = await managementRoutes.request("/auth/logout", {
      method: "POST",
      headers: { cookie: cookie ?? "" },
    });
    expect(logoutRes.status).toBe(204);

    const meAfterLogoutRes = await managementRoutes.request("/auth/me", {
      headers: { cookie: cookie ?? "" },
    });
    expect(meAfterLogoutRes.status).toBe(401);
  });
});
