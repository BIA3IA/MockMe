/**
 * Contratto del contesto passato a una Dynamic Rule (Milestone 6, FR-10).
 *
 * Questo tipo ha **due consumatori distinti**, ed è per questo che vive in
 * `shared` e non dentro `api`:
 * 1. il server, che costruisce il contesto reale ad ogni richiesta del Gateway
 *    (M7) e tipizza l'executor (`packages/api/src/runtime/rule-executor.ts`);
 * 2. l'editor Monaco (M8), che carica le stesse dichiarazioni via
 *    `typescriptDefaults.addExtraLib` per offrire autocomplete su `request.*`.
 *
 * ⚠️ `MOCK_RULE_CONTEXT_DECLARATIONS` (il testo `.d.ts` iniettato nel
 * compile-gate e, in futuro, in Monaco) e le interfacce TypeScript qui sotto
 * descrivono **la stessa forma** e vanno modificate insieme. La duplicazione è
 * inevitabile — il compile-gate ha bisogno del *testo* delle dichiarazioni, non
 * di un tipo — ma non è lasciata all'attenzione del lettore: la suite
 * `packages/api/test/rule-executor-security.test.ts` verifica campo per campo
 * che ogni proprietà di `MockRuleContext` sia accettata dal compile-gate e che
 * una proprietà inesistente venga rifiutata, quindi una divergenza fa fallire i
 * test invece di passare inosservata.
 */

/** Richiesta HTTP reale così come la vede una Dynamic Rule (FR-04, FR-05, FR-10). */
export interface MockRuleRequestContext {
  /** Method HTTP in maiuscolo, es. `"GET"`. */
  method: string;
  /** Path effettivamente richiesto, es. `"/users/42"`. */
  path: string;
  /** Path parameters risolti dal matching della route, es. `{ id: "42" }`. */
  params: Record<string, string>;
  /** Query string; un valore è un array quando la chiave compare più volte. */
  query: Record<string, string | string[]>;
  /** Header della richiesta, con nomi in minuscolo. */
  headers: Record<string, string>;
  /** Body della richiesta già parsato quando è JSON, altrimenti `null`. */
  body: unknown;
}

/** Oggetto radice iniettato nella sandbox come `context` (FR-10). */
export interface MockRuleContext {
  request: MockRuleRequestContext;
  /** Istante di ricezione della richiesta, in formato ISO 8601. */
  timestamp: string;
}

/**
 * Testo delle dichiarazioni TypeScript visibili al codice utente.
 *
 * Oltre a `context` sono in scope anche `request` e `timestamp`, così che
 * l'esempio del product-spec (`return request.params.id;`) funzioni alla
 * lettera senza obbligare a scrivere `context.request.params.id`. Le due forme
 * sono equivalenti: `request`/`timestamp` sono destrutturati da `context` nel
 * wrapper generato (vedi `rule-executor.ts`).
 *
 * Nota deliberata: qui **non** vengono dichiarati `console`, `fetch`, `require`,
 * `process`, `setTimeout`. Nessuno di essi esiste nella sandbox, e non
 * dichiararli fa sì che il compile-gate li rifiuti già al salvataggio con un
 * errore leggibile, invece di lasciar fallire la rule a tempo di richiesta.
 */
export const MOCK_RULE_CONTEXT_DECLARATIONS = `
interface MockRuleRequestContext {
  /** Method HTTP in maiuscolo, es. "GET". */
  method: string;
  /** Path effettivamente richiesto, es. "/users/42". */
  path: string;
  /** Path parameters risolti dal matching della route, es. { id: "42" }. */
  params: Record<string, string>;
  /** Query string; un valore è un array quando la chiave compare più volte. */
  query: Record<string, string | string[]>;
  /** Header della richiesta, con nomi in minuscolo. */
  headers: Record<string, string>;
  /** Body della richiesta già parsato quando è JSON, altrimenti null. */
  body: unknown;
}

interface MockRuleContext {
  request: MockRuleRequestContext;
  /** Istante di ricezione della richiesta, in formato ISO 8601. */
  timestamp: string;
}
`;

/**
 * Costruisce un `MockRuleContext` completo a partire da un override parziale.
 *
 * Serve ai test del motore in M6 e sarà il punto in cui il Gateway (M7)
 * materializza il contesto da una richiesta Hono, così che esista un solo posto
 * che sa quali sono i default di ogni campo.
 */
export function createMockRuleContext(
  overrides: {
    request?: Partial<MockRuleRequestContext>;
    timestamp?: string;
  } = {},
): MockRuleContext {
  return {
    request: {
      method: "GET",
      path: "/",
      params: {},
      query: {},
      headers: {},
      body: null,
      ...overrides.request,
    },
    timestamp: overrides.timestamp ?? new Date().toISOString(),
  };
}
