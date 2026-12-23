/**
 * Tutto quello che un handler può importare da `mockme`.
 *
 * Questo file finisce dentro la sandbox insieme al codice dell'utente: niente
 * dipendenze, niente API di Node o del browser.
 */

declare const replyBrand: unique symbol;

/** Risultato di `reply()`. Un handler può restituire solo questo. */
export interface Reply {
  readonly [replyBrand]: true;
}

export interface ReplyOptions {
  headers?: Record<string, string | string[]>;
  /** Millisecondi da attendere prima di rispondere. */
  delay?: number;
}

export interface MockContext<Body = unknown, Params = Record<string, string>, State = unknown> {
  method: string;
  path: string;
  params: Params;
  query: Record<string, string | string[] | undefined>;
  /** I nomi sono sempre minuscoli. */
  headers: Record<string, string | undefined>;
  cookies: Record<string, string | undefined>;
  body: Body;
  /** Si modifica direttamente: se l'handler riesce, le modifiche vengono salvate. */
  state: State;
  session: string;
  reply(status: number, body?: unknown, options?: ReplyOptions): Reply;
}

export type MockHandler<Body, Params, State> = (
  context: MockContext<Body, Params, State>,
) => Reply | Promise<Reply>;

/**
 * Il tipo di `mock` in `./$types`: parametri e stato sono quelli della route,
 * il body si può dichiarare con `mock<{ email: string }>(…)`.
 */
export type Mock<Params, State, DefaultBody = unknown> = <Body = DefaultBody>(
  handler: MockHandler<Body, Params, State>,
) => MockHandler<Body, Params, State>;

/** Gli handler usano la versione tipizzata per la propria route, da `./$types`. */
export const mock: Mock<Record<string, string>, unknown> = (handler) => handler;

/** Dichiara lo stato iniziale del progetto in `state.ts`. Il tipo si ricava dai dati. */
export function defineState<State extends object>(state: State): State {
  return state;
}

/** Numero intero casuale tra `min` e `max`, estremi compresi. */
export function random(min: number, max: number): number {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

/** UUID versione 4. Adatto a dati finti, non a segreti: usa `Math.random`. */
export function uuid(): string {
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (char) => {
    const value = Math.floor(Math.random() * 16);
    return (char === "x" ? value : (value & 0x3) | 0x8).toString(16);
  });
}
