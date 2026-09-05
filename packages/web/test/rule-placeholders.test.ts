/**
 * Scan lessicale client-side dei placeholder `{{name}}` (Milestone 8): usato
 * dal tab "Dynamic Rules" del Route Editor per capire quali rule il body
 * della route corrente referenzia, e dalla vista "quali route usano questa
 * rule" in `DynamicRulesPanel`. Nessuna logica di risoluzione qui (quella è
 * server-side, M7) — solo individuazione dei nomi, per scopi di UI.
 */
import { describe, expect, it } from "vitest";

import { extractPlaceholderNames, templateReferencesRuleName } from "../src/lib/rule-placeholders.js";

describe("extractPlaceholderNames", () => {
  it("finds a whole-match placeholder", () => {
    expect(extractPlaceholderNames("{{currentUser}}")).toEqual(["currentUser"]);
  });

  it("finds a placeholder interpolated inside a larger string", () => {
    expect(extractPlaceholderNames("Hello {{username}}!")).toEqual(["username"]);
  });

  it("walks nested objects and arrays", () => {
    const template = {
      token: "{{authToken}}",
      user: { name: "{{currentUser}}", greeting: "Hi {{currentUser}}" },
      items: ["{{itemA}}", { nested: "{{itemB}}" }],
    };
    expect(new Set(extractPlaceholderNames(template))).toEqual(
      new Set(["authToken", "currentUser", "itemA", "itemB"]),
    );
  });

  it("de-duplicates repeated placeholder names", () => {
    expect(extractPlaceholderNames({ a: "{{x}}", b: "{{x}}" })).toEqual(["x"]);
  });

  it("returns an empty list for a template without placeholders", () => {
    expect(extractPlaceholderNames({ status: "ok", count: 3, ok: true, missing: null })).toEqual(
      [],
    );
  });

  it("works directly on a raw (possibly invalid-JSON) string, for scanning a textarea as-typed", () => {
    // Il tab "Dynamic Rules" scandisce il testo grezzo del body prima ancora
    // che sia JSON valido, cosi che i placeholder compaiano mentre l'utente
    // sta ancora scrivendo.
    expect(extractPlaceholderNames('{"user": "{{currentUser}}", "broken":')).toEqual([
      "currentUser",
    ]);
  });

  it("ignores a non-identifier placeholder body (no match at all)", () => {
    expect(extractPlaceholderNames("{{ }}")).toEqual([]);
  });
});

describe("templateReferencesRuleName", () => {
  it("is true when the rule name is referenced anywhere in the template", () => {
    expect(templateReferencesRuleName({ user: "{{currentUser}}" }, "currentUser")).toBe(true);
  });

  it("is false when the rule name does not appear", () => {
    expect(templateReferencesRuleName({ user: "{{otherRule}}" }, "currentUser")).toBe(false);
  });
});
