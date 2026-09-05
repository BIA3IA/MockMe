/**
 * Test di integrazione del Milestone 9 (Tester integrato, FR-20):
 * `POST /api/mock-routes/:id/test`.
 *
 * Il criterio centrale del milestone è che il Tester e il Mock Gateway reale
 * producano **lo stesso identico output** (docs/roadmap.md, Milestone 9,
 * "Verification"). Ogni test qui sotto esegue quindi entrambe le strade sulla
 * stessa route — l'endpoint di test *e* una richiesta reale a `gatewayRoutes` —
 * e confronta status, header e body grezzo, invece di asserire su valori
 * attesi scritti a mano (che potrebbero coincidere con l'aspettativa
 * dell'autore del test e non con il comportamento reale del Gateway).
 *
 * Richiede un Postgres reale, raggiungibile e migrato: stesso pattern di
 * test/placeholder-gateway.test.ts (`describe.skipIf`).
 */
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { TestMockRouteResult } from "@mockme/shared";

import { managementRoutes } from "../src/control-plane/management.js";
import { SESSION_COOKIE_NAME } from "../src/control-plane/session.js";
import { db } from "../src/db/client.js";
import { dynamicRules, mockRoutes, sessions, users } from "../src/db/schema.js";
import { createUser } from "../src/db/users.js";
import { gatewayRoutes } from "../src/runtime/gateway.js";

const TEST_EMAIL = `m9-tester-${Date.now()}@example.test`;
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

interface ApiErrorBody {
  error: { code: string; message: string; details?: unknown };
}

