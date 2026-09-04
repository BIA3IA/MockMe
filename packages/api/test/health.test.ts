import { describe, expect, it } from "vitest";

import { gatewayRoutes } from "../src/runtime/gateway.js";
import { managementRoutes } from "../src/control-plane/management.js";

describe("health checks", () => {
  it("Management API responds 200 {status: ok} on /health", async () => {
    const res = await managementRoutes.request("/health");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "ok" });
  });

  // A partire dal Milestone 3 il Mock Gateway non riserva più alcun path:
  // `/health` (o qualunque altro) risponde solo se esiste una mock route
  // attiva corrispondente nella router-cache (vedi src/runtime/gateway.ts e
  // src/runtime/router-cache.ts). Senza alcuna route registrata, ogni path
  // deve produrre il comportamento di default di Hono (404) — coperto anche,
  // end-to-end con Postgres reale, da test/mock-routes.test.ts.
  it("Mock Gateway responds 404 on any path when no mock route is registered", async () => {
    const res = await gatewayRoutes.request("/health");
    expect(res.status).toBe(404);
  });
});
