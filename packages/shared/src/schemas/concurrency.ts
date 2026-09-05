/**
 * Contratto condiviso della concorrenza ottimistica (Milestone 5, FR-21).
 *
 * Ogni risorsa versionata (`mock_routes` oggi, `dynamic_rules` da M6 — sono
 * le due tabelle che hanno una colonna `version`, vedi
 * packages/api/src/db/schema.ts) accetta sugli update un `expectedVersion`:
 * la `version` che il client crede corrente. L'update viene applicato dal DB
 * solo se coincide ancora con quella persistita; altrimenti la Management API
 * risponde `409 STALE_VERSION` con `details.currentVersion` (vedi
 * docs/technical-spec.md, "Interfaces and contracts").
 *
 * `expectedVersion` è deliberatamente **obbligatorio** e senza default: un
 * default (o l'opzionalità) permetterebbe a un client di saltare il controllo
 * per omissione, riaprendo esattamente la sovrascrittura invisibile che FR-21
 * vieta. Meglio un `400 VALIDATION_ERROR` rumoroso che un update silenzioso.
 */
import { z } from "zod";

export const expectedVersionSchema = z
  .number()
  .int("expectedVersion deve essere un intero.")
  .min(0, "expectedVersion non può essere negativo.");

/** Codice errore standard di conflitto di versione (409). */
export const STALE_VERSION_ERROR_CODE = "STALE_VERSION";

/**
 * `details` di una risposta `409 STALE_VERSION`: la versione realmente
 * corrente su DB, così il client sa da dove ripartire senza doverla indovinare.
 */
export const staleVersionDetailsSchema = z.object({
  currentVersion: z.number().int(),
});
export type StaleVersionDetails = z.infer<typeof staleVersionDetailsSchema>;
