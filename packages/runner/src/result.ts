import type { RunnerResult } from "./protocol.ts";

/** Traduce ciò che arriva dal runner. Qui niente è fidato: si ricontrolla tutto. */

export const MAX_REPLY_BYTES = 5 * 1024 * 1024;
export const MAX_STATE_BYTES = 1024 * 1024;
export const MAX_DELAY_MS = 30_000;
/** Tutti insieme. Molti client e proxy rifiutano di più. */
export const MAX_HEADER_BYTES = 16 * 1024;
const MAX_LOGS = 100;
const MAX_LOG_LENGTH = 2000;

export type HandlerErrorCode =
  | "HANDLER_ERROR"
  | "INVALID_REPLY"
  | "STATE_TOO_LARGE"
  | "HANDLER_TIMEOUT"
  | "HANDLER_MEMORY"
  | "BUSY";

export interface HandlerFailure {
  ok: false;
  error: { code: HandlerErrorCode; message: string; stack?: string };
  logs: string[];
}

export interface HandlerReply {
  status: number;
  /** Una coppia per valore: `set-cookie` può ripetersi. Nomi minuscoli. */
  headers: [name: string, value: string][];
  body: string | undefined;
  delay: number;
}

export type HandlerResult =
  { ok: true; reply: HandlerReply; state: string; logs: string[] } | HandlerFailure;

export type StateResult = { ok: true; state: string; logs: string[] } | HandlerFailure;

export function failure(
  code: HandlerErrorCode,
  message: string,
  extra: { stack?: string | undefined; logs?: string[] } = {},
): HandlerFailure {
  const error: HandlerFailure["error"] = { code, message };
  if (extra.stack !== undefined) error.stack = extra.stack;
  return { ok: false, error, logs: extra.logs ?? [] };
}

export function readHandlerResult(result: RunnerResult): HandlerResult {
  const output = readOutput(result);
  if (!output.ok) return output;
  const { value, state, logs } = output;
  try {
    return { ok: true, reply: readReply(value.reply), state, logs };
  } catch (error) {
    return failure("INVALID_REPLY", (error as Error).message, { logs });
  }
}

export function readStateResult(result: RunnerResult): StateResult {
  const output = readOutput(result);
  return output.ok ? { ok: true, state: output.state, logs: output.logs } : output;
}

type Fields = Record<string, unknown>;
type Output = { ok: true; value: Fields; state: string; logs: string[] } | HandlerFailure;

function readOutput(result: RunnerResult): Output {
  switch (result?.type) {
    case "timeout":
      return failure("HANDLER_TIMEOUT", "The handler took too long");
    case "memory":
      return outOfMemory([]);
    case "error":
      return failure("HANDLER_ERROR", String(result.message), { stack: asString(result.stack) });
    case "output":
      break;
    default:
      return invalidOutput();
  }

  let value: unknown;
  try {
    value = JSON.parse(result.output);
  } catch {
    return invalidOutput();
  }
  if (!isObject(value)) return invalidOutput();
  const logs = readLogs(value.logs);

  if (value.ok !== true) {
    const message = asString(value.message) ?? "Unknown error";
    // I buffer stanno fuori dall'heap di V8: superare il limite lì è un errore
    // che l'handler può vedere, non la chiusura dell'isolate.
    if (message === "RangeError: Array buffer allocation failed") return outOfMemory(logs);
    const code = value.code === "INVALID_REPLY" ? "INVALID_REPLY" : "HANDLER_ERROR";
    return failure(code, message, { stack: asString(value.stack), logs });
  }

  const state = value.state;
  if (typeof state !== "string") return invalidOutput();
  if (Buffer.byteLength(state) > MAX_STATE_BYTES) {
    return failure("STATE_TOO_LARGE", `The state is larger than ${MAX_STATE_BYTES} bytes`, {
      logs,
    });
  }
  try {
    if (!isObject(JSON.parse(state))) {
      return failure("HANDLER_ERROR", "The state must be an object", { logs });
    }
  } catch {
    return invalidOutput();
  }
  return { ok: true, value, state, logs };
}

function readReply(value: unknown): HandlerReply {
  if (!isObject(value) || !isObject(value.body)) throw new TypeError("Invalid reply");
  const { status, delay } = value;
  if (!Number.isInteger(status) || (status as number) < 200 || (status as number) > 599) {
    throw new TypeError("The reply status must be an integer between 200 and 599");
  }
  if (typeof delay !== "number" || !(delay >= 0 && delay <= MAX_DELAY_MS)) {
    throw new TypeError(`The reply delay must be between 0 and ${MAX_DELAY_MS} ms`);
  }

  const headers = readHeaders(value.headers);
  const hasType = headers.some(([name]) => name === "content-type");
  let body: string | undefined;
  if (value.body.type !== "none") {
    if (typeof value.body.value !== "string") throw new TypeError("Invalid reply");
    // Una stringa senza content-type è un valore JSON come gli altri.
    const asText = value.body.type === "json" || hasType;
    body = asText ? value.body.value : JSON.stringify(value.body.value);
    if (!hasType) headers.push(["content-type", "application/json"]);
    if (Buffer.byteLength(body) > MAX_REPLY_BYTES) {
      throw new TypeError(`The reply body is larger than ${MAX_REPLY_BYTES} bytes`);
    }
    if (status === 204 || status === 205 || status === 304) {
      throw new TypeError(`A ${status} reply cannot have a body`);
    }
  }
  return { status: status as number, headers, body, delay };
}

const HEADER_NAME = /^[!#$%&'*+\-.^_`|~0-9a-z]+$/;
const HEADER_VALUE = /^[\t\x20-\x7e\x80-\xff]*$/;
/**
 * Li scrive solo il server: decidono dove finisce la risposta, oppure dicono che
 * un errore viene da MockMe e non dal mock.
 */
const RESERVED_HEADERS = new Set([
  "connection",
  "content-length",
  "keep-alive",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "x-mockme-error",
]);

function readHeaders(value: unknown): [string, string][] {
  if (!isObject(value)) throw new TypeError("The reply headers must be an object");
  const headers = Object.entries(value).flatMap(([rawName, rawValue]) => {
    const name = rawName.toLowerCase();
    if (!HEADER_NAME.test(name)) throw new TypeError(`Invalid header name: ${rawName}`);
    if (RESERVED_HEADERS.has(name)) throw new TypeError(`The ${name} header cannot be set`);
    const values: unknown[] = Array.isArray(rawValue) ? rawValue : [rawValue];
    return values.map((item): [string, string] => {
      if (typeof item !== "string" || !HEADER_VALUE.test(item)) {
        throw new TypeError(`Invalid value for the ${name} header`);
      }
      return [name, item];
    });
  });
  const size = headers.reduce((total, [name, item]) => total + name.length + item.length, 0);
  if (size > MAX_HEADER_BYTES) {
    throw new TypeError(`The reply headers are larger than ${MAX_HEADER_BYTES} bytes`);
  }
  return headers;
}

function readLogs(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .slice(0, MAX_LOGS)
    .filter((line) => typeof line === "string")
    .map((line) => line.slice(0, MAX_LOG_LENGTH));
}

const outOfMemory = (logs: string[]) =>
  failure("HANDLER_MEMORY", "The handler used too much memory", { logs });
const invalidOutput = () => failure("HANDLER_ERROR", "The runner returned an invalid result");
const asString = (value: unknown) => (typeof value === "string" ? value : undefined);
const isObject = (value: unknown): value is Fields =>
  typeof value === "object" && value !== null && !Array.isArray(value);
