/**
 * Test di componente per `DynamicRulesPanel`. Oltre al percorso già
 * esercitato in M6 (creazione/modifica/eliminazione, qui col nuovo editor
 * Monaco al posto della `<textarea>`), copre la vista "quali route usano
 * questa rule" aggiunta in Milestone 8 (docs/roadmap.md, task 4): uno scan
 * client-side on-demand sulle route già caricate — nessuna chiamata di rete
 * dedicata, solo `GET /api/mock-routes` (già effettuata da `useMockRoutes`).
 */
import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@monaco-editor/react", () => import("./mocks/MonacoEditorMock.js"));
vi.mock("../src/lib/monaco-setup.js", () => ({}));

import { DynamicRulesPanel } from "../src/pages/rules/DynamicRulesPanel.js";

const RULE = {
  id: "44444444-4444-4444-8444-444444444444",
  environmentId: "22222222-2222-4222-8222-222222222222",
  name: "currentUser",
  sourceTs: "return context.request.body.username;",
  version: 0,
  createdBy: "33333333-3333-4333-8333-333333333333",
  updatedBy: "33333333-3333-4333-8333-333333333333",
  createdAt: new Date(0).toISOString(),
  updatedAt: new Date(0).toISOString(),
};

const UNUSED_RULE = { ...RULE, id: "55555555-5555-4555-8555-555555555555", name: "unusedRule" };

function baseRoute(overrides: Record<string, unknown>) {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    environmentId: "22222222-2222-4222-8222-222222222222",
    method: "POST",
    path: "/login",
    name: null,
    enabled: true,
    statusCode: 200,
    responseHeaders: {},
    responseBodyTemplate: null,
    groupId: null,
    groupName: null,
    tagIds: [],
    version: 0,
    createdBy: "33333333-3333-4333-8333-333333333333",
    updatedBy: "33333333-3333-4333-8333-333333333333",
    createdAt: new Date(0).toISOString(),
    updatedAt: new Date(0).toISOString(),
    ...overrides,
  };
}

const ROUTE_USING_RULE = baseRoute({
  id: "11111111-1111-4111-8111-111111111111",
  method: "POST",
  path: "/login",
  responseBodyTemplate: { user: "{{currentUser}}" },
});

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

beforeEach(() => {
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input.toString(), "http://localhost");
    const method = init?.method ?? "GET";
    if (url.pathname === "/api/dynamic-rules" && method === "GET") {
      return json({ dynamicRules: [RULE, UNUSED_RULE] });
    }
    if (url.pathname === "/api/mock-routes" && method === "GET") {
      return json({ mockRoutes: [ROUTE_USING_RULE] });
    }
    throw new Error(`Richiesta non prevista dal test: ${method} ${url.pathname}`);
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("DynamicRulesPanel — quali route usano questa rule", () => {
  it("lists the routes whose response body references the rule's placeholder", async () => {
    render(<DynamicRulesPanel />);
    await screen.findByText("{{currentUser}}");

    const usedRuleRow = screen.getByText("{{currentUser}}").closest("li") as HTMLElement;
    fireEvent.click(within(usedRuleRow).getByRole("button", { name: "Chi usa questa rule?" }));

    expect(within(usedRuleRow).getByText(/Route che usano questa rule \(1\)/)).toBeInTheDocument();
    expect(within(usedRuleRow).getByText("POST /login")).toBeInTheDocument();
  });

  it("reports no usage for a rule that no route references", async () => {
    render(<DynamicRulesPanel />);
    await screen.findByText("{{unusedRule}}");

    const unusedRuleRow = screen.getByText("{{unusedRule}}").closest("li") as HTMLElement;
    fireEvent.click(within(unusedRuleRow).getByRole("button", { name: "Chi usa questa rule?" }));

    expect(
      within(unusedRuleRow).getByText(/Nessuna route referenzia ancora \{\{unusedRule\}\}/),
    ).toBeInTheDocument();
  });
});
