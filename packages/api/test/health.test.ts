import { describe, expect, it } from "vitest";

import { gatewayRoutes } from "../src/runtime/gateway.js";
import { managementRoutes } from "../src/control-plane/management.js";

describe("health checks", () => {
  it("Management API responds 200 {status: ok} on /health", async () => {
    const res = await managementRoutes.request("/health");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "ok" });
  });

  it("Mock Gateway responds 200 {status: ok} on /health", async () => {
    const res = await gatewayRoutes.request("/health");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "ok" });
  });
});
