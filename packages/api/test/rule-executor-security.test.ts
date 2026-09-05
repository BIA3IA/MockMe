/**
 * Suite di sicurezza del motore di esecuzione delle Dynamic Rules
 * (Milestone 6, FR-11/FR-12/FR-13). **Questa è la condizione di completamento
 * primaria del milestone**, non un complemento: il technical-spec richiede
 * esplicitamente che l'isolamento sia dimostrato eseguendo davvero codice
 * ostile e osservando che viene contenuto, non argomentato leggendo il codice.
 *
 * Ogni test qui sotto esegue realmente il codice che descrive. Se la sandbox
 * regredisse — un global iniettato per sbaglio, un `runSync` al posto di `run`,
 * un timeout rimosso — questi test fallirebbero invece di continuare a passare
 * per costruzione.
 *
 * Nessuna dipendenza da Postgres: il motore non tocca il database, quindi la
 * suite gira sempre, anche dove le suite di integrazione si auto-escludono.
 */
import { describe, expect, it } from "vitest";
import { createMockRuleContext, type MockRuleContext } from "@mockme/shared";

import { executeRule, validateRuleSource } from "../src/runtime/rule-executor.js";

/**
 * Timeout stretti ma non fragili: 150ms lascia due ordini di grandezza di
 * margine rispetto ai ~3ms di un'esecuzione normale, e i test che misurano il
 * tempo reale usano un timeout Vitest molto più alto del timeout della rule,
 * così un fallimento si manifesta come asserzione sul tempo misurato e mai
 * come test appeso.
 */
const RULE_TIMEOUT_MS = 150;
const TEST_TIMEOUT_MS = 20_000;

function ctx(overrides: Parameters<typeof createMockRuleContext>[0] = {}): MockRuleContext {
  return createMockRuleContext(overrides);
}

async function run(sourceTs: string, context: MockRuleContext = ctx(), ruleName = "test") {
  return executeRule(sourceTs, context, { ruleName, timeoutMs: RULE_TIMEOUT_MS });
}

/** Estrae il valore da un esito atteso come riuscito, fallendo con un messaggio utile. */
function expectOk(result: Awaited<ReturnType<typeof run>>): unknown {
  if (!result.ok) {
    throw new Error(
      `Esecuzione fallita inaspettatamente: ${result.error.code} ${result.error.message}`,
    );
  }
  return result.value;
}

function expectError(result: Awaited<ReturnType<typeof run>>) {
  if (result.ok) {
    throw new Error(
      `Esecuzione riuscita inaspettatamente con valore ${JSON.stringify(result.value)}`,
    );
  }
  return result.error;
}

// ---------------------------------------------------------------------------
// FR-13 — nessun accesso implicito alle risorse dell'host
// ---------------------------------------------------------------------------

describe("configurazione del runtime richiesta da isolated-vm", () => {
  it("gira con `--no-node-snapshot`, come richiesto da isolated-vm su Node 20+", () => {
    // Il README di isolated-vm lo dichiara un requisito, non un consiglio:
    // senza questo flag l'addon nativo opera in una configurazione non
    // supportata e può malfunzionare o far crashare il processo. Se qualcuno
    // rimuovesse il flag da `vitest.config.ts`, tutti i test qui sotto
    // continuerebbero a passare pur non provando più nulla sulla
    // configurazione reale di produzione: questo test rende la regressione
    // visibile. I comandi `dev` e `start` passano lo stesso flag (package.json).
    expect(process.execArgv).toContain("--no-node-snapshot");
  });
});

