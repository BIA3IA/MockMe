import { readFileSync } from "node:fs";
import { RunnerPool } from "@mockme/runner";
import { afterAll, describe, expect, it } from "vitest";
import {
  CheckTimeoutError,
  Compiler,
  findErrorLocation,
  type ProjectSource,
} from "../dist/compiler/index.js";

const LOGIN = "routes/login/default.ts";
const example = (path: string) =>
  readFileSync(new URL(`../examples/login/${path}`, import.meta.url), "utf8");
const login: ProjectSource = {
  files: Object.fromEntries(
    ["state.ts", "lib/users.ts", LOGIN].map((path) => [path, example(path)]),
  ),
  routes: [{ folder: "login", path: "/login" }],
};
const withFiles = (files: Record<string, string>): ProjectSource => ({
  ...login,
  files: { ...login.files, ...files },
});
const handler = (body: string, imports = "") =>
  withFiles({
    [LOGIN]: `import { mock } from "./$types";\n${imports}\nexport default mock(({ reply }) => {${body}});`,
  });

const compiler = new Compiler();
const pool = new RunnerPool({ size: 1, queueMs: 30_000, limits: { cpuMs: 5000, totalMs: 10_000 } });
afterAll(() => Promise.all([compiler.close(), pool.close()]));

const problems = async (project: ProjectSource, entries = [LOGIN]) => {
  const result = await compiler.compile(project, entries);
  return result.ok ? [] : result.problems;
};

describe("controllo dei tipi", () => {
  it("accetta l'esempio di login", async () => {
    expect(await problems(login)).toEqual([]);
  });

  it("AC-05: body.emial è rifiutato con file e riga", async () => {
    const source = example(LOGIN).replace("body.email", "body.emial");
    const lines = source.split("\n");
    const line = lines.findIndex((text) => text.includes("emial")) + 1;
    expect(await problems(withFiles({ [LOGIN]: source }))).toEqual([
      {
        file: LOGIN,
        line,
        column: (lines[line - 1] ?? "").indexOf("emial") + 1,
        message: expect.stringContaining("'emial' does not exist"),
        code: "TS2551",
      },
    ]);
  });

  it("i parametri vengono dal path e lo stato da state.ts", async () => {
    const route = "routes/user/default.ts";
    const project = (expression: string): ProjectSource => ({
      files: {
        "state.ts": example("state.ts"),
        [route]: `import { mock } from "./$types";
          export default mock(({ params, state, reply }) => reply(200, ${expression}));`,
      },
      routes: [{ folder: "user", path: "/users/:id/posts/:post" }],
    });
    expect(
      await problems(project("[params.id, params.post, state.users[0]?.name]"), [route]),
    ).toEqual([]);
    expect(await problems(project("params.slug"), [route])).toMatchObject([{ file: route }]);
    expect(await problems(project("state.user"), [route])).toMatchObject([{ file: route }]);
  });

  it("una modifica allo stato segnala tutti i file che rompe", async () => {
    const found = await problems(
      withFiles({
        "state.ts": 'import { defineState } from "mockme"; export default defineState({ a: 1 });',
      }),
    );
    expect(found.length).toBeGreaterThan(0);
    expect(found.every(({ file }) => file === LOGIN)).toBe(true);
  });

  it.each([
    ["process", "return reply(200, process.env)"],
    ["fetch", 'fetch("http://x"); return reply(200)'],
    ["document", "return reply(200, document.title)"],
    ["setTimeout", "setTimeout(() => {}, 1); return reply(200)"],
    ["una risposta senza reply", "return { status: 200 }"],
  ])("rifiuta %s", async (_name, body) => {
    expect(await problems(handler(body))).not.toEqual([]);
  });

  it("accetta console", async () => {
    expect(await problems(handler('console.log("a", 1); return reply(200)'))).toEqual([]);
  });
});