describe.skipIf(!dbAvailable)("Tester integrato (richiede Postgres reale)", () => {
  let createdUserId: string | null = null;
  let sessionCookie = "";
  const createdRouteIds: string[] = [];
  const createdRuleIds: string[] = [];
  const suffix = Date.now();

  beforeAll(async () => {
    const user = await createUser({
      email: TEST_EMAIL,
      password: TEST_PASSWORD,
      displayName: "Utente di test M9",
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
    for (const id of createdRuleIds) {
      await db.delete(dynamicRules).where(eq(dynamicRules.id, id));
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

  async function createRule(name: string, sourceTs: string): Promise<string> {
    const res = await authedRequest("/dynamic-rules", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name, sourceTs }),
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { dynamicRule: { id: string } };
    createdRuleIds.push(body.dynamicRule.id);
    return body.dynamicRule.id;
  }

  async function createRoute(input: {
    method: string;
    path: string;
    statusCode?: number;
    responseHeaders?: Record<string, string>;
    responseBodyTemplate?: unknown;
    enabled?: boolean;
  }): Promise<string> {
    const res = await authedRequest("/mock-routes", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ statusCode: 200, ...input }),
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { mockRoute: { id: string } };
    createdRouteIds.push(body.mockRoute.id);
    return body.mockRoute.id;
  }

  async function runTest(
    routeId: string,
    input: Record<string, unknown> = {},
  ): Promise<{ status: number; result: TestMockRouteResult | null; error: ApiErrorBody | null }> {
    const res = await authedRequest(`/mock-routes/${routeId}/test`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(input),
    });
    const body: unknown = await res.json();
    if (res.status === 200) {
      return { status: res.status, result: (body as { result: TestMockRouteResult }).result, error: null };
    }
    return { status: res.status, result: null, error: body as ApiErrorBody };
  }

  it("route statica: status, header e body coincidono con la chiamata reale al Gateway", async () => {
    const path = `/m9-static-${suffix}`;
    const routeId = await createRoute({
      method: "GET",
      path,
      statusCode: 201,
      responseHeaders: { "x-mockme": "static" },
      responseBodyTemplate: { status: "ok", nested: { n: 1, list: [true, null] } },
    });

    const { status, result } = await runTest(routeId);
    expect(status).toBe(200);
    expect(result?.outcome).toBe("success");

    const gatewayRes = await gatewayRoutes.request(path);
    const gatewayText = await gatewayRes.text();

    expect(result?.status).toBe(gatewayRes.status);
    expect(result?.bodyText).toBe(gatewayText);
    expect(result?.headers["x-mockme"]).toBe(gatewayRes.headers.get("x-mockme"));
    expect(result?.headers["content-type"]).toBe(gatewayRes.headers.get("content-type"));
    expect(result?.executedRules).toEqual([]);
    expect(result?.warnings).toEqual([]);
    expect(result?.request).toEqual({ method: "GET", path });
  });

  it("route dinamica: params, query, header e body dell'utente producono lo stesso body del Gateway", async () => {
    const ruleName = `m9Echo${suffix}`;
    await createRule(
      ruleName,
      [
        "const body = request.body as { username?: string } | null;",
        "return {",
        "  id: Number(request.params.id),",
        "  tags: request.query.tag,",
        "  auth: request.headers['x-test-auth'] ?? null,",
        "  username: body?.username ?? null,",
        "  path: request.path,",
        "  method: request.method,",
        "};",
      ].join("\n"),
    );

    const path = `/m9-echo-${suffix}/:id`;
    const routeId = await createRoute({
      method: "POST",
      path,
      responseBodyTemplate: { echo: `{{${ruleName}}}`, greeting: `Hello {{${ruleName}}}` },
    });

    const { result } = await runTest(routeId, {
      params: { id: "42" },
      query: { tag: ["a", "b"] },
      headers: { "X-Test-Auth": "token-123" },
      body: { username: "Bianca" },
    });

    expect(result?.outcome).toBe("success");
    expect(result?.request.path).toBe(`/m9-echo-${suffix}/42`);
    // Ogni occorrenza del placeholder esegue la rule indipendentemente (FR-09).
    expect(result?.executedRules).toEqual([ruleName, ruleName]);

    // La stessa richiesta, fatta davvero al Gateway: il Tester deve coincidere
    // byte per byte, header compresi.
    const gatewayRes = await gatewayRoutes.request(`/m9-echo-${suffix}/42?tag=a&tag=b`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-test-auth": "token-123" },
      body: JSON.stringify({ username: "Bianca" }),
    });
    const gatewayText = await gatewayRes.text();

    expect(result?.status).toBe(gatewayRes.status);
    expect(result?.bodyText).toBe(gatewayText);
    expect(result?.headers["content-type"]).toBe(gatewayRes.headers.get("content-type"));

    // E il contenuto è davvero quello atteso (non due errori identici).
    expect(result?.body).toEqual({
      echo: {
        id: 42,
        tags: ["a", "b"],
        auth: "token-123",
        username: "Bianca",
        path: `/m9-echo-${suffix}/42`,
        method: "POST",
      },
      greeting: expect.stringContaining('Hello {"id":42'),
    });
  });

  it("rule che fallisce: 200 con outcome ruleError, e il body è quello che il Gateway servirebbe", async () => {
    const ruleName = `m9Boom${suffix}`;
    await createRule(ruleName, `throw new Error("esplosione controllata");`);
    const path = `/m9-boom-${suffix}`;
    const routeId = await createRoute({
      method: "GET",
      path,
      responseBodyTemplate: { value: `{{${ruleName}}}` },
    });

    const { status, result } = await runTest(routeId);

    // Scelta di forma dell'API: la richiesta di test è riuscita (200), il
    // fallimento della rule è il suo risultato.
    expect(status).toBe(200);
    expect(result?.outcome).toBe("ruleError");
    expect(result?.ruleError?.code).toBe("RULE_EXECUTION_ERROR");
    expect(result?.ruleError?.ruleName).toBe(ruleName);
    expect(result?.ruleError?.ruleErrorCode).toBe("RULE_RUNTIME_ERROR");
    expect(result?.ruleError?.message).toContain("esplosione controllata");
    expect(result?.executedRules).toEqual([ruleName]);

    // …e lo status/body riportati sono esattamente quelli che un client reale
    // riceverebbe dal Gateway, nella forma errore standard del progetto.
    const gatewayRes = await gatewayRoutes.request(path);
    expect(result?.status).toBe(500);
    expect(gatewayRes.status).toBe(500);
    expect(result?.body).toEqual(await gatewayRes.json());
  });

  it("placeholder verso una rule inesistente: UNKNOWN_RULE con il nome della rule", async () => {
    const missingRule = `m9Missing${suffix}`;
    const path = `/m9-unknown-${suffix}`;
    const routeId = await createRoute({
      method: "GET",
      path,
      responseBodyTemplate: { value: `{{${missingRule}}}` },
    });

    const { status, result } = await runTest(routeId);
    expect(status).toBe(200);
    expect(result?.outcome).toBe("ruleError");
    expect(result?.ruleError?.code).toBe("UNKNOWN_RULE");
    expect(result?.ruleError?.ruleName).toBe(missingRule);
    expect(result?.ruleError?.ruleErrorCode).toBeUndefined();
    // Nessuna rule è stata eseguita: il collegamento manca a monte.
    expect(result?.executedRules).toEqual([]);

    const gatewayRes = await gatewayRoutes.request(path);
    expect(result?.status).toBe(gatewayRes.status);
    expect(result?.body).toEqual(await gatewayRes.json());
  });

  it("legge il sorgente della rule fresco da DB, non dallo snapshot della router-cache", async () => {
    const ruleName = `m9Fresh${suffix}`;
    const ruleId = await createRule(ruleName, `return "prima";`);
    const path = `/m9-fresh-${suffix}`;
    const routeId = await createRoute({
      method: "GET",
      path,
      responseBodyTemplate: { v: `{{${ruleName}}}` },
    });

    expect((await runTest(routeId)).result?.body).toEqual({ v: "prima" });

    // Scrittura diretta su DB: nessuna invalidazione della router-cache, quindi
    // il Gateway continua deliberatamente a servire lo snapshot precedente.
    await db.update(dynamicRules).set({ sourceTs: `return "dopo";` }).where(eq(dynamicRules.id, ruleId));

    expect(await (await gatewayRoutes.request(path)).json()).toEqual({ v: "prima" });
    expect((await runTest(routeId)).result?.body).toEqual({ v: "dopo" });
  });

  it("route disabilitata: eseguita con un warning esplicito (il Gateway reale risponderebbe 404)", async () => {
    const path = `/m9-disabled-${suffix}`;
    const routeId = await createRoute({
      method: "GET",
      path,
      enabled: false,
      responseBodyTemplate: { status: "bozza" },
    });

    const { result } = await runTest(routeId);
    expect(result?.outcome).toBe("success");
    expect(result?.status).toBe(200);
    expect(result?.body).toEqual({ status: "bozza" });
    expect(result?.warnings.join(" ")).toContain("404");

    expect((await gatewayRoutes.request(path)).status).toBe(404);
  });

  it("una chiave `__proto__` nella query arriva alla rule esattamente come dal Gateway", async () => {
    const ruleName = `m9Proto${suffix}`;
    await createRule(ruleName, "return request.query;");
    const path = `/m9-proto-${suffix}`;
    const routeId = await createRoute({
      method: "GET",
      path,
      responseBodyTemplate: { query: `{{${ruleName}}}` },
    });

    // Chiave computata e non `__proto__: "pwned"` letterale: in un object
    // literal la forma letterale imposterebbe il prototype invece di creare la
    // proprietà, e il test non spedirebbe affatto la chiave.
    const { result } = await runTest(routeId, { query: { ["__proto__"]: "pwned", ok: "1" } });
    const gatewayRes = await gatewayRoutes.request(`${path}?__proto__=pwned&ok=1`);

    expect(result?.bodyText).toBe(await gatewayRes.text());
    expect(result?.bodyText).toContain("pwned");
  });

  // Rilevato da codex exec review (Milestone 9, packages/shared/src/path-params.ts):
  // un path param chiamato `constructor` è valido (nessuna restrizione oltre
  // "non {}/non termina con ?" in mockRoutePathSchema) e un accesso diretto
  // `input.params["constructor"]` su un record ordinario leggerebbe la
  // funzione nativa `Object` ereditata da `Object.prototype` invece di
  // `undefined` — un test "riuscirebbe" silenziosamente con un valore mai
  // scritto dall'utente, invece di essere rifiutato come parametro mancante.
  it("un path param chiamato 'constructor' senza valore fornito è segnalato come mancante, non sostituito con la funzione nativa ereditata", async () => {
    const path = `/m9-inherited-param-${suffix}/:constructor`;
    const routeId = await createRoute({ method: "GET", path, responseBodyTemplate: { ok: true } });

    const { status, error } = await runTest(routeId, { params: {} });
    expect(status).toBe(400);
    expect(error?.error.code).toBe("MISSING_PATH_PARAMS");
    expect(error?.error.details).toEqual({ missingParams: ["constructor"] });

    const { result } = await runTest(routeId, { params: { constructor: "42" } });
    expect(result?.outcome).toBe("success");
    expect(result?.request.path).toBe(`/m9-inherited-param-${suffix}/42`);
  });

  // Rilevato da codex exec review (Milestone 9,
  // packages/shared/src/path-params.ts): Hono accetta un nome di parametro con
  // trattino (`token.match(/^\:([^\{\}]+)(?:\{(.+)\})?$/)`, verificato anche a
  // runtime su un'istanza Hono reale) e lo schema condiviso del path non lo
  // vieta — un regex più stretto (`[A-Za-z0-9_]+`) troncava il nome al
  // trattino, chiedendo/sostituendo il parametro sbagliato.
  it("path parameter con trattino nel nome: stesso comportamento del Gateway reale", async () => {
    const path = `/m9-hyphen-${suffix}/:user-id`;
    const routeId = await createRoute({
      method: "GET",
      path,
      responseBodyTemplate: { received: true },
    });

    const { result } = await runTest(routeId, { params: { "user-id": "42" } });
    expect(result?.outcome).toBe("success");
    expect(result?.request.path).toBe(`/m9-hyphen-${suffix}/42`);

    const gatewayRes = await gatewayRoutes.request(`/m9-hyphen-${suffix}/42`);
    expect(result?.status).toBe(gatewayRes.status);
    expect(result?.bodyText).toBe(await gatewayRes.text());
  });

  it("path parameter mancanti: 400 con l'elenco esatto, nessuna esecuzione", async () => {
    const path = `/m9-params-${suffix}/:id/:slug`;
    const routeId = await createRoute({ method: "GET", path, responseBodyTemplate: { ok: true } });

    const { status, error } = await runTest(routeId, { params: { id: "1" } });
    expect(status).toBe(400);
    expect(error?.error.code).toBe("MISSING_PATH_PARAMS");
    expect(error?.error.details).toEqual({ missingParams: ["slug"] });
  });

  it("route inesistente → 404; richiesta non autenticata → 401", async () => {
    const missingId = "00000000-0000-4000-8000-000000000000";
    const { status, error } = await runTest(missingId);
    expect(status).toBe(404);
    expect(error?.error.code).toBe("MOCK_ROUTE_NOT_FOUND");

    const routeId = await createRoute({
      method: "GET",
      path: `/m9-auth-${suffix}`,
      responseBodyTemplate: { ok: true },
    });
    const anonymousRes = await managementRoutes.request(`/mock-routes/${routeId}/test`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    expect(anonymousRes.status).toBe(401);
  });

  it("una chiamata del Tester non emette il log strutturato del Gateway", async () => {
    const path = `/m9-log-${suffix}`;
    const routeId = await createRoute({ method: "GET", path, responseBodyTemplate: { ok: true } });

    const written: string[] = [];
    const originalWrite = process.stdout.write.bind(process.stdout);
    process.stdout.write = ((chunk: string | Uint8Array, ...rest: unknown[]) => {
      written.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString());
      return (originalWrite as (...args: unknown[]) => boolean)(chunk, ...rest);
    }) as typeof process.stdout.write;

    try {
      await runTest(routeId);
    } finally {
      process.stdout.write = originalWrite;
    }

    // Il traffico simulato dalla dashboard non deve essere indistinguibile dal
    // traffico reale nel log del Gateway (che è la sorgente prevista del futuro
    // Request Inspector).
    expect(written.join("")).not.toContain(`"matchedRouteId":"${routeId}"`);
  });
});