describe("FR-13 — isolamento dalle risorse dell'host", () => {
  it("non espone `process` (né quindi `process.env`)", async () => {
    // `typeof` non lancia su un identificatore non dichiarato: se `process`
    // esistesse, questo test leggerebbe "object" invece di "undefined".
    expect(expectOk(await run("return typeof process;"))).toBe("undefined");

    // E l'accesso diretto deve fallire, non restituire un valore reale.
    const error = expectError(await run("return (process as any).env;"));
    expect(error.code).toBe("RULE_RUNTIME_ERROR");
    expect(error.message).toMatch(/process is not defined/);
  });

  it("non permette di leggere una variabile d'ambiente reale del processo host", async () => {
    // Sentinella creata apposta: se un qualunque canale verso l'env dell'host
    // esistesse, il suo valore comparirebbe nel risultato.
    process.env.MOCKME_SANDBOX_CANARY = "leaked-secret-value";
    try {
      const result = await run(
        "try { return (globalThis as any).process.env.MOCKME_SANDBOX_CANARY; } catch (e) { return 'no-process'; }",
      );
      expect(expectOk(result)).toBe("no-process");
      expect(JSON.stringify(result)).not.toContain("leaked-secret-value");
    } finally {
      delete process.env.MOCKME_SANDBOX_CANARY;
    }
  });

  it("non espone `require` e non permette di caricare moduli Node", async () => {
    expect(expectOk(await run("return typeof require;"))).toBe("undefined");

    for (const moduleName of ["fs", "child_process", "node:fs", "os"]) {
      const error = expectError(
        await run(`return (require as any)(${JSON.stringify(moduleName)});`),
      );
      expect(error.code).toBe("RULE_RUNTIME_ERROR");
      expect(error.message).toMatch(/require is not defined/);
    }
  });

  it("non espone `import()` dinamico verso i moduli dell'host", async () => {
    const result = await run("return import('node:fs');");
    // L'import dinamico non è abilitato nell'isolate: qualunque esito diverso
    // da un errore controllato significherebbe un canale aperto verso l'host.
    expect(result.ok).toBe(false);
  });

  it("non espone `fetch` né alcuna primitiva di rete", async () => {
    expect(expectOk(await run("return typeof fetch;"))).toBe("undefined");
    expect(expectOk(await run("return typeof XMLHttpRequest;"))).toBe("undefined");
    expect(expectOk(await run("return typeof WebSocket;"))).toBe("undefined");

    const error = expectError(await run("return (fetch as any)('http://127.0.0.1:1/');"));
    expect(error.code).toBe("RULE_RUNTIME_ERROR");
    expect(error.message).toMatch(/fetch is not defined/);
  });

  it("non espone timer né altri global specifici di Node", async () => {
    // Nessuna primitiva di scheduling: una rule non può differire lavoro oltre
    // la propria invocazione, quindi non può sopravvivere alla richiesta che
    // l'ha eseguita.
    const globals = [
      "setTimeout",
      "setInterval",
      "setImmediate",
      "clearTimeout",
      "queueMicrotask",
      "Buffer",
      "global",
      "module",
      "exports",
      "__dirname",
      "__filename",
    ];
    for (const name of globals) {
      expect(expectOk(await run(`return typeof ${name};`)), name).toBe("undefined");
    }
  });

  it("`console` esiste come stub inerte di V8 e non raggiunge lo stdout dell'host", async () => {
    // Osservazione verificata, non assunta: un `Context` di isolated-vm
    // espone il `console` di debug di V8, che senza un inspector collegato non
    // scrive da nessuna parte. Non è quindi un canale di output verso l'host —
    // ma è una proprietà da testare, non da dare per scontata: se una futura
    // versione lo collegasse allo stdout del processo, una rule potrebbe
    // inquinare i log (e i log del Gateway sono strutturati e destinati al
    // futuro Request Inspector).
    expect(expectOk(await run("return typeof console;"))).toBe("object");

    const stdoutWrites: string[] = [];
    const stderrWrites: string[] = [];
    const originalStdout = process.stdout.write.bind(process.stdout);
    const originalStderr = process.stderr.write.bind(process.stderr);
    process.stdout.write = ((chunk: string | Uint8Array, ...rest: unknown[]) => {
      stdoutWrites.push(String(chunk));
      return (originalStdout as (...args: unknown[]) => boolean)(chunk, ...rest);
    }) as typeof process.stdout.write;
    process.stderr.write = ((chunk: string | Uint8Array, ...rest: unknown[]) => {
      stderrWrites.push(String(chunk));
      return (originalStderr as (...args: unknown[]) => boolean)(chunk, ...rest);
    }) as typeof process.stderr.write;

    try {
      const marker = "MOCKME_CONSOLE_LEAK_MARKER";
      expect(
        expectOk(
          await run(
            `console.log(${JSON.stringify(marker)}); console.error(${JSON.stringify(marker)}); return 'chiamato';`,
          ),
        ),
      ).toBe("chiamato");
      expect(stdoutWrites.join("")).not.toContain(marker);
      expect(stderrWrites.join("")).not.toContain(marker);
    } finally {
      process.stdout.write = originalStdout;
      process.stderr.write = originalStderr;
    }
  });

  it("non lascia raggiungere il realm dell'host risalendo i prototype degli oggetti iniettati", async () => {
    // Il classico escape da sandbox: partire da un oggetto proveniente
    // dall'host e risalire a `Function` per costruire codice nel realm
    // ospitante. `context` è una copia strutturata creata *dentro* l'isolate,
    // quindi i suoi prototype sono quelli dell'isolate: la catena non porta
    // da nessuna parte.
    const sameRealm = expectOk(
      await run("return Object.getPrototypeOf(context) === Object.prototype;"),
    );
    expect(sameRealm).toBe(true);

    // E se anche si costruisce dinamicamente una funzione (`Function` ed
    // `eval` esistono, come in qualunque realm V8), questa viene compilata
    // *nell'isolate*: non ha accesso a nulla dell'host.
    expect(
      expectOk(
        await run(
          "const F = (context as any).constructor.constructor; return F('return typeof process')();",
        ),
      ),
    ).toBe("undefined");
    expect(expectOk(await run("return eval('typeof require');"))).toBe("undefined");
  });

  it("non condivide oggetti per riferimento con l'host: mutare `context` non tocca l'originale", async () => {
    const original = ctx({ request: { params: { id: "42" } } });
    const result = await run(
      "(context.request.params as any).id = 'mutato'; return context.request.params.id;",
      original,
    );
    expect(expectOk(result)).toBe("mutato");
    // L'oggetto dell'host è intatto: nel sandbox è entrata una copia.
    expect(original.request.params.id).toBe("42");
  });
});

