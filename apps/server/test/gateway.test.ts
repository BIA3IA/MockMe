import { fileURLToPath } from "node:url";
import { type HandlerRuntime, RunnerPool } from "@mockme/runner";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Compiler } from "../dist/compiler/index.js";
import { createGateway, type GatewayRoute, MAX_BODY_BYTES } from "../dist/gateway/gateway.js";
import { loadProject } from "../dist/gateway/load-project.js";
import { MAX_SESSIONS, MAX_WAITING } from "../dist/gateway/sessions.js";

const compiler = new Compiler();
const pool = new RunnerPool({ size: 2, queueMs: 30_000 });
afterAll(() => Promise.all([compiler.close(), pool.close()]));

type Gateway = ReturnType<typeof createGateway>;

const evaluate = async (code: string) => {
  const result = await pool.evaluateState(code);
  if (!result.ok) throw new Error(result.error.message);
  return result.state;
};

const post = (body: unknown, headers: Record<string, string> = {}) => ({
  method: "POST",
  headers: { "content-type": "application/json", ...headers },
  body: typeof body === "string" ? body : JSON.stringify(body),
});

const errorOf = async (response: Response) => {
  const { error } = (await response.json()) as { error: { code: string; details?: unknown } };
  expect(response.headers.get("x-mockme-error")).toBe(error.code);
  return { status: response.status, ...error };
};

describe("esempio di login", () => {
  let gateway: Gateway;
  beforeAll(async () => {
    const folder = fileURLToPath(new URL("../examples/login", import.meta.url));
    gateway = createGateway([await loadProject(folder, compiler, evaluate)], pool);
  });

  it("AC-04: lo stesso handler risponde 200 o 401 in base al body", async () => {
    const login = (password: string) =>
      gateway.request("/example/login", post({ email: "ada@example.com", password }));

    const right = await login("secret");
    expect(right.status).toBe(200);
    expect(await right.json()).toMatchObject({ user: { id: "1", name: "Ada" } });

    const wrong = await login("sbagliata");
    expect(wrong.status).toBe(401);
    expect(await wrong.json()).toEqual({ error: "Wrong email or password" });
    expect(wrong.headers.has("x-mockme-error")).toBe(false);
  });
});

/** Bundle già pronti: qui si prova il Gateway, non il compilatore. */
const route = (method: string, path: string, body: string): GatewayRoute => ({
  method,
  path,
  handler: { code: `export default async (ctx) => { ${body} }`, map: "" },
});
const gatewayWith = (routes: GatewayRoute[], runtime: HandlerRuntime = pool) =>
  createGateway([{ slug: "demo", initialState: '{"n":0}', routes }], runtime);

const ECHO = "const { reply, state, ...data } = ctx; return reply(200, data);";

