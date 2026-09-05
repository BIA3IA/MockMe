/**
 * Concorrenza ottimistica (Milestone 5, FR-21) — helper condiviso da tutte le
 * risorse versionate del Control Plane.
 *
 * Invariante che questo modulo esiste per proteggere: **due update concorrenti
 * partiti dalla stessa `version` non possono mai riuscire entrambi**, e
 * nessun update riuscito può sovrascrivere invisibilmente un update altrui.
 *
 * Come viene garantita:
 * - La decisione "scrivo o no" è presa **da Postgres**, in una singola query
 *   `UPDATE ... WHERE id = $1 AND version = $2`, non dal codice applicativo
 *   sulla base di una `SELECT` precedente. Una select-poi-update lascerebbe
 *   una finestra TOCTOU tra la lettura e la scrittura in cui entrambe le
 *   richieste vedono la stessa `version` e scrivono entrambe.
 * - `version` è monotona crescente: la guardia `version = $2` è quindi
 *   inequivocabile (nessun ABA possibile) e non può produrre falsi conflitti.
 * - In `READ COMMITTED` (default di Postgres), se due `UPDATE` concorrenti
 *   colpiscono la stessa riga il secondo si blocca sul lock di riga finché il
 *   primo non committa, poi **rivaluta la `WHERE` sulla riga aggiornata**:
 *   `version` non coincide più, zero righe aggiornate, conflitto rilevato.
 *   Nessun lock esplicito né `SERIALIZABLE` è necessario.
 *
 * La query di lookup che distingue `404` da `409` viene eseguita **solo dopo**
 * un update fallito e serve unicamente a formulare il messaggio d'errore
 * (`details.currentVersion`): non partecipa alla decisione di scrivere, quindi
 * non reintroduce alcuna race.
 *
 * Riuso previsto: `mock_routes` (qui, M5) e `dynamic_rules` (M6) — le due sole
 * tabelle con una colonna `version` (vedi src/db/schema.ts). M6 deve usare
 * questo helper invece di reimplementare la logica.
 */
import { and, eq, sql } from "drizzle-orm";
import type { Context } from "hono";
import type { PgColumn, PgTable, PgUpdateSetSource } from "drizzle-orm/pg-core";
import { STALE_VERSION_ERROR_CODE } from "@mockme/shared";

import { db } from "../db/client.js";
import { errorResponse } from "./errors.js";

/**
 * Forma minima richiesta a una tabella per l'update ottimistico: identità,
 * contatore di versione e tracciamento di chi/quando ha modificato (FR-22).
 * Richiederli qui a livello di tipo evita che una futura risorsa versionata
 * dimentichi di aggiornare `updatedBy`/`updatedAt`.
 */
export type VersionedTable = PgTable & {
  id: PgColumn;
  version: PgColumn;
  updatedBy: PgColumn;
  updatedAt: PgColumn;
};

export type OptimisticUpdateOutcome<TRow> =
  /** Update applicato: `row` è la riga aggiornata (con la nuova `version`). */
  | { status: "updated"; row: TRow }
  /** La riga esiste ma la `version` attesa non è più quella corrente. */
  | { status: "stale"; currentVersion: number }
  /** Nessuna riga con quell'id: mai esistita, oppure cancellata nel frattempo. */
  | { status: "notFound" };

export interface OptimisticUpdateOptions<TTable extends VersionedTable> {
  table: TTable;
  id: string;
  /** `version` che il client crede corrente (dal body della richiesta). */
  expectedVersion: number;
  /** Colonne da aggiornare; `version`/`updatedBy`/`updatedAt` sono gestite qui. */
  set: PgUpdateSetSource<TTable>;
  updatedBy: string;
}

/**
 * Esegue l'update condizionato sulla versione e classifica l'esito.
 *
 * `version` viene incrementata in SQL (`version = version + 1`) anziché
 * scritta come `expectedVersion + 1` calcolato in JS: le due espressioni sono
 * equivalenti data la `WHERE`, ma l'incremento SQL resta corretto per
 * costruzione anche se un domani la guardia venisse rilassata.
 */
export async function updateWithVersionCheck<TTable extends VersionedTable>({
  table,
  id,
  expectedVersion,
  set,
  updatedBy,
}: OptimisticUpdateOptions<TTable>): Promise<OptimisticUpdateOutcome<TTable["$inferSelect"]>> {
  const [updated] = await db
    .update(table)
    .set({
      ...set,
      version: sql`${table.version} + 1`,
      updatedBy,
      updatedAt: new Date(),
    } as PgUpdateSetSource<TTable>)
    .where(and(eq(table.id, id), eq(table.version, expectedVersion)))
    .returning();

  if (updated) {
    return { status: "updated", row: updated as TTable["$inferSelect"] };
  }

  // Solo ora (update già fallito, nessuna scrittura in gioco) si distingue
  // "riga inesistente" da "versione stale", per rispondere 404 vs 409.
  const [current] = await db
    .select({ version: table.version })
    .from(table)
    .where(eq(table.id, id))
    .limit(1);

  if (!current) {
    return { status: "notFound" };
  }
  return { status: "stale", currentVersion: current.version as number };
}

const STALE_VERSION_MESSAGE =
  "La risorsa è stata modificata da qualcun altro: ricarica lo stato corrente e riprova.";

/**
 * Risposta standard di conflitto ottimistico (`409 STALE_VERSION`), con la
 * versione realmente corrente in `details` per permettere un reload mirato
 * (docs/technical-spec.md, "Interfaces and contracts").
 */
export function staleVersionResponse(c: Context, currentVersion: number) {
  return errorResponse(c, 409, STALE_VERSION_ERROR_CODE, STALE_VERSION_MESSAGE, {
    currentVersion,
  });
}
