/**
 * Contratti condivisi tra `api` e `web`.
 *
 * A partire dal Milestone 2: schemi Zod di autenticazione (unica fonte di
 * verità per validazione/DTO). A partire dal Milestone 3: schemi Zod delle
 * Mock Route. Il tipo `MockRuleContext` (Dynamic Rules) arriva nei milestone
 * successivi. Vedi docs/technical-spec.md.
 */
export * from "./schemas/auth.js";
export * from "./schemas/mock-routes.js";
