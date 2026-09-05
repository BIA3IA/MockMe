/**
 * Test unitari della risoluzione dei placeholder (Milestone 7, FR-09;
 * docs/technical-spec.md, "Testing strategy": "whole-match preserva tipo,
 * substring interpola a stringa, placeholder sconosciuto → errore controllato,
 * nesting profondo").
 *
 * Nessun Postgres richiesto: il resolver riceve i sorgenti delle rule come
 * mappa. Le rule vengono però eseguite **davvero** dentro isolated-vm, non
 * simulate: la proprietà interessante di questo milestone è come il valore
 * reale di una rule atterra nel body, e uno stub la darebbe per scontata.
 *
 * La verifica end-to-end attraverso una richiesta HTTP reale al Gateway vive in
 * test/placeholder-gateway.test.ts.
 */
import { createMockRuleContext } from "@mockme/shared";
import { describe, expect, it } from "vitest";

import {
  collectPlaceholderNames,
  resolveResponseBodyTemplate,
  templateContainsPlaceholder,
} from "../src/runtime/placeholder-resolver.js";

function rules(entries: Record<string, string>): Map<string, string> {
  return new Map(Object.entries(entries));
}

async function resolve(
  template: unknown,
  ruleSources: Record<string, string> = {},
  context = createMockRuleContext(),
) {
  return resolveResponseBodyTemplate(template, context, rules(ruleSources));
}