describe("richiesta", () => {
  const gateway = gatewayWith([
    route("GET", "/users/:id/posts/:post", ECHO),
    route("GET", "/caffè", "return ctx.reply(204);"),
    route("POST", "/echo", ECHO),
    route("GET", "/", "return ctx.reply(200, 'radice');"),
  ]);
  const echo = async (init: RequestInit) => {
    const response = await gateway.request("/demo/echo", { method: "POST", ...init });
    return ((await response.json()) as { body?: unknown }).body;
  };

  it("passa all'handler parametri, query, header, cookie e sessione", async () => {
    const response = await gateway.request("/demo~bianca/users/a%20b/posts/7?tag=x&tag=y&q=1", {
      headers: { "X-Test": "s", cookie: "theme=dark" },
    });
    expect(await response.json()).toMatchObject({
      method: "GET",
      path: "/users/a%20b/posts/7",
      params: { id: "a b", post: "7" },
      query: { tag: ["x", "y"], q: "1" },
      headers: { "x-test": "s" },
      cookies: { theme: "dark" },
      session: "bianca",
    });
  });

  it("legge JSON, form URL-encoded e testo", async () => {
    const form = new URLSearchParams("a=1&a=2&b=3");
    expect(await echo(post({ a: [1, null] }))).toEqual({ a: [1, null] });
    expect(await echo(post({ a: 1 }, { "content-type": "application/ld+json" }))).toEqual({ a: 1 });
    expect(await echo({ body: form })).toEqual({ a: ["1", "2"], b: "3" });
    expect(await echo({ body: "ciao" })).toBe("ciao");
    expect(await echo({})).toBeUndefined();
  });

  it("trova le route con caratteri codificati e la radice del progetto", async () => {
    expect((await gateway.request("/demo/caff%C3%A8")).status).toBe(204);
    expect((await gateway.request("/demo")).status).toBe(200);
    expect((await gateway.request("/demo/")).status).toBe(200);
  });

  it("dice se manca il progetto o la route", async () => {
    const code = async (path: string, init?: RequestInit) =>
      errorOf(await gateway.request(path, init));
    const noProject = { status: 404, code: "PROJECT_NOT_FOUND" };
    const noRoute = { status: 404, code: "ROUTE_NOT_FOUND" };
    expect(await code("/")).toMatchObject(noProject);
    expect(await code("/altro/echo")).toMatchObject(noProject);
    expect(await code("/demo/echo")).toMatchObject(noRoute);
    expect(await code("/demo/users//posts/1")).toMatchObject(noRoute);
    expect(await code("/demo/users/1")).toMatchObject(noRoute);
  });

  it("rifiuta un nome di sessione non valido e lo dice", async () => {
    for (const name of ["", "a.b", "a%20b", "a~b", "x".repeat(65)]) {
      const response = await gateway.request(`/demo~${name}/echo`, { method: "POST" });
      expect(await errorOf(response)).toMatchObject({ status: 400, code: "INVALID_SESSION" });
    }
  });

  it("registra gli errori imprevisti, ma non un client che se ne va", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const send = (signal: AbortSignal) => {
        const body = new ReadableStream({ pull: (stream) => stream.error(new Error("aborted")) });
        return gateway.request("/demo/echo", {
          method: "POST",
          body,
          duplex: "half",
          signal,
        } as RequestInit);
      };
      await send(AbortSignal.abort());
      expect(log).not.toHaveBeenCalled();
      await send(new AbortController().signal);
      expect(log).toHaveBeenCalledOnce();
    } finally {
      log.mockRestore();
    }
  });

  it("rifiuta JSON non valido e body oltre 1 MB", async () => {
    const send = async (init: RequestInit) => errorOf(await gateway.request("/demo/echo", init));
    expect(await send(post("{"))).toMatchObject({ status: 400, code: "INVALID_BODY" });

    const big = "x".repeat(MAX_BODY_BYTES + 1);
    const tooLarge = { status: 413, code: "BODY_TOO_LARGE" };
    expect(await send({ method: "POST", body: big })).toMatchObject(tooLarge);
    // Senza content-length la dimensione si scopre solo leggendo.
    const stream = new Blob([big]).stream();
    const chunked = { method: "POST", body: stream, duplex: "half" } as RequestInit;
    expect(await send(chunked)).toMatchObject(tooLarge);
  });
});

describe("handler", () => {
  it("restituisce status, header ripetuti e body", async () => {
    const gateway = gatewayWith([
      route(
        "GET",
        "/",
        "return ctx.reply(201, { ok: true }, { headers: { 'set-cookie': ['a=1', 'b=2'] } });",
      ),
    ]);
    const response = await gateway.request("/demo");
    expect(response.status).toBe(201);
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(response.headers.getSetCookie()).toEqual(["a=1", "b=2"]);
    expect(await response.json()).toEqual({ ok: true });
  });

  it("AC-07: dopo ciclo infinito e memoria esaurita la richiesta successiva funziona", async () => {
    const gateway = gatewayWith([
      route("GET", "/loop", "for (;;);"),
      route("GET", "/memory", "const all = []; for (;;) all.push(new Array(1e5).fill(1.5));"),
      route("GET", "/ok", "return ctx.reply(200, 'ok');"),
    ]);
    const get = (path: string) => gateway.request(`/demo${path}`);
    expect(await errorOf(await get("/loop"))).toMatchObject({
      status: 500,
      code: "HANDLER_TIMEOUT",
    });
    expect((await get("/ok")).status).toBe(200);
    expect(await errorOf(await get("/memory"))).toMatchObject({
      status: 500,
      code: "HANDLER_MEMORY",
    });
    expect((await get("/ok")).status).toBe(200);
  });

  it("indica file e riga originali di un errore", async () => {
    const files = {
      "state.ts": 'import { defineState } from "mockme";\nexport default defineState({});',
      "routes/r/default.ts":
        'import { mock } from "./$types";\n\nexport default mock(() => {\n  throw new Error("rotto");\n});',
    };
    const result = await compiler.compile({ files, routes: [{ folder: "r", path: "/" }] }, [
      "routes/r/default.ts",
    ]);
    const handler = result.ok && result.bundles.get("routes/r/default.ts");
    if (!handler) throw new Error("expected a bundle");
    const response = await gatewayWith([{ method: "GET", path: "/", handler }]).request("/demo");
    expect(await errorOf(response)).toMatchObject({
      status: 500,
      code: "HANDLER_ERROR",
      details: { file: "routes/r/default.ts", line: 4 },
    });
  });
});

