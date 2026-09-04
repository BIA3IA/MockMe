import { Hono } from "hono";

import { getGatewayRouter } from "./router-cache.js";

/**
 * Mock Gateway (Runtime Plane).
 *
 * Router montato a path radice (nessun prefisso) dall'entrypoint
 * (`src/index.ts`), su una porta dedicata separata dalla Management API.
 *
 * A partire dal Milestone 3 nessun path è più riservato su questa porta:
 * ogni richiesta viene delegata al router corrente della router-cache
 * (`./router-cache.ts`, pattern "rebuild-and-swap"). Se nessuna mock route
 * attiva corrisponde, si applica il comportamento di default di Hono
 * (`404`), come previsto da docs/technical-spec.md, "Failure and recovery
 * behavior" — una route disabilitata è trattata identicamente a "nessun
 * match".
 *
 * Nota: prima del Milestone 3 questo router esponeva uno stub statico
 * `GET /health`. È stato rimosso deliberatamente: un utente deve poter
 * creare una vera mock route su quel path esatto (FR-07, il flow
 * "Quickstart" del product-spec usa proprio `/health` come primo esempio) e
 * il Gateway deve onorarne fedelmente lo stato configurato — incluso
 * disable → 404 — cosa incompatibile con uno stub riservato che avrebbe
 * sempre risposto 200 a prescindere. La Management API mantiene il proprio
 * `/api/health` per un liveness check indipendente dallo stato delle route.
 */
export const gatewayRoutes = new Hono();

gatewayRoutes.all("*", (c) => getGatewayRouter().fetch(c.req.raw, c.env));
