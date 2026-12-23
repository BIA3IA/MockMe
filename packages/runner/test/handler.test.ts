import { RunnerPool } from "@mockme/runner";
import { afterAll, describe, expect, it } from "vitest";
import { relaxed, request, run } from "./helpers.ts";

const pool = new RunnerPool(relaxed);
afterAll(() => pool.close());

const fails = async (body: string, state = "{}") => {
  const result = await pool.runHandler(`export default (ctx) => {${body}}`, request, state);
  if (result.ok) throw new Error("expected a failure");
  return result;
};

describe("risposta", () => {
  it("AC-04: lo stesso handler risponde 200 o 401 in base al body", async () => {
    const code = `export default ({ body, reply }) =>
      body.password === "secret" ? reply(200, { token: "t" }) : reply(401, { error: "no" })`;
    const login = (password: string) =>
      pool.runHandler(code, { ...request, body: { password } }, "{}");

    expect(await login("secret")).toMatchObject({
      ok: true,
      reply: { status: 200, body: '{"token":"t"}' },
    });
    expect(await login("wrong")).toMatchObject({
      ok: true,
      reply: { status: 401, body: '{"error":"no"}' },
    });
  });

  it("passa all'handler tutti i dati della richiesta", async () => {
    const full = {
      method: "GET",
      path: "/users/7",
      params: { id: "7" },
      query: { tag: ["a", "b"] },
      headers: { "x-test": "1" },
      cookies: { theme: "dark" },
      body: { a: [1, null] },
      session: "bianca",
    };
    const code = "export default ({ state, reply, ...rest }) => reply(200, rest)";
    const result = await pool.runHandler(code, full, "{}");
    expect(result.ok && JSON.parse(result.reply.body ?? "")).toEqual(full);
  });

  it("un valore JSON, stringhe comprese, diventa application/json", async () => {
    for (const value of [{ a: 1 }, [1], "text", 0, null, false]) {
      const { reply } = await run(pool, `return ctx.reply(200, ${JSON.stringify(value)})`);
      expect(reply.headers).toEqual([["content-type", "application/json"]]);
      expect(JSON.parse(reply.body ?? "")).toEqual(value);
    }
  });

  it("una stringa con content-type esplicito resta testo", async () => {
    const { reply } = await run(
      pool,
      `return ctx.reply(200, "<p>ciao</p>", { headers: { "Content-Type": "text/html" } })`,
    );
    expect(reply).toMatchObject({ body: "<p>ciao</p>", headers: [["content-type", "text/html"]] });
  });

  it("senza body non aggiunge content-type", async () => {
    const { reply } = await run(pool, "return ctx.reply(204)");
    expect(reply).toEqual({ status: 204, headers: [], body: undefined, delay: 0 });
  });

  it("conserva header ripetuti e ritardo", async () => {
    const { reply } = await run(
      pool,
      `return ctx.reply(200, undefined, { headers: { "set-cookie": ["a=1", "b=2"] }, delay: 50 })`,
    );
    expect(reply.delay).toBe(50);
    expect(reply.headers).toEqual([
      ["set-cookie", "a=1"],
      ["set-cookie", "b=2"],
    ]);
  });

  it.each([
    ["niente", "return undefined", /must return reply/],
    ["un oggetto qualsiasi", "return { status: 200 }", /must return reply/],
    ["status fuori limite", "return ctx.reply(99)", /status/],
    ["status non numerico", "return ctx.reply('200')", /status/],
    ["ritardo eccessivo", "return ctx.reply(200, 1, { delay: 30001 })", /delay/],
    ["ritardo negativo", "return ctx.reply(200, 1, { delay: -1 })", /delay/],
    ["body con 204", "return ctx.reply(204, {})", /cannot have a body/],
    [
      "a capo in un header",
      "return ctx.reply(200, 1, { headers: { a: 'x\\r\\nb: y' } })",
      /Invalid value/,
    ],
    [
      "nome di header non valido",
      "return ctx.reply(200, 1, { headers: { 'a b': 'x' } })",
      /header name/,
    ],
    [
      "content-length",
      "return ctx.reply(200, 1, { headers: { 'Content-Length': '1' } })",
      /cannot be set/,
    ],
    [
      "header riservato a MockMe",
      "return ctx.reply(200, 1, { headers: { 'X-MockMe-Error': 'BUSY' } })",
      /header/,
    ],
    [
      "header troppo grandi",
      "return ctx.reply(200, 1, { headers: { a: 'x'.repeat(9000), b: 'x'.repeat(9000) } })",
      /larger than 16384 bytes/,
    ],
    ["body troppo grande", "return ctx.reply(200, 'x'.repeat(5 * 1024 * 1024))", /larger than/],
  ])("rifiuta con INVALID_REPLY: %s", async (_name, body, message) => {
    const { error } = await fails(body);
    expect(error.code).toBe("INVALID_REPLY");
    expect(error.message).toMatch(message);
  });

  it.each([
    ["{ a: [() => 1] }", "body.a[0] is a function"],
    ["{ a: new Map() }", "body.a is a Map"],
    ["{ a: NaN }", "body.a is NaN"],
    ["{ a: 1n }", "body.a is a bigint"],
    ["(() => { const a = {}; a.self = a; return a })()", "body.self is a circular reference"],
  ])("un body non serializzabile dice dove: %s", async (body, message) => {
    const { error } = await fails(`return ctx.reply(200, ${body})`);
    expect(error.code).toBe("HANDLER_ERROR");
    expect(error.message).toContain(message);
  });

  it("una data nel body diventa testo ISO", async () => {
    const { reply } = await run(pool, "return ctx.reply(200, { at: new Date(0) })");
    expect(reply.body).toBe('{"at":"1970-01-01T00:00:00.000Z"}');
  });
});