describe("resolveResponseBodyTemplate — whole-match (FR-09, sostituzione tipizzata)", () => {
  it("sostituisce il nodo con un numero vero, non con la sua stringa", async () => {
    const result = await resolve({ id: "{{userId}}" }, { userId: "return 42;" });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toEqual({ id: 42 });
    expect(typeof (result.value as { id: unknown }).id).toBe("number");
  });

  it("produce un oggetto JSON nidificato reale, non '[object Object]' (esempio del product-spec)", async () => {
    const result = await resolve(
      { user: "{{currentUser}}" },
      { currentUser: `return { id: 42, name: "Bianca" };` },
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toEqual({ user: { id: 42, name: "Bianca" } });
    expect(typeof (result.value as { user: unknown }).user).toBe("object");
    expect(JSON.stringify(result.value)).not.toContain("[object Object]");
  });

  it("preserva boolean, null, array e stringa", async () => {
    const result = await resolve(
      {
        flag: "{{aBoolean}}",
        nothing: "{{aNull}}",
        list: "{{anArray}}",
        text: "{{aString}}",
      },
      {
        aBoolean: "return true;",
        aNull: "return null;",
        anArray: "return [1, 2, 3];",
        aString: `return "ciao";`,
      },
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toEqual({
      flag: true,
      nothing: null,
      list: [1, 2, 3],
      text: "ciao",
    });
  });

  it("risolve i placeholder anche dentro array e a nesting profondo", async () => {
    const template = {
      level1: { level2: { level3: [{ deep: "{{value}}" }, "{{value}}"] } },
    };
    const result = await resolve(template, { value: "return 7;" });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toEqual({ level1: { level2: { level3: [{ deep: 7 }, 7] } } });
  });

  it("il contesto reale della richiesta è visibile alla rule (FR-10)", async () => {
    const context = createMockRuleContext({
      request: {
        method: "POST",
        path: "/login",
        params: { id: "42" },
        query: { verbose: "true" },
        headers: { "x-caller": "test" },
        body: { username: "bianca" },
      },
    });

    const result = await resolve(
      {
        method: "{{m}}",
        param: "{{p}}",
        query: "{{q}}",
        header: "{{h}}",
        body: "{{b}}",
      },
      {
        m: "return request.method;",
        p: "return request.params.id;",
        q: "return request.query.verbose;",
        h: 'return request.headers["x-caller"];',
        b: "return (request.body as { username: string }).username;",
      },
      context,
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toEqual({
      method: "POST",
      param: "42",
      query: "true",
      header: "test",
      body: "bianca",
    });
  });
});

describe("resolveResponseBodyTemplate — interpolazione in una stringa più ampia", () => {
  it("interpola il risultato dentro il testo circostante", async () => {
    const context = createMockRuleContext({ request: { body: { username: "Bianca" } } });
    const result = await resolve(
      { message: "Hello {{username}}" },
      { username: "return (request.body as { username: string }).username;" },
      context,
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toEqual({ message: "Hello Bianca" });
  });

  it("usa JSON.stringify per un risultato non primitivo, mai '[object Object]'", async () => {
    const result = await resolve(
      { message: "user: {{currentUser}}!" },
      { currentUser: `return { id: 42, name: "Bianca" };` },
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toEqual({ message: `user: {"id":42,"name":"Bianca"}!` });
  });

  it("interpola più placeholder diversi nella stessa stringa, conservando il testo attorno", async () => {
    const result = await resolve(
      { line: "[{{level}}] {{count}} elementi ({{ok}})" },
      { level: `return "INFO";`, count: "return 3;", ok: "return true;" },
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toEqual({ line: "[INFO] 3 elementi (true)" });
  });

  it("una stringa senza placeholder resta identica, e i nodi non-stringa non vengono toccati", async () => {
    const template = { text: "nessun placeholder", n: 1, b: false, nil: null, arr: [1, "due"] };
    const result = await resolve(template);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toEqual(template);
  });
});

describe("resolveResponseBodyTemplate — invarianti dichiarate", () => {
  it("esegue la rule una volta per occorrenza, senza memoizzare tra occorrenze", async () => {
    const result = await resolve(
      { a: "{{now}}", b: "{{now}}", c: "prefisso {{now}}" },
      { now: "return 1;" },
    );

    expect(result.ok).toBe(true);
    // Tre occorrenze della stessa rule → tre esecuzioni indipendenti.
    expect(result.executedRules).toEqual(["now", "now", "now"]);
  });

  it("un placeholder che referenzia una rule inesistente produce UNKNOWN_RULE, non un residuo letterale", async () => {
    const result = await resolve({ greeting: "Hello {{username}}" });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("UNKNOWN_RULE");
    expect(result.error.ruleName).toBe("username");
    expect(result.executedRules).toEqual([]);
  });

  it("un errore runtime della rule fa fallire l'intero body, senza risoluzione parziale", async () => {
    const result = await resolve(
      { good: "{{ok}}", bad: "{{boom}}" },
      { ok: "return 1;", boom: `throw new Error("esplosione controllata");` },
    );

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("RULE_EXECUTION_ERROR");
    expect(result.error.ruleName).toBe("boom");
    expect(result.error.ruleErrorCode).toBe("RULE_RUNTIME_ERROR");
    expect(result.error.message).toContain("esplosione controllata");
  });

  it("un timeout della rule è un errore controllato attribuito alla rule giusta", async () => {
    const result = await resolve({ slow: "{{loop}}" }, { loop: "while (true) {}\nreturn 1;" });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("RULE_EXECUTION_ERROR");
    expect(result.error.ruleErrorCode).toBe("RULE_TIMEOUT");
    expect(result.error.ruleName).toBe("loop");
  });

  it("una chiave letterale __proto__ nel template resta una chiave, non diventa un prototype", async () => {
    const template = JSON.parse('{"__proto__": "{{v}}", "ok": true}') as unknown;
    const result = await resolve(template, { v: `return "valore";` });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // La chiave deve sopravvivere nel body servito, e il prototype restare
    // intatto: con un normale `resolved[key] = …` la chiave sparirebbe.
    expect(JSON.stringify(result.value)).toBe('{"__proto__":"valore","ok":true}');
    expect(Object.getOwnPropertyDescriptor(result.value, "__proto__")?.value).toBe("valore");
    expect(Object.getPrototypeOf(result.value)).toBe(Object.prototype);
  });

  it("risoluzioni concorrenti non si interferiscono (nessuno stato di regex condiviso)", async () => {
    const source = { echo: "return request.params.id;" };
    const results = await Promise.all(
      Array.from({ length: 10 }, (_unused, index) =>
        resolve(
          { text: `id=={{echo}}==` },
          source,
          createMockRuleContext({ request: { params: { id: String(index) } } }),
        ),
      ),
    );

    results.forEach((result, index) => {
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.value).toEqual({ text: `id==${index}==` });
    });
  });
});

describe("templateContainsPlaceholder", () => {
  it("riconosce i placeholder in profondità e li distingue dal testo ordinario", () => {
    expect(templateContainsPlaceholder({ a: { b: ["x", "y {{z}}"] } })).toBe(true);
    expect(templateContainsPlaceholder("{{solo}}")).toBe(true);
    expect(templateContainsPlaceholder({ a: { b: ["x", "y"] }, n: 1 })).toBe(false);
    expect(templateContainsPlaceholder("{{ spazi }}")).toBe(false);
    expect(templateContainsPlaceholder(null)).toBe(false);
    expect(templateContainsPlaceholder(undefined)).toBe(false);
  });
});

describe("collectPlaceholderNames", () => {
  // Aggiunta nel Milestone 9: il Tester legge da DB i sorgenti delle sole rule
  // referenziate dalla route sotto test, quindi ha bisogno dei *nomi*, non del
  // solo "ci sono placeholder".
  it("raccoglie i nomi in profondità, senza duplicati, con lo stesso perimetro di templateContainsPlaceholder", () => {
    expect(
      collectPlaceholderNames({
        a: "{{uno}}",
        b: ["testo", "Hello {{due}} e {{uno}}"],
        c: { d: { e: "{{tre}}" } },
        n: 1,
      }),
    ).toEqual(new Set(["uno", "due", "tre"]));

    expect(collectPlaceholderNames("{{ spazi }}")).toEqual(new Set());
    expect(collectPlaceholderNames(null)).toEqual(new Set());
    expect(collectPlaceholderNames({ a: 1, b: [true, null] })).toEqual(new Set());
  });

  it("non risolve i placeholder nelle chiavi (stesso perimetro dichiarato del resolver)", () => {
    expect(collectPlaceholderNames({ "{{chiave}}": "valore" })).toEqual(new Set());
  });
});
