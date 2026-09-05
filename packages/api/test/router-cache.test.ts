/**
 * Test unitari (nessun Postgres richiesto) della logica pura di costruzione
 * del router del Mock Gateway (docs/technical-spec.md, "Testing strategy":
 * "matching method+path con path params"). `buildGatewayRouter` è
 * deliberatamente separata da `rebuildRouterCache` (che richiede DB reale)
 * proprio per essere testabile qui senza Postgres — vedi
 * src/runtime/router-cache.ts.
 */
import { describe, expect, it, vi } from "vitest";

import {
  buildGatewayRouter,
  type GatewayRequestLogEntry,
  type MockRouteHandlerConfig,
} from "../src/runtime/router-cache.js";

function route(overrides: Partial<MockRouteHandlerConfig>): MockRouteHandlerConfig {
  return {
    id: "11111111-1111-1111-1111-111111111111",
    method: "GET",
    path: "/health",
    statusCode: 200,
    responseHeaders: {},
    responseBodyTemplate: { status: "ok" },
    ...overrides,
  };
}

describe("buildGatewayRouter", () => {
  it("matches a simple static route and returns the configured status/body", async () => {
    const router = buildGatewayRouter([route({})]);

    const res = await router.request("/health");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "ok" });
  });

  it("supports path params: GET /users/:id matches GET /users/42 with params.id === '42'", async () => {
    const router = buildGatewayRouter([
      route({
        id: "22222222-2222-2222-2222-222222222222",
        method: "GET",
        path: "/users/:id",
        responseBodyTemplate: { received: true },
      }),
    ]);

    const res = await router.request("/users/42");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ received: true });
  });

  it("does not match a different method on the same path (POST vs GET)", async () => {
    const router = buildGatewayRouter([route({ method: "GET", path: "/users/:id" })]);

    const res = await router.request("/users/42", { method: "POST" });
    expect(res.status).toBe(404);
  });

  it("applies configured response headers", async () => {
    const router = buildGatewayRouter([route({ responseHeaders: { "x-custom": "value" } })]);

    const res = await router.request("/health");
    expect(res.headers.get("x-custom")).toBe("value");
  });

  it("writes no body when responseBodyTemplate is absent (e.g. 204)", async () => {
    const router = buildGatewayRouter([
      route({ statusCode: 204, responseBodyTemplate: undefined }),
    ]);

    const res = await router.request("/health");
    expect(res.status).toBe(204);
    const text = await res.text();
    expect(text).toBe("");
  });

  // Dal Milestone 7 un placeholder non è più testo letterale: se non esiste
  // una rule con quel nome nello snapshot passato al router, la richiesta
  // fallisce in modo controllato invece di servire `{{username}}` a un client
  // (docs/technical-spec.md, "Failure and recovery behavior").
  it("does not leave a literal placeholder in the body when no rule matches the name", async () => {
    const router = buildGatewayRouter([
      route({ responseBodyTemplate: { greeting: "Hello {{username}}" } }),
    ]);

    const res = await router.request("/health");
    expect(res.status).toBe(500);
    const body = (await res.json()) as { error: { code: string; details: { ruleName: string } } };
    expect(body.error.code).toBe("UNKNOWN_RULE");
    expect(body.error.details.ruleName).toBe("username");
  });

  it("resolves placeholders when the rule source snapshot contains the referenced rule", async () => {
    const router = buildGatewayRouter(
      [route({ path: "/users/:id", responseBodyTemplate: { id: "{{userId}}" } })],
      new Map([["userId", "return Number(request.params.id);"]]),
    );

    const res = await router.request("/users/42");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ id: 42 });
  });

  it("returns Hono's default 404 when no route matches at all", async () => {
    const router = buildGatewayRouter([route({ path: "/health" })]);

    const res = await router.request("/does-not-exist");
    expect(res.status).toBe(404);
  });

  // Rilevato da codex exec review (M7, packages/api/src/runtime/router-cache.ts
  // readQuery): un `?__proto__=...` costruito con un assegnamento normale
  // (`query[key] = value`) imposta il prototype dell'oggetto invece di
  // crearvi una proprietà, e la query sparisce silenziosamente sia per una
  // Dynamic Rule (`request.query`) sia per il log strutturato.
  it("preserves a __proto__ query key instead of silently dropping it", async () => {
    const router = buildGatewayRouter(
      [route({ responseBodyTemplate: { echoed: "{{echoQuery}}" } })],
      new Map([["echoQuery", "return request.query;"]]),
    );

    const res = await router.request("/health?__proto__=a");
    expect(res.status).toBe(200);
    // Chiave calcolata (`["__proto__"]`), non `{ __proto__: "a" }`: quella
    // sintassi imposterebbe il prototype dell'*expected* stesso, invalidando
    // l'assert — la stessa trappola che questo test verifica nel codice sotto test.
    expect(await res.json()).toEqual({ echoed: { ["__proto__"]: "a" } });
  });

  it("preserves repeated __proto__ query keys as an array", async () => {
    const router = buildGatewayRouter(
      [route({ responseBodyTemplate: { echoed: "{{echoQuery}}" } })],
      new Map([["echoQuery", "return request.query;"]]),
    );

    const res = await router.request("/health?__proto__=a&__proto__=b");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ echoed: { ["__proto__"]: ["a", "b"] } });
  });
});

/**
 * Milestone 9: `buildGatewayRouter` accetta un terzo parametro opzionale
 * (`GatewayRouterOptions`) usato dal Tester integrato per raccogliere il log
 * strutturato invece di scriverlo su stdout. Questi due test fissano
 * l'invariante che conta: **senza** quel parametro il Gateway reale si comporta
 * esattamente come prima, cioè continua a scrivere il proprio log su stdout.
 */
describe("buildGatewayRouter — sink del log strutturato", () => {
  it("senza opzioni scrive il log del Gateway su stdout (comportamento invariato)", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const router = buildGatewayRouter([route({})]);
      await router.request("/health");

      expect(logSpy).toHaveBeenCalledTimes(1);
      const entry = JSON.parse(String(logSpy.mock.calls[0][0])) as { matchedRouteId: string };
      expect(entry.matchedRouteId).toBe("11111111-1111-1111-1111-111111111111");
    } finally {
      logSpy.mockRestore();
    }
  });

  it("con `onRequestLog` consegna l'entry al chiamante e non scrive nulla su stdout", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const collected: GatewayRequestLogEntry[] = [];
    try {
      const router = buildGatewayRouter([route({})], new Map(), {
        onRequestLog: (entry) => collected.push(entry),
      });
      await router.request("/health?a=1");

      expect(logSpy).not.toHaveBeenCalled();
    } finally {
      logSpy.mockRestore();
    }

    expect(collected).toHaveLength(1);
    expect(collected[0].matchedRouteId).toBe("11111111-1111-1111-1111-111111111111");
    expect(collected[0].statusCode).toBe(200);
    expect(collected[0].query).toEqual({ a: "1" });
  });
});
