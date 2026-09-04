import { Hono } from "hono";

/**
 * Management API (Control Plane).
 *
 * Router montato sotto il prefisso `/api` dall'entrypoint (`src/index.ts`).
 * A partire dal Milestone 2 ospiterà autenticazione e CRUD di MockRoute,
 * Group, Tag, DynamicRule (vedi docs/technical-spec.md). Per ora espone
 * solo l'health check.
 */
export const managementRoutes = new Hono();

managementRoutes.get("/health", (c) => c.json({ status: "ok" }));
