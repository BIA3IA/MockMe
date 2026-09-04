/**
 * Setup dei test (Vitest): carica `.env` (se presente) e garantisce dei
 * fallback minimi per le variabili lette a import-time da moduli come
 * `src/db/client.ts` e `src/control-plane/session.ts`.
 *
 * Questo NON garantisce un Postgres reale raggiungibile: i test che
 * richiedono un DB reale si auto-escludono (vedi `test/auth.test.ts`,
 * `describe.skipIf`) verificando la connessione in un `try/catch` dedicato.
 */
import "dotenv/config";

process.env.DATABASE_URL ??= "postgres://mockme:mockme@localhost:5432/mockme";
process.env.SESSION_SECRET ??= "test-session-secret-not-for-production";
