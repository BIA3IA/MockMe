import { type ChildProcess, fork, spawn } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { describe, expect, it } from "vitest";
import { forkRunner } from "../dist/process.js";
import { createPool, expectHealthy, request } from "./helpers.ts";

const OK = "export default ({ reply }) => reply(200)";
const NEVER = "export default () => new Promise(() => {})";

/** Un pool che lascia ai test i processi avviati. */
function observedPool(options = {}) {
  const children: ChildProcess[] = [];
  const pool = createPool({
    ...options,
    fork: () => {
      const child = forkRunner();
      children.push(child);
      return child;
    },
  });
  return { pool, children };
}

describe("RunnerPool", () => {
  it("uccide e sostituisce un processo che non risponde", async () => {
    const { pool, children } = observedPool({ watchdogMs: 300 });
    // Finché il primo processo si avvia la richiesta aspetta in coda.
    await expect
      .poll(() => pool.runHandler(OK, request, "{}"), { timeout: 20_000 })
      .toMatchObject({
        ok: true,
      });
    const frozen = children.at(-1);
    frozen?.kill("SIGSTOP");
    expect(await pool.runHandler(OK, request, "{}")).toMatchObject({
      ok: false,
      error: { code: "HANDLER_TIMEOUT" },
    });
    await expect.poll(() => frozen?.signalCode, { timeout: 5_000 }).toBe("SIGKILL");
    await expect
      .poll(() => pool.runHandler(OK, request, "{}"), { timeout: 20_000 })
      .toMatchObject({
        ok: true,
      });
    expect(children.length).toBeGreaterThan(1);
  });

  it("se il processo muore fallisce solo la richiesta in corso, senza ripeterla", async () => {
    const { pool, children } = observedPool();
    await expectHealthy(pool);
    const running = pool.runHandler(NEVER, request, "{}");
    const waiting = pool.runHandler(OK, request, "{}");
    children[0]?.kill("SIGKILL");
    expect(await running).toMatchObject({ ok: false, error: { code: "HANDLER_ERROR" } });
    expect(await waiting).toMatchObject({ ok: true });
    expect(children).toHaveLength(2);
  });

  it("riprova quando l'avvio fallisce", async () => {
    let starts = 0;
    const pool = createPool({
      fork: () => (++starts <= 2 ? fork("/missing.js", [], { stdio: "ignore" }) : forkRunner()),
    });
    await expectHealthy(pool);
    expect(starts).toBe(3);
  });

  it("non riavvia a raffica un processo che muore appena pronto", async () => {
    let starts = 0;
    const script = `process.send({ v: 1, type: "ready" }); process.exit()`;
    createPool({
      fork: () => {
        starts++;
        return spawn(process.execPath, ["-e", script], {
          stdio: ["ignore", "ignore", "ignore", "ipc"],
        });
      },
    });
    await expect.poll(() => starts, { timeout: 20_000 }).toBeGreaterThanOrEqual(3);
    // Con le attese che raddoppiano, in 1 s non può arrivare neppure a 8.
    await sleep(1000);
    expect(starts).toBeLessThan(8);
  });

  it("sostituisce un processo che non finisce di avviarsi", async () => {
    let starts = 0;
    const pool = createPool({
      startMs: 3000,
      fork: () =>
        ++starts === 1
          ? spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
              stdio: ["ignore", "ignore", "ignore", "ipc"],
            })
          : forkRunner(),
    });
    await expectHealthy(pool);
    expect(starts).toBe(2);
  });

  it("risponde BUSY quando la coda è piena o l'attesa è troppo lunga", async () => {
    const pool = createPool({ maxQueue: 1, queueMs: 500 });
    // Il processo che si avvia svuota la coda da solo: serve che sia già pronto.
    await expect
      .poll(() => pool.runHandler(OK, request, "{}"), { timeout: 20_000 })
      .toMatchObject({
        ok: true,
      });
    void pool.runHandler(NEVER, request, "{}");
    const [late, refused] = await Promise.all([
      pool.runHandler(OK, request, "{}"),
      pool.runHandler(OK, request, "{}"),
    ]);
    expect(late).toMatchObject({ error: { code: "BUSY", message: "All runners are busy" } });
    expect(refused).toMatchObject({ error: { code: "BUSY", message: "Too many requests" } });
  });

  it("dopo close rifiuta il lavoro e non lascia processi", async () => {
    const { pool, children } = observedPool({ size: 2 });
    await expectHealthy(pool);
    await pool.close();
    expect(children.every((child) => child.signalCode === "SIGKILL")).toBe(true);
    expect(children).toHaveLength(2);
    expect(await pool.runHandler(OK, request, "{}")).toMatchObject({
      ok: false,
      error: { code: "BUSY" },
    });
  });
});
