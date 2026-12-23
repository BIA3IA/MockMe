import { type HandlerRequest, RunnerPool, type RunnerPoolOptions } from "@mockme/runner";
import { expect, onTestFinished } from "vitest";

export const request: HandlerRequest = {
  method: "POST",
  path: "/login",
  params: {},
  query: {},
  headers: {},
  cookies: {},
  session: "default",
};

/** Limiti larghi: qui conta il comportamento, non quanto è carica la macchina. */
export const relaxed: RunnerPoolOptions = {
  size: 1,
  queueMs: 30_000,
  watchdogMs: 20_000,
  limits: { cpuMs: 5_000, totalMs: 15_000 },
};

export function createPool(options: RunnerPoolOptions = {}) {
  const pool = new RunnerPool({ ...relaxed, ...options });
  onTestFinished(() => pool.close());
  return pool;
}

/** Esegue il corpo di un handler e pretende che riesca. */
export async function run(pool: RunnerPool, body: string, state = "{}") {
  const result = await pool.runHandler(`export default async (ctx) => {${body}}`, request, state);
  if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
  return result;
}

/** Valuta un'espressione nella sandbox e ne restituisce il valore JSON. */
export async function evaluate(pool: RunnerPool, expression: string) {
  const { reply } = await run(pool, `return ctx.reply(200, { value: ${expression} })`);
  return JSON.parse(reply.body ?? "null").value as unknown;
}

export async function expectHealthy(pool: RunnerPool) {
  expect(await evaluate(pool, "1 + 1")).toBe(2);
}
