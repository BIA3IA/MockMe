/**
 * Contratti condivisi tra `api` e `web`.
 *
 * A partire dal Milestone 2: schemi Zod di autenticazione (unica fonte di
 * verità per validazione/DTO). A partire dal Milestone 3: schemi Zod delle
 * Mock Route. A partire dal Milestone 4: schemi Zod di Group e Tag, e i
 * campi/filtri aggiuntivi di Mock Route (group/tag, ricerca, enabled). A
 * partire dal Milestone 5: contratto della concorrenza ottimistica
 * (`expectedVersion`, `STALE_VERSION`). Il tipo `MockRuleContext` (Dynamic
 * Rules) arriva nei milestone successivi. Vedi docs/technical-spec.md.
 */
export * from "./schemas/auth.js";
export * from "./schemas/concurrency.js";
export * from "./schemas/mock-routes.js";
export * from "./schemas/groups.js";
export * from "./schemas/tags.js";