describe("sessioni", () => {
  const count = route("POST", "/count", "ctx.state.n++; return ctx.reply(200, ctx.state.n);");
  const countIn = async (gateway: Gateway, base: string) =>
    (await gateway.request(`${base}/count`, { method: "POST" })).json();

  it("AC-08: 50 incrementi contemporanei portano il contatore a 50", async () => {
    const gateway = gatewayWith([count]);
    const results = await Promise.all(
      Array.from({ length: 50 }, () => countIn(gateway, "/demo~molti")),
    );
    expect(results).toEqual(Array.from({ length: 50 }, (_, i) => i + 1));
  });

  it("ogni sessione ha il proprio stato", async () => {
    const gateway = gatewayWith([count]);
    await countIn(gateway, "/demo~a");
    expect(await countIn(gateway, "/demo~a")).toBe(2);
    expect(await countIn(gateway, "/demo~b")).toBe(1);
    expect(await countIn(gateway, "/demo")).toBe(1);
  });

  it("~default è la sessione comune", async () => {
    const gateway = gatewayWith([count]);
    await countIn(gateway, "/demo");
    expect(await countIn(gateway, "/demo~default")).toBe(2);
  });

  it("un handler fallito non salva lo stato e non blocca la sessione", async () => {
    const broken = route("POST", "/broken", "ctx.state.n = 99; throw new Error('no');");
    const gateway = gatewayWith([count, broken]);
    expect((await gateway.request("/demo/broken", { method: "POST" })).status).toBe(500);
    expect(await countIn(gateway, "/demo")).toBe(1);
  });

  it("il ritardo di una risposta non blocca la sessione", async () => {
    const gateway = gatewayWith([
      count,
      route("GET", "/slow", "return ctx.reply(200, 'lenta', { delay: 20000 });"),
    ]);
    const aborter = new AbortController();
    const slow = gateway.request("/demo/slow", { signal: aborter.signal });
    expect(await countIn(gateway, "/demo")).toBe(1);
    // Il client se ne va: il ritardo finisce subito invece che dopo 20 s.
    aborter.abort();
    await slow;
  });

  it("rifiuta la richiesta oltre la coda e la sessione oltre il limite", async () => {
    let release = () => {};
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    const reply = { status: 200, headers: [], body: undefined, delay: 0 };
    const runtime: HandlerRuntime = {
      runHandler: async (_code, _request, state) => {
        await blocked;
        return { ok: true, reply, state, logs: [] };
      },
      evaluateState: () => Promise.reject(new Error("unused")),
      close: async () => {},
    };
    const gateway = gatewayWith([count], runtime);
    const send = (session: string) => gateway.request(`/demo${session}/count`, { method: "POST" });

    const waiting = Array.from({ length: MAX_WAITING }, () => send("~s0"));
    expect(await errorOf(await send("~s0"))).toMatchObject({ status: 503, code: "BUSY" });
    const others = Array.from({ length: MAX_SESSIONS - 1 }, (_, i) => send(`~s${i + 1}`));
    expect(await errorOf(await send("~extra"))).toMatchObject({
      status: 429,
      code: "SESSION_LIMIT",
    });
    const common = send("");
    release();
    const responses = await Promise.all([...waiting, ...others, common]);
    expect(responses.every(({ status }) => status === 200)).toBe(true);
  });
});
