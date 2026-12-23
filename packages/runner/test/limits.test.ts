import { readFileSync } from "node:fs";
import { RunnerPool } from "@mockme/runner";
import { afterAll, describe, expect, it } from "vitest";
import { forkRunner } from "../dist/process.js";
import { expectHealthy, relaxed, request } from "./helpers.ts";

// Gli stessi limiti della produzione per la CPU e la memoria. Il tempo totale è
// largo, così chi deve essere fermato dalla CPU non viene fermato dall'attesa.
const pool = new RunnerPool({ ...relaxed, limits: { cpuMs: 200, totalMs: 10_000 } });
const impatient = new RunnerPool({ ...relaxed, limits: { cpuMs: 5_000, totalMs: 500 } });
afterAll(() => Promise.all([pool.close(), impatient.close()]));

const handler = (body: string) => `export default async (ctx) => {${body}; return ctx.reply(200)}`;

describe("AC-07: un handler fuori limite fallisce e la richiesta successiva funziona", () => {
  it.each([
    ["ciclo infinito", handler("while (true) {}")],
    ["ciclo infinito nel modulo", "while (true) {}; export default 1"],
    ["microtask infiniti", handler("while (true) await null")],
    ["espressione regolare esplosiva", handler("/(a+)+$/.test('a'.repeat(50) + 'b')")],
    ["generatore infinito", handler("for (const _ of (function* () { while (true) yield 1 })());")],
  ])("tempo di CPU: %s", async (_name, code) => {
    const result = await pool.runHandler(code, request, "{}");
    expect(result).toMatchObject({ ok: false, error: { code: "HANDLER_TIMEOUT" } });
    await expectHealthy(pool);
  });

  it.each([
    ["promise mai risolta", handler("await new Promise(() => {})")],
    ["Atomics.wait", handler("Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0)")],
  ])("tempo totale: %s", async (_name, code) => {
    const result = await impatient.runHandler(code, request, "{}");
    expect(result).toMatchObject({ ok: false, error: { code: "HANDLER_TIMEOUT" } });
    // `pool` non serve: è lo stesso processo a dover rispondere ancora.
    const next = await impatient.runHandler(handler(""), request, "{}");
    expect(next).toMatchObject({ ok: true });
  });

  it.each([
    ["array", "const a = []; while (true) a.push(new Array(10_000).fill(a.length))"],
    ["stringhe", "const a = []; while (true) a.push(('x' + a.length).repeat(100_000).split(''))"],
    ["buffer", "const a = []; while (true) a.push(new Uint8Array(1_000_000).fill(1))"],
  ])("memoria: %s", async (_name, body) => {
    const roomy = new RunnerPool(relaxed);
    try {
      const result = await roomy.runHandler(handler(body), request, "{}");
      expect(result).toMatchObject({ ok: false, error: { code: "HANDLER_MEMORY" } });
      await expectHealthy(roomy);
    } finally {
      await roomy.close();
    }
  });

  // V8 da solo si accorge tardi di allocazioni così grandi: arrivava a 786 MB.
  it.runIf(process.platform === "linux")("memoria: il processo intero resta limitato", async () => {
    const pids: number[] = [];
    const roomy = new RunnerPool({
      ...relaxed,
      size: 1,
      fork: () => {
        const child = forkRunner();
        if (child.pid !== undefined) pids.push(child.pid);
        return child;
      },
    });
    let peakMb = 0;
    const timer = setInterval(() => {
      try {
        const status = readFileSync(`/proc/${pids[0]}/status`, "utf8");
        peakMb = Math.max(peakMb, Number(/VmHWM:\s+(\d+)/.exec(status)?.[1] ?? 0) / 1024);
      } catch {
        // Il processo è già finito.
      }
    }, 5);
    try {
      const body = "const a = []; while (true) a.push(new Array(3e7).fill(1.1))";
      const result = await roomy.runHandler(handler(body), request, "{}");
      expect(result).toMatchObject({ ok: false, error: { code: "HANDLER_MEMORY" } });
      expect(peakMb).toBeGreaterThan(0);
      expect(peakMb).toBeLessThan(500);
      await expectHealthy(roomy);
    } finally {
      clearInterval(timer);
      await roomy.close();
    }
  });
});
