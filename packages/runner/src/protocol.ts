/**
 * Messaggi tra il server e i processi runner.
 *
 * Contengono solo stringhe e numeri: nessun riferimento a percorsi, segreti o
 * database. Così un giorno il runner potrà stare anche su un'altra macchina.
 */

export const PROTOCOL_VERSION = 1;

export interface Limits {
  /** Tempo di esecuzione dell'isolate. */
  cpuMs: number;
  /** Tempo totale, attese comprese. */
  totalMs: number;
  memoryMb: number;
}

export const DEFAULT_LIMITS: Limits = {
  cpuMs: 200,
  totalMs: 500,
  memoryMb: 32,
};

/** I dati della richiesta che l'handler riceve, senza stato e senza `reply`. */
export interface HandlerRequest {
  method: string;
  path: string;
  params: Record<string, string>;
  query: Record<string, string | string[]>;
  headers: Record<string, string>;
  cookies: Record<string, string>;
  /** Assente quando la richiesta non ha body. */
  body?: unknown;
  session: string;
}

/**
 * `code` è un modulo ES senza import. L'export predefinito è l'handler oppure,
 * per `state`, lo stato iniziale. `request` e `state` sono JSON.
 */
export type Job =
  | { kind: "handler"; code: string; request: string; state: string }
  | { kind: "state"; code: string };

export interface RunMessage {
  v: typeof PROTOCOL_VERSION;
  type: "run";
  id: number;
  job: Job;
  limits: Limits;
}

/** Cosa è successo nel runner. `output` viene dall'isolate e non è fidato. */
export type RunnerResult =
  | { type: "output"; output: string }
  | { type: "timeout" }
  | { type: "memory" }
  | { type: "error"; message: string; stack?: string };

export type RunnerMessage =
  | { v: typeof PROTOCOL_VERSION; type: "ready" }
  | { v: typeof PROTOCOL_VERSION; type: "result"; id: number; result: RunnerResult };

/** Quello che `bootstrap` scrive in `output`, prima di ogni controllo del server. */
export type SandboxOutput =
  | { ok: true; reply?: SandboxReply; state: string; logs: string[] }
  | {
      ok: false;
      code: "HANDLER_ERROR" | "INVALID_REPLY";
      message: string;
      stack?: string;
      logs: string[];
    };

export interface SandboxReply {
  status: unknown;
  headers: unknown;
  delay: unknown;
  /** `text` è una stringa passata a `reply`, `json` un valore già serializzato. */
  body: { type: "none" } | { type: "text" | "json"; value: string };
}
