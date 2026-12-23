import type { SandboxOutput, SandboxReply } from "./protocol.ts";

/**
 * Prepara l'isolate e restituisce la funzione che esegue l'export del bundle.
 *
 * Viene trasformata in testo e compilata **dentro** l'isolate: non può usare
 * niente che stia fuori dal proprio corpo. Gira nello stesso realm del codice
 * dell'utente, che può alterarla: per questo il server ricontrolla il risultato.
 */
export function bootstrap() {
  const MAX_LOGS = 100;
  const MAX_LOG_LENGTH = 2000;
  const { stringify, parse } = JSON;
  const logs: string[] = [];

  // La sua memoria non conta nel limite dell'isolate.
  Reflect.deleteProperty(globalThis, "WebAssembly");

  const format = (value: unknown): string => {
    if (typeof value === "string") return value;
    if (value instanceof Error) return String(value.stack ?? value);
    try {
      return stringify(value) ?? String(value);
    } catch {
      return String(value);
    }
  };
  const log = (...values: unknown[]) => {
    if (logs.length < MAX_LOGS) logs.push(values.map(format).join(" ").slice(0, MAX_LOG_LENGTH));
  };
  Object.defineProperty(globalThis, "console", {
    value: { log, info: log, warn: log, error: log, debug: log },
  });

  /**
   * `JSON.stringify` scarta in silenzio funzioni, Map e simili. Qui invece
   * diventano un errore che dice dove si trova il valore.
   */
  const check = (value: unknown, path: string, isState: boolean, parents: unknown[]): void => {
    if (value === null || typeof value === "string" || typeof value === "boolean") return;
    if (typeof value === "number") {
      if (!Number.isFinite(value)) throw new TypeError(`${path} is ${value}, which is not JSON`);
      return;
    }
    if (typeof value !== "object") {
      throw new TypeError(`${path} is a ${typeof value}, which is not JSON`);
    }
    if (parents.includes(value)) throw new TypeError(`${path} is a circular reference`);
    const next = [...parents, value];
    if (Array.isArray(value)) {
      for (let i = 0; i < value.length; i++) check(value[i], `${path}[${i}]`, isState, next);
      return;
    }
    // Una data in una risposta diventa testo, come in un'API vera. Nello stato
    // no: alla richiesta dopo il tipo direbbe Date e il valore sarebbe una stringa.
    if (!isState && value instanceof Date) return;
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== null && prototype !== Object.prototype) {
      const name = prototype.constructor?.name || "class instance";
      throw new TypeError(`${path} is a ${name}, which is not JSON`);
    }
    for (const [key, item] of Object.entries(value)) {
      if (item !== undefined) check(item, `${path}.${key}`, isState, next);
    }
  };
  const toJson = (value: unknown, path: string, isState: boolean): string => {
    check(value, path, isState, []);
    return stringify(value);
  };
  const stateToJson = (state: unknown): string => {
    if (typeof state !== "object" || state === null) throw new TypeError("state must be an object");
    return toJson(state, "state", true);
  };

  const fail = (code: "HANDLER_ERROR" | "INVALID_REPLY", error: unknown): string => {
    let message = "Unknown error";
    let stack: string | undefined;
    try {
      if (error instanceof Error) {
        message = `${error.name}: ${error.message}`;
        stack = String(error.stack);
      } else {
        message = `Thrown value: ${format(error)}`;
      }
    } catch {
      // Un oggetto ostile può lanciare anche mentre lo si descrive.
    }
    const output: SandboxOutput = { ok: false, code, message: message.slice(0, 2000), logs };
    if (stack !== undefined) output.stack = stack.slice(0, 10_000);
    return stringify(output);
  };

  const runHandler = async (handler: unknown, request: string, stateJson: string) => {
    const replies = new WeakMap<object, SandboxReply>();
    const reply = (
      status: number,
      body?: unknown,
      options?: { headers?: unknown; delay?: unknown },
    ) => {
      const result = Object.freeze({});
      replies.set(result, {
        status,
        headers: options?.headers ?? {},
        delay: options?.delay ?? 0,
        body:
          body === undefined
            ? { type: "none" }
            : typeof body === "string"
              ? { type: "text", value: body }
              : { type: "json", value: toJson(body, "body", false) },
      });
      return result;
    };
    if (typeof handler !== "function") throw new TypeError("The default export is not a handler");
    const context = { ...parse(request), state: parse(stateJson), reply };
    const returned: unknown = await handler(context);
    const value =
      typeof returned === "object" && returned !== null ? replies.get(returned) : undefined;
    if (!value) return fail("INVALID_REPLY", new TypeError("The handler must return reply(…)"));
    const output: SandboxOutput = {
      ok: true,
      reply: value,
      state: stateToJson(context.state),
      logs,
    };
    return stringify(output);
  };

  return async (exported: unknown, request: string | null, state: string | null) => {
    try {
      if (request !== null && state !== null) return await runHandler(exported, request, state);
      const output: SandboxOutput = { ok: true, state: stateToJson(exported), logs };
      return stringify(output);
    } catch (error) {
      return fail("HANDLER_ERROR", error);
    }
  };
}
