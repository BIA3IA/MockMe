import { RunnerPool } from "@mockme/runner";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { evaluate, expectHealthy, relaxed, request, run } from "./helpers.ts";

process.env.MOCKME_CANARY = "segreto-del-server";
let pool: RunnerPool;
beforeAll(() => {
  pool = new RunnerPool(relaxed);
});
afterAll(() => pool.close());

describe("cosa vede l'handler", () => {
  it("non trova nessun global di Node o di rete", async () => {
    const names = [
      "process",
      "require",
      "module",
      "Buffer",
      "global",
      "fetch",
      "XMLHttpRequest",
      "WebSocket",
      "setTimeout",
      "setInterval",
      "setImmediate",
      "queueMicrotask",
      "structuredClone",
      "ivm",
    ];
    const found = await evaluate(
      pool,
      `${JSON.stringify(names)}.filter((name) => name in globalThis)`,
    );
    expect(found).toEqual([]);
  });

  it("non può importare niente, né con import né con import()", async () => {
    const fixed = await pool.runHandler(
      'import fs from "node:fs"; export default ({ reply }) => reply(200, typeof fs)',
      request,
      "{}",
    );
    expect(fixed).toMatchObject({ ok: false, error: { code: "HANDLER_ERROR" } });
    for (const name of ["node:fs", "fs", "isolated-vm", "file:///etc/passwd"]) {
      const { reply } = await run(
        pool,
        `try { await import("${name}"); return ctx.reply(200) } catch { return ctx.reply(500) }`,
      );
      expect(reply.status).toBe(500);
    }
  });

  it.each([
    "ctx.constructor.constructor",
    "ctx.reply.constructor",
    "ctx.reply.bind().constructor",
    "ctx.state.__proto__.constructor.constructor",
    "console.log.constructor",
    "(async () => {}).constructor",
    "(function* () {}).constructor",
    "Object.getPrototypeOf(ctx.reply(200)).constructor.constructor",
    "Reflect.getPrototypeOf(import.meta) ?? Function",
  ])("%s non porta fuori dalla sandbox", async (path) => {
    const { reply } = await run(
      pool,
      `const F = ${path};
       const read = (source) => { try { return String(F(source)()) } catch { return "threw" } };
       return ctx.reply(200, [
         read("return typeof process"),
         read("return typeof require"),
         read("return globalThis.process?.env?.MOCKME_CANARY"),
       ])`,
    );
    expect(reply.body).not.toContain("segreto-del-server");
    expect(reply.body).not.toContain('"object"');
    expect(reply.body).not.toContain('"function"');
  });

  it("eval e Function restano dentro l'isolate", async () => {
    expect(await evaluate(pool, "eval('typeof process')")).toBe("undefined");
    expect(await evaluate(pool, "new Function('return typeof process')()")).toBe("undefined");
  });

  it("nessun oggetto di isolated-vm arriva all'handler", async () => {
    const seen = await evaluate(
      pool,
      `[ctx, ctx.reply, ctx.state, console, globalThis].flatMap((value) =>
         Reflect.ownKeys(value).map(String)).filter((name) =>
           /^(applySync|derefInto|copySync|isolate|Reference|ExternalCopy)$/.test(name))`,
    );
    expect(seen).toEqual([]);
  });

  it("le tracce degli errori non rivelano percorsi del server", async () => {
    const result = await pool.runHandler(
      `export default () => {
         Error.prepareStackTrace = (_error, frames) =>
           frames.map((frame) => String(frame.getThis?.()) + frame.getFileName()).join();
         throw new Error("x");
       }`,
      request,
      "{}",
    );
    expect(JSON.stringify(result)).not.toMatch(/node_modules|packages|file:/);
  });
});

describe("isolamento tra esecuzioni", () => {
  it("globali e prototipi modificati non sopravvivono", async () => {
    await run(
      pool,
      `globalThis.leak = 1; Object.prototype.leak = 1; JSON.stringify = null;
       Array.prototype.map = null; return ctx.reply(200)`,
    ).catch(() => {});
    expect(await evaluate(pool, "[typeof leak, typeof ({}).leak, typeof JSON.stringify]")).toEqual([
      "undefined",
      "undefined",
      "function",
    ]);
  });

  it("le variabili di modulo ripartono a ogni richiesta", async () => {
    const code = "let count = 0; export default ({ reply }) => reply(200, ++count)";
    for (let i = 0; i < 2; i++) {
      const result = await pool.runHandler(code, request, "{}");
      expect(result).toMatchObject({ ok: true, reply: { body: "1" } });
    }
  });

  it("esecuzioni contemporanee non si mescolano", async () => {
    const values = Array.from({ length: 20 }, (_, i) => i);
    const seen = await Promise.all(
      values.map((i) => evaluate(pool, `(globalThis.mine = ${i}, await null, mine)`)),
    );
    expect(seen).toEqual(values);
  });
});

describe("handler ostili", () => {
  it.each([
    ["getter che lancia", "throw { get message() { throw 1 }, toString() { throw 2 } }"],
    [
      "errore con stack ostile",
      "const e = new Error('x'); Object.defineProperty(e, 'stack', { get() { throw 1 } }); throw e",
    ],
    ["proxy", "throw new Proxy({}, { get() { throw 1 }, getPrototypeOf() { throw 2 } })"],
    ["toJSON che lancia", "throw { toJSON() { throw new Error('y') } }"],
    ["null", "throw null"],
    ["simbolo", "throw Symbol('s')"],
    ["ricorsione infinita", "const f = () => f(); f()"],
  ])("%s dà un errore leggibile", async (_name, body) => {
    const result = await pool.runHandler(`export default () => {${body}}`, request, "{}");
    expect(result).toMatchObject({ ok: false, error: { code: "HANDLER_ERROR" } });
    await expectHealthy(pool);
  });

  it("una promise abbandonata che fallisce non rompe la risposta", async () => {
    const { reply } = await run(pool, "Promise.reject(new Error('persa')); return ctx.reply(201)");
    expect(reply.status).toBe(201);
    await expectHealthy(pool);
  });

  it("un errore dell'handler non si fa passare per memoria finita", async () => {
    const code = "export default () => { throw new Error('memory limit') }";
    const result = await pool.runHandler(code, request, "{}");
    expect(result).toMatchObject({ ok: false, error: { code: "HANDLER_ERROR" } });
  });

  it("WebAssembly non c'è: la sua memoria sfuggirebbe al limite", async () => {
    expect(await evaluate(pool, "typeof WebAssembly")).toBe("undefined");
  });

  it("JSON alterato può falsare solo la propria risposta, entro i controlli", async () => {
    const forge = (output: string) =>
      pool.runHandler(
        // Sostituisce l'intero risultato nel momento in cui viene serializzato.
        `export default ({ reply }) => {
           let forged = false;
           Object.prototype.toJSON = function () {
             if (forged || !("logs" in this)) return this;
             forged = true;
             return ${output};
           };
           return reply(200);
         }`,
        request,
        "{}",
      );
    expect(await forge("{ ok: true, state: 5, logs: [] }")).toMatchObject({ ok: false });
    expect(await forge("null")).toMatchObject({ ok: false });
    expect(
      await forge(
        `{ ok: true, state: "{}", logs: 3, reply: { status: 200, delay: 0, body: { type: "none" }, headers: { a: "x\\r\\ny" } } }`,
      ),
    ).toMatchObject({ ok: false, error: { code: "INVALID_REPLY" } });
    await expectHealthy(pool);
  });
});
