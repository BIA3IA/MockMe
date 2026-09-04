import { Hono } from "hono";

/**
 * Mock Gateway (Runtime Plane).
 *
 * Router montato a path radice (nessun prefisso) dall'entrypoint
 * (`src/index.ts`), su una porta dedicata separata dalla Management API.
 * A partire dal Milestone 3 risolverà le richieste reali verso le Mock
 * Route attive (vedi docs/technical-spec.md). Per ora espone solo
 * l'health check.
 */
export const gatewayRoutes = new Hono();

gatewayRoutes.get("/health", (c) => c.json({ status: "ok" }));
