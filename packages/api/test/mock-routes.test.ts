/**
 * Test di integrazione del CRUD Mock Route e del Mock Gateway (Milestone 3,
 * docs/roadmap.md "Verification"): ciclo di vita CRUD completo attraverso la
 * Management API, unicità method+path attiva (409 DUPLICATE_ACTIVE_ROUTE),
 * invalidazione della router-cache dopo ogni mutazione (create/update
 * enable/disable/delete → il Gateway riflette immediatamente lo stato).
 *
 * Richiede un Postgres reale, raggiungibile e migrato (stesso pattern di
 * test/auth.test.ts, M2): la suite si auto-esclude (`describe.skipIf`) se la
 * connessione fallisce, così da non bloccare `pnpm -r test` quando il DB non
 * è disponibile.
 */
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { managementRoutes } from "../src/control-plane/management.js";
import { gatewayRoutes } from "../src/runtime/gateway.js";
import { SESSION_COOKIE_NAME } from "../src/control-plane/session.js";
import { db } from "../src/db/client.js";
import { mockRoutes, sessions, users } from "../src/db/schema.js";
import { createUser } from "../src/db/users.js";

const TEST_EMAIL = `m3-mock-routes-test-${Date.now()}@example.test`;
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

interface MockRouteResponseBody {
  mockRoute: {
    id: string;
    method: string;
    path: string;
    enabled: boolean;
    version: number;
    statusCode: number;
  };
}