describe("il compilatore vede solo il progetto", () => {
  it.each([
    'import fs from "node:fs";',
    'import fs from "fs";',
    'import x from "esbuild";',
    'import x from "/etc/passwd";',
    'import x from "../../../../../../../../etc/passwd";',
    'import x from "../../../package.json";',
    'import x from "https://example.com/x.js";',
    'import x from "file:///etc/passwd";',
    'const x = await import("node:fs");',
    'import x from "../../package.json" with { type: "json" };',
    '/// <reference path="/etc/passwd" />\nimport "/etc/passwd";',
    '/// <reference types="node" />\nprocess.env;',
  ])("rifiuta %s", async (source) => {
    const found = await problems(handler("return reply(200)", source));
    expect(found).not.toEqual([]);
    expect(JSON.stringify(found)).not.toContain("root:");
  });

  it("nemmeno il bundle legge il disco, anche se TypeScript viene zittito", async () => {
    const imports = [
      ["import", 'import x from "/etc/passwd"; console.log(x);'],
      ["import relativo", 'import x from "../../../../../../etc/passwd"; console.log(x);'],
      ["pacchetto", 'import x from "typescript"; console.log(x);'],
      ["export", 'export * from "/etc/passwd";'],
    ] as const;
    for (const [name, source] of imports) {
      const found = await problems(handler("return reply(200)", `// @ts-ignore\n${source}`));
      expect(found, name).toMatchObject([
        { file: LOGIN, line: 3, message: expect.stringContaining("not part of the project") },
      ]);
    }
  });

  // esbuild risolve queste forme da solo, senza chiedere al plugin.
  // biome-ignore lint/suspicious/noTemplateCurlyInString: è codice da compilare
  const path = "`../../../../../../proc/self/${n}`";
  it.each([
    ["import() con template", "import(PATH as string)"],
    ["import() con attributi", 'import(PATH, { with: { type: "text" } })'],
    ["import() con concatenazione", 'import("../../" + n + ".json")'],
    ["import() letterale", 'import("./altro")'],
    ["require", "require(PATH)"],
    ["require con un cast", "(require as any)(PATH)"],
    ["require con !", "require!(PATH)"],
    ["require con escape", "requ\\u0069re(PATH)"],
    ["require.resolve", "require.resolve(PATH)"],
  ])("rifiuta %s anche se TypeScript viene zittito", async (_name, expression) => {
    const source = `declare const require: any; const n: string = "environ";\n// @ts-ignore\n${expression.replace("PATH", path)};`;
    const found = await problems(handler("return reply(200)", source));
    expect(found).toContainEqual({
      file: LOGIN,
      line: 4,
      column: expect.any(Number),
      message: expect.stringContaining("use a static import"),
    });
  });

  it("accetta require e import come nomi di proprietà", async () => {
    const source = "const x = { a: { require: (n: number) => n } }; x.a.require(1);";
    expect(await problems(handler("return reply(200)", source))).toEqual([]);
  });

  it.each([
    "//# sourceMappingURL=/etc/passwd",
    "//# sourceMappingURL=file:///dev/zero",
    "//@ sourceMappingURL=../../../x.map",
    "/*# sourceMappingURL=file:///etc/passwd */",
  ])("rifiuta %s: esbuild aprirebbe il file", async (comment) => {
    const project = withFiles({ "lib/users.ts": `${example("lib/users.ts")}\n${comment}` });
    expect(await problems(project)).toEqual([
      {
        file: "lib/users.ts",
        line: example("lib/users.ts").split("\n").length + 1,
        column: 5,
        message: "sourceMappingURL is not supported: remove it",
      },
    ]);
  });

  it.each(["/:a-b", "/:__proto__", "/:1a", "/:", "/x/:id/:id", "users"])(
    "rifiuta il path di route %s",
    async (path) => {
      const project = { ...login, routes: [{ folder: "login", path }] };
      await expect(compiler.compile(project, [])).rejects.toThrow("Invalid route path");
    },
  );

  it.each([
    "../state.ts",
    "/etc/x.ts",
    "lib/../../x.ts",
    "routes/login/$types.ts",
    "node_modules/mockme/index.d.ts",
    "globals.d.ts",
    "lib/a.d.ts",
  ])("rifiuta il percorso %s", async (path) => {
    await expect(compiler.compile(withFiles({ [path]: "" }), [])).rejects.toThrow(
      "Invalid file path",
    );
  });

  it("rifiuta l'await fuori dall'handler", async () => {
    const found = await problems(handler("return reply(200)", "await Promise.resolve();"));
    expect(found).toMatchObject([{ file: LOGIN, line: 2 }]);
  });
});