describe("stato", () => {
  it("restituisce le modifiche, anche dopo un await", async () => {
    const { state } = await run(
      pool,
      "ctx.state.count++; await null; ctx.state.users.push('b'); return ctx.reply(200)",
      '{"count":1,"users":["a"]}',
    );
    expect(JSON.parse(state)).toEqual({ count: 2, users: ["a", "b"] });
  });

  it("rifiuta uno stato non serializzabile, date comprese", async () => {
    const { error } = await fails("ctx.state.at = new Date(0); return ctx.reply(200)");
    expect(error).toMatchObject({ code: "HANDLER_ERROR" });
    expect(error.message).toContain("state.at is a Date");
  });

  it("rifiuta uno stato oltre 1 MB", async () => {
    const { error } = await fails("ctx.state.a = 'x'.repeat(1024 * 1024); return ctx.reply(200)");
    expect(error.code).toBe("STATE_TOO_LARGE");
  });

  it("calcola lo stato iniziale dal bundle di state.ts", async () => {
    const result = await pool.evaluateState("export default { users: [{ id: 1 }] }");
    expect(result).toMatchObject({ ok: true, state: '{"users":[{"id":1}]}' });
    expect(await pool.evaluateState("export default 3")).toMatchObject({ ok: false });
  });

  it.each(["null", "[]", "[1]"])("rifiuta %s come stato iniziale", async (state) => {
    expect(await pool.evaluateState(`export default ${state}`)).toMatchObject({ ok: false });
  });
});

describe("errori e log", () => {
  it.each([
    ["prima di export", "throw new Error('boom'); export default VALUE"],
    ["dopo export", "export default VALUE; throw new Error('boom')"],
    ["dopo un await", "export default VALUE; await null; throw new Error('boom')"],
  ])("riporta un errore al livello del modulo: %s", async (_name, code) => {
    const expected = {
      ok: false,
      error: { code: "HANDLER_ERROR", message: expect.stringContaining("boom") },
    };
    const state = await pool.evaluateState(code.replace("VALUE", "{}"));
    expect(state).toMatchObject(expected);
    const module = code.replace("VALUE", "(ctx) => ctx.reply(200)");
    expect(await pool.runHandler(module, request, "{}")).toMatchObject(expected);
  });

  it("riporta messaggio e posizione nel bundle", async () => {
    const code = "export default () => {\n  throw new Error('boom');\n}";
    const result = await pool.runHandler(code, request, "{}");
    expect(result).toMatchObject({
      ok: false,
      error: { code: "HANDLER_ERROR", message: "Error: boom" },
    });
    expect(!result.ok && result.error.stack).toContain("handler.js:2:9");
  });

  it("riporta la posizione di un errore di sintassi", async () => {
    const result = await pool.runHandler("export default (", request, "{}");
    expect(!result.ok && result.error.message).toMatch(/SyntaxError|Unexpected/);
  });

  it("raccoglie console.log, anche quando l'handler fallisce", async () => {
    const { logs } = await run(pool, "console.log('a', { b: 1 }); return ctx.reply(200)");
    expect(logs).toEqual(['a {"b":1}']);
    expect((await fails("console.error('prima'); throw 1")).logs).toEqual(["prima"]);
  });

  it("limita numero e lunghezza dei log", async () => {
    const { logs } = await run(
      pool,
      "for (let i = 0; i < 500; i++) console.log('x'.repeat(5000)); return ctx.reply(200)",
    );
    expect(logs).toHaveLength(100);
    expect(logs[0]).toHaveLength(2000);
  });
});