describe.skipIf(!dbAvailable)("mock-routes CRUD + Mock Gateway (richiede Postgres reale)", () => {
  let createdUserId: string | null = null;
  let sessionCookie = "";
  const createdRouteIds: string[] = [];

  // Path univoco per esecuzione di test (timestamp), per non collidere con
  // l'indice unico parziale se la suite viene rieseguita senza pulizia
  // completa di un run precedente interrotto.
  const uniqueSuffix = Date.now();
  const healthPath = `/m3-test-health-${uniqueSuffix}`;
  const userByIdPath = `/m3-test-users-${uniqueSuffix}/:id`;
  const userByIdConcretePath = `/m3-test-users-${uniqueSuffix}/42`;

  beforeAll(async () => {
    const user = await createUser({
      email: TEST_EMAIL,
      password: TEST_PASSWORD,
      displayName: "Utente di test M3",
    });
    createdUserId = user.id;

    const loginRes = await managementRoutes.request("/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: TEST_EMAIL, password: TEST_PASSWORD }),
    });
    const cookie = extractSessionCookie(loginRes);
    if (!cookie) {
      throw new Error("Login fallito nel setup del test: impossibile ottenere una sessione.");
    }
    sessionCookie = cookie;
  });

  afterAll(async () => {
    for (const id of createdRouteIds) {
      await db.delete(mockRoutes).where(eq(mockRoutes.id, id));
    }
    if (createdUserId) {
      await db.delete(sessions).where(eq(sessions.userId, createdUserId));
      await db.delete(users).where(eq(users.id, createdUserId));
    }
  });

  function authedRequest(path: string, init?: RequestInit): Promise<Response> {
    return managementRoutes.request(path, {
      ...init,
      headers: { ...(init?.headers ?? {}), cookie: sessionCookie },
    });
  }

  it("rejects unauthenticated requests with 401", async () => {
    const res = await managementRoutes.request("/mock-routes");
    expect(res.status).toBe(401);
  });

  it("creates a static GET route, lists it, reads it, and the Gateway serves it exactly as configured", async () => {
    const createRes = await authedRequest("/mock-routes", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        method: "GET",
        path: healthPath,
        name: "Health check di test (M3)",
        statusCode: 200,
        responseHeaders: { "x-mockme": "m3" },
        responseBodyTemplate: { status: "ok" },
      }),
    });
    expect(createRes.status).toBe(201);
    const createBody = (await createRes.json()) as MockRouteResponseBody;
    createdRouteIds.push(createBody.mockRoute.id);
    expect(createBody.mockRoute.enabled).toBe(true);
    expect(createBody.mockRoute.version).toBe(0);

    const listRes = await authedRequest("/mock-routes");
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as { mockRoutes: MockRouteResponseBody["mockRoute"][] };
    expect(listBody.mockRoutes.some((r) => r.id === createBody.mockRoute.id)).toBe(true);

    const getRes = await authedRequest(`/mock-routes/${createBody.mockRoute.id}`);
    expect(getRes.status).toBe(200);

    // Il Gateway deve riflettere lo stato scritto su DB (invalidazione della
    // router-cache eseguita dalla POST prima di rispondere con successo).
    const gatewayRes = await gatewayRoutes.request(healthPath);
    expect(gatewayRes.status).toBe(200);
    expect(gatewayRes.headers.get("x-mockme")).toBe("m3");
    expect(await gatewayRes.json()).toEqual({ status: "ok" });
  });

  it("supports path params: GET /.../:id matches a concrete GET, POST does not", async () => {
    const createRes = await authedRequest("/mock-routes", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        method: "GET",
        path: userByIdPath,
        statusCode: 200,
        responseBodyTemplate: { received: true },
      }),
    });
    expect(createRes.status).toBe(201);
    const body = (await createRes.json()) as MockRouteResponseBody;
    createdRouteIds.push(body.mockRoute.id);

    const matchedRes = await gatewayRoutes.request(userByIdConcretePath);
    expect(matchedRes.status).toBe(200);
    expect(await matchedRes.json()).toEqual({ received: true });

    const unmatchedRes = await gatewayRoutes.request(userByIdConcretePath, { method: "POST" });
    expect(unmatchedRes.status).toBe(404);
  });

  it("rejects a second active route with the same method+path with 409 DUPLICATE_ACTIVE_ROUTE", async () => {
    const duplicatePath = `/m3-test-duplicate-${uniqueSuffix}`;
    const firstRes = await authedRequest("/mock-routes", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ method: "GET", path: duplicatePath, statusCode: 200 }),
    });
    expect(firstRes.status).toBe(201);
    const firstBody = (await firstRes.json()) as MockRouteResponseBody;
    createdRouteIds.push(firstBody.mockRoute.id);

    const secondRes = await authedRequest("/mock-routes", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ method: "GET", path: duplicatePath, statusCode: 200 }),
    });
    expect(secondRes.status).toBe(409);
    const secondBody = (await secondRes.json()) as { error: { code: string } };
    expect(secondBody.error.code).toBe("DUPLICATE_ACTIVE_ROUTE");
  });

  it("exactly one of several concurrent identical-route creations succeeds (applicative check + DB constraint both map to 409)", async () => {
    const racePath = `/m3-test-race-${uniqueSuffix}`;
    const attempts = 5;
    const responses = await Promise.all(
      Array.from({ length: attempts }, () =>
        authedRequest("/mock-routes", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ method: "GET", path: racePath, statusCode: 200 }),
        }),
      ),
    );

    const created = responses.filter((r) => r.status === 201);
    const conflicts = responses.filter((r) => r.status === 409);
    expect(created.length).toBe(1);
    expect(conflicts.length).toBe(attempts - 1);

    for (const res of conflicts) {
      const body = (await res.json()) as { error: { code: string } };
      expect(body.error.code).toBe("DUPLICATE_ACTIVE_ROUTE");
    }

    const createdBody = (await created[0].json()) as MockRouteResponseBody;
    createdRouteIds.push(createdBody.mockRoute.id);
  });

  it("PATCH increments version and disabling a route makes the Gateway respond 404 for that path", async () => {
    const patchTestPath = `/m3-test-patch-${uniqueSuffix}`;
    const createRes = await authedRequest("/mock-routes", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ method: "GET", path: patchTestPath, statusCode: 200 }),
    });
    const createBody = (await createRes.json()) as MockRouteResponseBody;
    createdRouteIds.push(createBody.mockRoute.id);
    expect(createBody.mockRoute.version).toBe(0);

    // Confermato attivo sul Gateway prima di disabilitarlo.
    const beforeRes = await gatewayRoutes.request(patchTestPath);
    expect(beforeRes.status).toBe(200);

    // `expectedVersion` è obbligatorio dal M5 (FR-21): qui coincide con la
    // versione appena restituita dalla create, nessun conflitto atteso.
    const patchRes = await authedRequest(`/mock-routes/${createBody.mockRoute.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ expectedVersion: createBody.mockRoute.version, enabled: false }),
    });
    expect(patchRes.status).toBe(200);
    const patchBody = (await patchRes.json()) as MockRouteResponseBody;
    expect(patchBody.mockRoute.enabled).toBe(false);
    expect(patchBody.mockRoute.version).toBe(1);

    const afterRes = await gatewayRoutes.request(patchTestPath);
    expect(afterRes.status).toBe(404);
  });

  it("DELETE removes the route and the Gateway responds 404 for that path", async () => {
    const deleteTestPath = `/m3-test-delete-${uniqueSuffix}`;
    const createRes = await authedRequest("/mock-routes", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ method: "GET", path: deleteTestPath, statusCode: 200 }),
    });
    const createBody = (await createRes.json()) as MockRouteResponseBody;

    const beforeRes = await gatewayRoutes.request(deleteTestPath);
    expect(beforeRes.status).toBe(200);

    const deleteRes = await authedRequest(`/mock-routes/${createBody.mockRoute.id}`, {
      method: "DELETE",
    });
    expect(deleteRes.status).toBe(204);

    const afterRes = await gatewayRoutes.request(deleteTestPath);
    expect(afterRes.status).toBe(404);

    const getRes = await authedRequest(`/mock-routes/${createBody.mockRoute.id}`);
    expect(getRes.status).toBe(404);
  });

  it("rejects an invalid create payload (path not starting with '/') with 400 VALIDATION_ERROR", async () => {
    const res = await authedRequest("/mock-routes", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ method: "GET", path: "no-leading-slash" }),
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: { code: string } };
    expect(body.error.code).toBe("VALIDATION_ERROR");
  });

  // FR-04 supporta solo path parameter "semplici" (`:id`), non l'intera
  // grammatica di Hono (rilevato da codex exec review, Milestone 9): un path
  // che usasse queste estensioni farebbe divergere il Tester integrato dal
  // Gateway reale (packages/shared/src/path-params.ts non le replica). Va
  // quindi rifiutato qui, non lasciato passare per poi comportarsi in modo
  // sottilmente diverso nel Tester.
  it("rejects a path using Hono's '{pattern}' matching syntax with 400 VALIDATION_ERROR", async () => {
    const res = await authedRequest("/mock-routes", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ method: "GET", path: "/files/:path{.+}" }),
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: { code: string } };
    expect(body.error.code).toBe("VALIDATION_ERROR");
  });

  it("rejects a path using Hono's trailing '?' optional-parameter syntax with 400 VALIDATION_ERROR", async () => {
    const res = await authedRequest("/mock-routes", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ method: "GET", path: "/users/:id?" }),
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: { code: string } };
    expect(body.error.code).toBe("VALIDATION_ERROR");
  });
});