describe("bundle", () => {
  it("AC-04: l'esempio compilato risponde 200 e 401 e aggiorna lo stato", async () => {
    const compiled = await compiler.compile(login, ["state.ts", LOGIN]);
    if (!compiled.ok) throw new Error(JSON.stringify(compiled.problems));
    const initial = await pool.evaluateState(compiled.bundles.get("state.ts")?.code ?? "");
    if (!initial.ok) throw new Error(initial.error.message);
    const send = (password: string) =>
      pool.runHandler(
        compiled.bundles.get(LOGIN)?.code ?? "",
        {
          method: "POST",
          path: "/login",
          params: {},
          query: {},
          headers: {},
          cookies: {},
          body: { email: "Ada@example.com", password },
          session: "default",
        },
        initial.state,
      );
    const right = await send("secret");
    expect(right).toMatchObject({ ok: true, reply: { status: 200 } });
    expect(right.ok && JSON.parse(right.state).logins).toBe(1);
    expect(await send("wrong")).toMatchObject({ ok: true, reply: { status: 401 } });
  });

  it("un errore riporta file, riga e colonna del codice originale", async () => {
    const lib = `// commento che il bundle toglie\n\nexport interface Unused { a: string }\n
export function explode(value: string | undefined): number {
  const typed: number = 1;
  if (typed) throw new Error("boom");
  return typed;
}\n`;
    const project = withFiles({
      "lib/explode.ts": lib,
      [LOGIN]: `import { mock } from "./$types";
import { explode } from "../../lib/explode";

export default mock(({ reply }) => reply(200, explode("x")));`,
    });
    const compiled = await compiler.compile(project, [LOGIN]);
    if (!compiled.ok) throw new Error(JSON.stringify(compiled.problems));
    const { code, map } = compiled.bundles.get(LOGIN) ?? { code: "", map: "" };
    const request = { method: "GET", path: "/", params: {}, query: {}, headers: {}, cookies: {} };
    const result = await pool.runHandler(code, { ...request, session: "default" }, "{}");
    const stack = result.ok ? "" : (result.error.stack ?? "");
    expect(findErrorLocation(stack, map)).toEqual({ file: "lib/explode.ts", line: 7, column: 20 });
  });
});

describe("tempo massimo", () => {
  it("riparte dopo un file che fa cadere esbuild", async () => {
    const deep = `${"(".repeat(300_000)}1${")".repeat(300_000)}`;
    const project = withFiles({ "lib/deep.ts": `export const deep = ${deep};` });
    const result = await compiler.compile(project, ["lib/deep.ts"]);
    expect(result).toMatchObject({ ok: false, problems: [{ file: "lib/deep.ts" }] });
    expect(await compiler.compile(login, [LOGIN])).toMatchObject({ ok: true });
  });

  /** I processi `tsc --api` avviati da questo test. */
  const nativeProcesses = () => {
    const children = readFileSync(`/proc/self/task/${process.pid}/children`, "utf8").split(" ");
    return children.filter((pid) => {
      try {
        return readFileSync(`/proc/${pid}/cmdline`, "utf8").includes("--api");
      } catch {
        return false;
      }
    });
  };

  it("interrompe un controllo troppo lungo, termina il processo e riparte", async () => {
    const strict = new Compiler({ checkLimitMs: 1500 });
    try {
      const before = nativeProcesses();
      const heavy = Array.from(
        { length: 3000 },
        (_, i) => `export const v${i}: L<${900 + (i % 99)}, [${i}]> = 0 as never;`,
      );
      const project = withFiles({
        "lib/heavy.ts": `type L<N extends number, A extends unknown[] = []> =
          A["length"] extends N ? A : L<N, [...A, 0]>;\n${heavy.join("\n")}`,
      });
      await expect(strict.compile(project, [])).rejects.toThrow(CheckTimeoutError);
      await expect.poll(nativeProcesses, { timeout: 10_000 }).toEqual(before);
      expect(await strict.compile(login, [LOGIN])).toMatchObject({ ok: true });
    } finally {
      await strict.close();
    }
  });
});