// ---------------------------------------------------------------------------
// FR-13 — limiti di risorse: nessun DoS sul processo host
// ---------------------------------------------------------------------------

describe("FR-13 — limiti di esecuzione", () => {
  it(
    "termina un loop infinito per timeout, entro un margine ragionevole dal limite configurato",
    async () => {
      const startedAt = Date.now();
      const error = expectError(await run("while (true) {}"));
      const elapsed = Date.now() - startedAt;

      expect(error.code).toBe("RULE_TIMEOUT");
      // Non deve terminare *prima* del timeout (sarebbe un altro guasto)…
      expect(elapsed).toBeGreaterThanOrEqual(RULE_TIMEOUT_MS - 20);
      // …né molto dopo: il contenimento deve essere effettivo, non eventuale.
      expect(elapsed).toBeLessThan(RULE_TIMEOUT_MS * 10);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "non blocca l'event loop del processo host mentre una rule cicla all'infinito",
    async () => {
      // Questa è la ragione per cui l'executor usa `script.run` (asincrono,
      // su un thread separato) e non `runSync`: con `runSync` il processo
      // host resterebbe fermo per tutta la durata del timeout e nessun'altra
      // richiesta verrebbe servita — in contrasto diretto con FR-12.
      let ticks = 0;
      const timer = setInterval(() => {
        ticks += 1;
      }, 10);

      const spinTimeoutMs = 400;
      const error = expectError(
        await executeRule("while (true) {}", ctx(), {
          ruleName: "spin",
          timeoutMs: spinTimeoutMs,
        }),
      );
      clearInterval(timer);

      expect(error.code).toBe("RULE_TIMEOUT");
      // Con l'event loop bloccato i tick sarebbero ~0; qui devono essercene
      // molti, perché il timer del processo host ha continuato a scattare.
      expect(ticks).toBeGreaterThan(10);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "contiene una memory bomb con un errore controllato, senza abbattere il processo di test",
    async () => {
      const error = expectError(
        await executeRule(
          // Si scrive dentro ogni array: senza toccare le pagine, V8 potrebbe
          // non allocarle davvero e il limite non verrebbe mai raggiunto.
          `const acc: unknown[] = [];
           while (true) {
             const chunk = new Uint8Array(1024 * 1024);
             for (let i = 0; i < chunk.length; i += 4096) chunk[i] = 1;
             acc.push(chunk);
           }`,
          ctx(),
          { ruleName: "memory-bomb", timeoutMs: 10_000, memoryLimitMb: 16 },
        ),
      );

      expect(error.code).toBe("RULE_MEMORY_LIMIT");
      expect(error.ruleName).toBe("memory-bomb");

      // Il processo è vivo e il motore continua a funzionare: il fallimento è
      // rimasto confinato all'isolate della rule ostile.
      expect(expectOk(await run("return 1 + 1;"))).toBe(2);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "interrompe anche un blocco su `Atomics.wait`, che non è un ciclo di CPU",
    async () => {
      // `SharedArrayBuffer` e `Atomics` esistono nell'isolate. `Atomics.wait`
      // mette il thread in attesa senza consumare CPU: è una via di blocco
      // diversa da `while (true) {}` e va verificata a parte, perché un
      // meccanismo di interruzione basato solo sull'interrupt di un loop di
      // esecuzione potrebbe non coprirla.
      const startedAt = Date.now();
      const error = expectError(
        await executeRule(
          `const sab = new SharedArrayBuffer(8);
           const view = new Int32Array(sab);
           Atomics.wait(view, 0, 0);
           return 'mai raggiunto';`,
          ctx(),
          { ruleName: "atomics-wait", timeoutMs: 300 },
        ),
      );
      expect(error.code).toBe("RULE_TIMEOUT");
      expect(Date.now() - startedAt).toBeLessThan(5_000);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "più rule bloccate su `Atomics.wait` non impediscono ad altre rule di essere servite",
    async () => {
      // Ogni esecuzione occupa un thread del pool di isolated-vm: se le
      // attese bloccanti lo esaurissero, una rule innocua resterebbe in coda
      // fino allo scadere dei loro timeout. Qui i bloccanti hanno un timeout
      // lungo apposta, così l'unica ragione per cui la rule normale può
      // completare subito è che non sia stata messa in coda dietro di loro.
      const blockerSource = `const sab = new SharedArrayBuffer(8);
         const view = new Int32Array(sab);
         Atomics.wait(view, 0, 0);
         return 'mai raggiunto';`;
      const blockers = Array.from({ length: 8 }, (_, index) =>
        executeRule(blockerSource, ctx(), { ruleName: `blocker-${index}`, timeoutMs: 3_000 }),
      );

      const startedAt = Date.now();
      const normal = await run("return 'servita';");
      const normalElapsed = Date.now() - startedAt;

      expect(expectOk(normal)).toBe("servita");
      expect(normalElapsed).toBeLessThan(1_000);

      const blockerResults = await Promise.all(blockers);
      expect(blockerResults.every((result) => !result.ok)).toBe(true);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "contiene anche un carico WebAssembly, che gira nell'isolate senza import dall'host",
    async () => {
      // `WebAssembly` esiste nell'isolate (è un builtin di V8). Non riceve
      // alcun import dall'host — quindi nessuna capability — e resta soggetto
      // agli stessi limiti di tempo e memoria del resto del codice.
      const error = expectError(
        await executeRule(
          "while (true) { new WebAssembly.Module(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0])); }",
          ctx(),
          { ruleName: "wasm-loop", timeoutMs: 200 },
        ),
      );
      expect(error.code).toBe("RULE_TIMEOUT");
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "rifiuta un risultato spropositato invece di copiarlo nell'host",
    async () => {
      const error = expectError(
        await executeRule("return 'x'.repeat(500000);", ctx(), {
          ruleName: "huge",
          timeoutMs: 2_000,
          maxResultLength: 1_000,
        }),
      );
      expect(error.code).toBe("RULE_RESULT_TOO_LARGE");
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "un sorgente non può alterare la struttura dello script generato per aggirare i limiti",
    async () => {
      // Regressione di un buco reale: quando il codice utente veniva
      // concatenato direttamente nello script dell'isolate, un sorgente che
      // chiudeva in anticipo la funzione generata prendeva il posto
      // dell'envelope di risultato. Con questo si poteva sia falsificare il
      // valore restituito sia **aggirare `maxResultLength`** (misurato:
      // 200.000 caratteri restituiti con il limite impostato a 100).
      const spoofEnvelope = '}\nreturn \'{"kind":"value","value":"SPOOFED"}\';\nfunction unused(){';
      const spoofed = await executeRule(spoofEnvelope, ctx(), {
        ruleName: "spoof",
        timeoutMs: 1_000,
      });
      expect(spoofed.ok).toBe(false);
      if (!spoofed.ok) expect(spoofed.error.code).toBe("RULE_RUNTIME_ERROR");

      const bypassLimit =
        '}\nreturn \'{"kind":"value","value":"\' + "x".repeat(200000) + \'"}\';\nfunction unused(){';
      const bypassed = await executeRule(bypassLimit, ctx(), {
        ruleName: "bypass",
        timeoutMs: 2_000,
        maxResultLength: 100,
      });
      expect(bypassed.ok).toBe(false);

      // Il limite continua a valere per un risultato legittimamente troppo grande.
      const honest = await executeRule("return 'x'.repeat(5000);", ctx(), {
        ruleName: "honest",
        timeoutMs: 2_000,
        maxResultLength: 100,
      });
      expect(expectError(honest).code).toBe("RULE_RESULT_TOO_LARGE");
    },
    TEST_TIMEOUT_MS,
  );

  it("non permette a una rule di far crashare il processo host", async () => {
    // Nessuna di queste vie deve produrre un'eccezione non gestita: tutte
    // devono tornare come esito strutturato.
    const hostile = [
      "throw new Error('boom');",
      "throw { toString() { throw new Error('nested'); } };",
      "throw null;",
      "const o: any = {}; o.self = o; return o;", // ciclo → JSON.stringify lancia
      "return { toJSON() { throw new Error('hostile toJSON'); } };",
      "(null as any).x = 1;",
    ];
    for (const source of hostile) {
      const result = await run(source, ctx(), "hostile");
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(typeof result.error.code).toBe("string");
        expect(result.error.ruleName).toBe("hostile");
      }
    }
    expect(expectOk(await run("return 'ancora vivo';"))).toBe("ancora vivo");
  });
});

// ---------------------------------------------------------------------------
// FR-12 — nessuna interferenza tra esecuzioni concorrenti
// ---------------------------------------------------------------------------

describe("FR-12 — isolamento tra esecuzioni concorrenti", () => {
  it(
    "una rule che fallisce non influenza una rule valida eseguita in parallelo",
    async () => {
      const [failing, valid] = await Promise.all([
        run("throw new Error('deliberato');", ctx(), "failing"),
        run(
          "return context.request.params.id;",
          ctx({ request: { params: { id: "ok-42" } } }),
          "valid",
        ),
      ]);

      expect(failing.ok).toBe(false);
      if (!failing.ok) {
        expect(failing.error.ruleName).toBe("failing");
        expect(failing.error.message).toContain("deliberato");
      }
      expect(expectOk(valid)).toBe("ok-42");
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "un loop infinito e una memory bomb non impediscono ad altre rule concorrenti di completare",
    async () => {
      const results = await Promise.all([
        executeRule("while (true) {}", ctx(), { ruleName: "spin", timeoutMs: RULE_TIMEOUT_MS }),
        executeRule(
          `const acc: unknown[] = [];
           while (true) {
             const chunk = new Uint8Array(1024 * 1024);
             for (let i = 0; i < chunk.length; i += 4096) chunk[i] = 1;
             acc.push(chunk);
           }`,
          ctx(),
          { ruleName: "bomb", timeoutMs: 10_000, memoryLimitMb: 16 },
        ),
        run("return 'a';", ctx(), "a"),
        run("return 'b';", ctx(), "b"),
        run("return 'c';", ctx(), "c"),
      ]);

      expect(results[0].ok).toBe(false);
      expect(results[1].ok).toBe(false);
      expect(expectOk(results[2])).toBe("a");
      expect(expectOk(results[3])).toBe("b");
      expect(expectOk(results[4])).toBe("c");
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "nessuno stato sopravvive tra due esecuzioni (isolate nuovo per invocazione)",
    async () => {
      // La prima rule tenta di lasciare una traccia nel global; la seconda
      // verifica che non ne resti nulla. Con un isolate riusato o messo in
      // pool, questo test fallirebbe — ed è esattamente il rischio che il
      // technical-spec elimina scegliendo un isolate per invocazione.
      expect(expectOk(await run("(globalThis as any).__leak = 'residuo'; return 'primo';"))).toBe(
        "primo",
      );
      expect(expectOk(await run("return typeof (globalThis as any).__leak;"))).toBe("undefined");

      // Vale anche per le modifiche ai prototype dei builtin.
      expect(expectOk(await run("(Array.prototype as any).pwned = 1; return 'inquinato';"))).toBe(
        "inquinato",
      );
      expect(expectOk(await run("return typeof ([] as any).pwned;"))).toBe("undefined");
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "esecuzioni concorrenti non si scambiano il contesto",
    async () => {
      const results = await Promise.all(
        Array.from({ length: 25 }, (_, index) =>
          run(
            "return context.request.params.id;",
            ctx({ request: { params: { id: `id-${index}` } } }),
            `rule-${index}`,
          ),
        ),
      );
      expect(results.map(expectOk)).toEqual(Array.from({ length: 25 }, (_, i) => `id-${i}`));
    },
    TEST_TIMEOUT_MS,
  );
});

// ---------------------------------------------------------------------------
// FR-09 / FR-10 — comportamento funzionale del motore
// ---------------------------------------------------------------------------

describe("FR-10 — il contesto della richiesta è disponibile alla rule", () => {
  const fullContext = ctx({
    request: {
      method: "POST",
      path: "/users/42",
      params: { id: "42" },
      query: { page: "2", tag: ["a", "b"] },
      headers: { "content-type": "application/json", "x-caller": "tester" },
      body: { username: "bia", nested: { deep: [1, 2, 3] } },
    },
    timestamp: "2026-09-05T10:00:00.000Z",
  });

  it("espone method, path, params, query, headers, body e timestamp", async () => {
    expect(expectOk(await run("return context.request.method;", fullContext))).toBe("POST");
    expect(expectOk(await run("return context.request.path;", fullContext))).toBe("/users/42");
    expect(expectOk(await run("return context.request.params.id;", fullContext))).toBe("42");
    expect(expectOk(await run("return context.request.query.page;", fullContext))).toBe("2");
    expect(expectOk(await run("return context.request.query.tag;", fullContext))).toEqual([
      "a",
      "b",
    ]);
    expect(
      expectOk(await run("return context.request.headers['content-type'];", fullContext)),
    ).toBe("application/json");
    expect(expectOk(await run("return (context.request.body as any).username;", fullContext))).toBe(
      "bia",
    );
    expect(
      expectOk(await run("return (context.request.body as any).nested.deep;", fullContext)),
    ).toEqual([1, 2, 3]);
    expect(expectOk(await run("return context.timestamp;", fullContext))).toBe(
      "2026-09-05T10:00:00.000Z",
    );
  });

  it("rende disponibili anche gli alias `request` e `timestamp` usati dal product-spec", async () => {
    // docs/product-spec.md mostra rule scritte come `return request.params.id;`
    // senza il prefisso `context.`: entrambe le forme devono funzionare.
    expect(expectOk(await run("return request.params.id;", fullContext))).toBe("42");
    expect(expectOk(await run("return timestamp;", fullContext))).toBe("2026-09-05T10:00:00.000Z");
  });
});

describe("FR-09 — il tipo del valore restituito è preservato esattamente", () => {
  it.each([
    ["stringa", "return 'ciao';", "ciao"],
    ["numero intero", "return 42;", 42],
    ["numero decimale", "return 3.5;", 3.5],
    ["zero", "return 0;", 0],
    ["booleano true", "return true;", true],
    ["booleano false", "return false;", false],
    ["null", "return null;", null],
    ["stringa vuota", "return '';", ""],
    ["oggetto", "return { a: 1, b: 'due' };", { a: 1, b: "due" }],
    ["oggetto nidificato", "return { a: { b: { c: [1, 2] } } };", { a: { b: { c: [1, 2] } } }],
    ["array", "return [1, 'due', true, null];", [1, "due", true, null]],
    ["array vuoto", "return [];", []],
    ["oggetto vuoto", "return {};", {}],
  ])("preserva %s", async (_label, source, expected) => {
    const value = expectOk(await run(source));
    expect(value).toEqual(expected);
    // `toEqual` non distingue `1` da `"1"`: il tipo va asserito esplicitamente,
    // perché è esattamente ciò che FR-09 richiede al Gateway in M7.
    expect(typeof value).toBe(typeof expected);
  });

  it("una rule che non restituisce nulla produce `undefined`, non un errore", async () => {
    const result = await run("const inutile = 1;");
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value).toBeUndefined();
  });

  it("un valore non rappresentabile in JSON produce un errore controllato", async () => {
    expect(expectError(await run("return () => 1;")).code).toBe("RULE_RESULT_NOT_SERIALIZABLE");
  });

  it.each([
    ["`undefined` annidato in un oggetto viene omesso", "return { a: 1, b: undefined };", { a: 1 }],
    ["una funzione annidata in un oggetto viene omessa", "return { a: 1, b: () => 1 };", { a: 1 }],
    ["`undefined` in un array diventa null", "return [1, undefined, 2];", [1, null, 2]],
    ["NaN diventa null", "return NaN;", null],
    ["Infinity diventa null", "return Infinity;", null],
    ["una Date diventa la sua stringa ISO", "return new Date(0);", "1970-01-01T00:00:00.000Z"],
  ])("semantica JSON dichiarata: %s", async (_label, source, expected) => {
    // Comportamento **fissato deliberatamente**, non accidentale: il valore
    // di una rule finisce nel body di una risposta JSON, quindi segue le
    // regole di `JSON.stringify` (vedi il commento su `buildIsolateScript`).
    // Questi test esistono perché M7 costruirà la risoluzione dei
    // placeholder sopra questa semantica: se cambiasse, deve cambiare
    // esplicitamente e far fallire qui.
    expect(expectOk(await run(source))).toEqual(expected);
  });

  it("una rule che restituisce una Promise viene rifiutata invece di produrre `{}`", async () => {
    // Nella sandbox non esiste alcuna API asincrona, ma nulla vieta di
    // scrivere `return (async () => …)()`. Senza un controllo esplicito
    // quella Promise verrebbe serializzata come `{}` e finirebbe silenziosamente
    // nel body della risposta: un risultato sbagliato è peggio di un errore.
    const error = expectError(await run("return (async () => 1)();"));
    expect(error.code).toBe("RULE_RESULT_NOT_SERIALIZABLE");
    expect(error.message).toMatch(/Promise/);
  });
});

describe("FR-12 — un errore a runtime nella rule è un esito, non un'eccezione", () => {
  it("cattura l'eccezione e la attribuisce alla rule", async () => {
    const error = expectError(
      await run("throw new Error('credenziali non valide');", ctx(), "authToken"),
    );
    expect(error.code).toBe("RULE_RUNTIME_ERROR");
    expect(error.ruleName).toBe("authToken");
    expect(error.message).toContain("credenziali non valide");
  });

  it("`executeRule` non rifiuta mai la promise", async () => {
    // Se l'executor lasciasse propagare un throw, il chiamante (il Gateway in
    // M7) avrebbe bisogno di un try/catch per non far cadere la richiesta.
    await expect(run("throw new Error('x');")).resolves.toMatchObject({ ok: false });
    await expect(run("while (true) {}")).resolves.toMatchObject({ ok: false });
  });
});

// ---------------------------------------------------------------------------
// FR-11 — compile-gate
// ---------------------------------------------------------------------------

describe("FR-11 — compile-gate al salvataggio", () => {
  it("accetta un sorgente valido senza diagnostica", () => {
    const result = validateRuleSource("return context.request.params.id;");
    expect(result.valid).toBe(true);
    expect(result.diagnostics).toEqual([]);
  });

  it("rileva un errore di sintassi", () => {
    const result = validateRuleSource("return (;");
    expect(result.valid).toBe(false);
    expect(result.diagnostics.length).toBeGreaterThan(0);
    expect(result.diagnostics[0].category).toBe("error");
    expect(result.diagnostics[0].message).toBeTruthy();
  });

  it("rileva un errore di tipo (non solo di sintassi)", () => {
    // Questa è la ragione per cui il compile-gate usa un `ts.Program` e non
    // `ts.transpileModule({ reportDiagnostics: true })`: quest'ultimo
    // raccoglie solo diagnostica sintattica e lascerebbe passare questo caso.
    const result = validateRuleSource("return context.request.nope;");
    expect(result.valid).toBe(false);
    expect(result.diagnostics.some((d) => /nope/.test(d.message))).toBe(true);
  });

  it("rileva un'assegnazione di tipo incompatibile", () => {
    const result = validateRuleSource("const n: number = context.request.path; return n;");
    expect(result.valid).toBe(false);
    expect(result.diagnostics.some((d) => d.category === "error")).toBe(true);
  });

  it("riporta le diagnostiche in coordinate del sorgente utente, non del wrapper generato", () => {
    const source = ["const a = 1;", "const b = 2;", "return context.request.nope;"].join("\n");
    const result = validateRuleSource(source);
    expect(result.valid).toBe(false);
    // L'errore è sulla terza riga *scritta dall'utente*: se trapelassero le
    // righe del wrapper, l'editor evidenzierebbe la riga sbagliata (o una
    // riga inesistente).
    expect(result.diagnostics[0].line).toBe(3);
    expect(result.diagnostics.every((d) => d.line >= 1 && d.line <= 3)).toBe(true);
  });

  it("non riporta mai righe fuori dai limiti del sorgente utente", () => {
    // Graffe sbilanciate: TypeScript segnala l'errore sulla chiusura generata
    // dal wrapper, che in editor non esiste. Deve essere agganciato al codice
    // utente.
    const result = validateRuleSource("if (true) {");
    expect(result.valid).toBe(false);
    expect(result.diagnostics.every((d) => d.line >= 1 && d.line <= 1)).toBe(true);
  });

  it.each([
    ["process", "return process.env.SECRET;"],
    ["require", "return require('fs');"],
    ["fetch", "return fetch('http://example.test');"],
    ["console", "console.log('x'); return 1;"],
    ["setTimeout", "setTimeout(() => {}, 1); return 1;"],
    ["Buffer", "return Buffer.from('x');"],
  ])("rifiuta al salvataggio l'uso di `%s`, che nella sandbox non esiste", (_label, source) => {
    // Difesa in profondità e, soprattutto, buona UX: l'utente scopre al
    // salvataggio che quell'API non è disponibile, invece di vedere la rule
    // fallire a tempo di richiesta. Il confine di sicurezza reale resta
    // l'isolate (vedi i test FR-13 sopra), non questo controllo.
    const result = validateRuleSource(source);
    expect(result.valid).toBe(false);
    expect(result.diagnostics.some((d) => d.category === "error")).toBe(true);
    // Il suggerimento di TypeScript ("installa @types/node") sarebbe un
    // consiglio sbagliato: quelle API non mancano per una dipendenza assente,
    // non esistono proprio nella sandbox.
    expect(result.diagnostics.every((d) => !/@types\/node/.test(d.message))).toBe(true);
  });

  it("non lancia mai, nemmeno su un sorgente che manda in crash il compilatore", () => {
    // Il parser di TypeScript è ricorsivo: un annidamento estremo lo manda in
    // `RangeError: Maximum call stack size exceeded` molto prima del limite di
    // 50.000 caratteri accettato dallo schema Zod. Senza una cattura esplicita
    // quell'eccezione risalirebbe fino all'handler HTTP e produrrebbe un `500`
    // invece del `422 RULE_COMPILE_ERROR` previsto dal contratto — cioè un
    // input malformato basterebbe a far fallire l'endpoint in modo non
    // controllato.
    const deeplyNested = `return ${"(".repeat(2000)}1${")".repeat(2000)};`;
    expect(deeplyNested.length).toBeLessThan(50_000);

    const result = validateRuleSource(deeplyNested);
    expect(result.valid).toBe(false);
    expect(result.diagnostics.length).toBeGreaterThan(0);
    expect(result.diagnostics[0].category).toBe("error");

    // E il compile-gate resta utilizzabile subito dopo.
    expect(validateRuleSource("return 1;").valid).toBe(true);
  });

  it("accetta ogni campo dichiarato in MockRuleContext", () => {
    // Guardia contro la divergenza tra le interfacce TypeScript di
    // `packages/shared/src/rule-context.ts` e il testo delle dichiarazioni
    // iniettato nel compile-gate: se un campo sparisse dall'uno o dall'altro,
    // questo test fallirebbe.
    const accessors = [
      "context.request.method",
      "context.request.path",
      "context.request.params.qualsiasi",
      "context.request.query.qualsiasi",
      "context.request.headers.qualsiasi",
      "context.request.body",
      "context.timestamp",
      "request.method",
      "timestamp",
    ];
    for (const accessor of accessors) {
      const result = validateRuleSource(`return ${accessor};`);
      expect(
        result.valid,
        `${accessor} dovrebbe compilare: ${JSON.stringify(result.diagnostics)}`,
      ).toBe(true);
    }
  });

  it("tipizza correttamente i campi del contesto (non sono `any`)", () => {
    // Se `MockRuleContext` degenerasse in `any`, il compile-gate smetterebbe
    // silenziosamente di rilevare errori di tipo pur continuando a passare.
    expect(validateRuleSource("const s: string = context.request.method; return s;").valid).toBe(
      true,
    );
    expect(validateRuleSource("const n: number = context.request.method; return n;").valid).toBe(
      false,
    );
    // `body` è `unknown`: deve richiedere un narrowing esplicito.
    expect(validateRuleSource("return context.request.body.username;").valid).toBe(false);
  });

  it("un sorgente che supera il compile-gate è poi eseguibile", async () => {
    // Compile-gate ed esecuzione condividono lo stesso wrapper: se
    // divergessero, esisterebbe codice salvabile ma non eseguibile.
    const source = "const id = context.request.params.id; return { id, at: context.timestamp };";
    expect(validateRuleSource(source).valid).toBe(true);
    const value = expectOk(
      await run(
        source,
        ctx({ request: { params: { id: "7" } }, timestamp: "2026-01-01T00:00:00.000Z" }),
      ),
    );
    expect(value).toEqual({ id: "7", at: "2026-01-01T00:00:00.000Z" });
  });
});
