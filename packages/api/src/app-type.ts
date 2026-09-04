/**
 * Entrypoint di soli tipi per il client RPC di Hono (`hc<AppType>()`).
 *
 * `packages/web` importa questo modulo con `import type` (mai come valore):
 * l'import viene interamente eraso in fase di compilazione, quindi non porta
 * con sé alcun effetto collaterale a runtime (in particolare non esegue
 * `packages/api/src/db/client.ts`, che richiede `DATABASE_URL`). Esposto
 * tramite l'entry `./app-type` di `packages/api/package.json` (`exports`),
 * risolta come dipendenza workspace `@mockme/api`. Vedi docs/technical-spec.md,
 * sezione "Proposed design", per la scelta di Hono RPC invece di un layer
 * contratti separato.
 */
export type { ManagementAppType as AppType } from "./control-plane/management.js";
