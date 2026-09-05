/**
 * Contratti condivisi tra `api` e `web`.
 *
 * A partire dal Milestone 2: schemi Zod di autenticazione (unica fonte di
 * verità per validazione/DTO). A partire dal Milestone 3: schemi Zod delle
 * Mock Route. A partire dal Milestone 4: schemi Zod di Group e Tag, e i
 * campi/filtri aggiuntivi di Mock Route (group/tag, ricerca, enabled). A
 * partire dal Milestone 5: contratto della concorrenza ottimistica
 * (`expectedVersion`, `STALE_VERSION`). A partire dal Milestone 6: schemi Zod
 * delle Dynamic Rule e il tipo `MockRuleContext` con le dichiarazioni
 * TypeScript visibili al codice utente. Vedi docs/technical-spec.md.
 */
export * from "./path-params.js";
export * from "./rule-context.js";
export * from "./schemas/auth.js";
export * from "./schemas/concurrency.js";
export * from "./schemas/dynamic-rules.js";
export * from "./schemas/mock-routes.js";
export * from "./schemas/groups.js";
export * from "./schemas/tags.js";
