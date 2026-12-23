import { GatewayError } from "./errors.ts";

export const MAX_SESSIONS = 200;
export const MAX_WAITING = 50;

/** La sessione di chi non ne indica una: `/{slug}` e `/{slug}~default` coincidono. */
export const COMMON_SESSION = "default";

interface Session {
  state: string;
  /** Si risolve quando l'ultimo handler in coda ha finito. */
  tail: Promise<unknown>;
  waiting: number;
}

/**
 * Lo stato di ogni sessione di un progetto, per ora in memoria. Gli handler
 * della stessa sessione vanno uno alla volta, così nessuna modifica si perde.
 */
export class Sessions {
  readonly #sessions = new Map<string, Session>();
  readonly #initialState: string;

  constructor(initialState: string) {
    this.#initialState = initialState;
  }

  /** Se `run` restituisce uno stato nuovo, lo salva prima di passare al prossimo. */
  async use<Result extends { state?: string }>(
    name: string,
    run: (state: string) => Promise<Result>,
  ): Promise<Result> {
    const session = this.#open(name);
    if (session.waiting >= MAX_WAITING) {
      throw new GatewayError("BUSY", "Too many requests are waiting in this session");
    }
    session.waiting++;
    const result = session.tail.then(async () => {
      const value = await run(session.state);
      if (value.state !== undefined) session.state = value.state;
      return value;
    });
    session.tail = result.catch(() => {});
    try {
      return await result;
    } finally {
      session.waiting--;
    }
  }

  #open(name: string): Session {
    const existing = this.#sessions.get(name);
    if (existing) return existing;
    // La sessione comune non conta: deve funzionare sempre.
    const named = this.#sessions.size - Number(this.#sessions.has(COMMON_SESSION));
    if (name !== COMMON_SESSION && named >= MAX_SESSIONS) {
      throw new GatewayError("SESSION_LIMIT", `A project can have ${MAX_SESSIONS} sessions`);
    }
    const session: Session = { state: this.#initialState, tail: Promise.resolve(), waiting: 0 };
    this.#sessions.set(name, session);
    return session;
  }
}
