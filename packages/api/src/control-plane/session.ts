/**
 * Costanti e helper di configurazione per le sessioni server-side.
 * Vedi docs/technical-spec.md, sezione "Security and privacy".
 */

export const SESSION_COOKIE_NAME = "mockme_session";

/** 7 giorni, in millisecondi. */
export const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export function getSessionSecret(): string {
  const secret = process.env.SESSION_SECRET;
  if (!secret) {
    throw new Error(
      "SESSION_SECRET non impostata: copia packages/api/.env.example in .env e imposta un valore.",
    );
  }
  return secret;
}
