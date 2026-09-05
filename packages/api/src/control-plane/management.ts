import { Hono } from "hono";
import { cors } from "hono/cors";

import { authMiddleware, type AuthVariables } from "./auth-middleware.js";
import { authRoutes } from "./auth.js";
import { dynamicRulesRoutes } from "./dynamic-rules.js";
import { groupsRoutes } from "./groups.js";
import { mockRoutesRoutes } from "./mock-routes.js";
import { tagsRoutes } from "./tags.js";

/**
 * Management API (Control Plane).
 *
 * Router montato sotto il prefisso `/api` dall'entrypoint (`src/index.ts`).
 * Ospita autenticazione (Milestone 2), CRUD di MockRoute (Milestone 3), CRUD
 * di Group e Tag (Milestone 4) e, a partire dal Milestone 6, CRUD di
 * DynamicRule con compile-gate server-side (vedi docs/technical-spec.md).
 *
 * Nota RPC: tutte le route sono registrate incatenando le chiamate
 * direttamente sull'istanza (`.use().get().route()`), come richiesto da Hono
 * per un'inferenza corretta di `AppType` (vedi `src/app-type.ts`) — vedi
 * anche https://hono.dev/docs/guides/rpc.
 */

// CORS minimo per uso senza il proxy di sviluppo di Vite (produzione con `web`
// servita da un'origine diversa dalla Management API). Se `CORS_ORIGIN` non è
// configurata, la funzione `origin` non produce mai un match: nessun header
// CORS viene aggiunto, comportamento innocuo per richieste same-origin (dev
// via proxy, produzione con `web` servita dallo stesso processo/porta).
const allowedOrigins = (process.env.CORS_ORIGIN ?? "")
  .split(",")
  .map((origin) => origin.trim())
  .filter(Boolean);

export const managementRoutes = new Hono<{ Variables: AuthVariables }>()
  .use(
    "*",
    cors({
      origin: (origin) => (allowedOrigins.includes(origin) ? origin : undefined),
      credentials: true,
    }),
  )
  .use("*", authMiddleware)
  .get("/health", (c) => c.json({ status: "ok" as const }))
  .route("/auth", authRoutes)
  .route("/mock-routes", mockRoutesRoutes)
  .route("/groups", groupsRoutes)
  .route("/tags", tagsRoutes)
  .route("/dynamic-rules", dynamicRulesRoutes);

export type ManagementAppType = typeof managementRoutes;
