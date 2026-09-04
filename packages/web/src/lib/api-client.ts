/**
 * Client RPC di Hono (`hc<AppType>()`) per la Management API.
 *
 * `AppType` è di soli tipi (`import type`): questo import viene interamente
 * eraso in fase di compilazione, non porta con sé alcun effetto collaterale
 * a runtime (vedi packages/api/src/app-type.ts).
 *
 * Base URL: `/api`, relativo all'origine corrente. In sviluppo il proxy di
 * Vite (vedi vite.config.ts) inoltra a `http://localhost:4000`; in produzione
 * `web` è servita dalla stessa origine della Management API (nessun bisogno
 * di URL assoluto né di CORS, vedi docs/technical-spec.md, "Deployment").
 */
import { hc } from "hono/client";
import type { AppType } from "@mockme/api/app-type";

export const apiClient = hc<AppType>("/api", {
  init: { credentials: "include" },
});
