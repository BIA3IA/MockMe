/**
 * Test di componente per il Route Editor a tab (Milestone 8,
 * docs/roadmap.md): General / Response / Dynamic Rules / Test.
 *
 * Copre, per ciascun tab, il rendering richiesto dalla "Verification" del
 * milestone e la validazione client-side coerente con lo schema Zod
 * condiviso (`createMockRouteRequestSchema`, @mockme/shared) — non
 * l'autocomplete/diagnostica di Monaco (verificata solo manualmente in
 * browser, vedi MonacoRuleEditor.test.tsx).
 *
 * `fetch` è stubbato solo per `GET /api/dynamic-rules` (l'unica chiamata di
 * rete che questo componente effettua da sé, per popolare il tab "Dynamic
 * Rules" — vedi RouteEditor.tsx, che usa una propria istanza di
 * `useDynamicRules`, indipendente da `DynamicRulesPanel`).
 */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@monaco-editor/react", () => import("./mocks/MonacoEditorMock.js"));
vi.mock("../src/lib/monaco-setup.js", () => ({}));

import { RouteEditor } from "../src/pages/routes/editor/RouteEditor.js";

const EXISTING_RULE = {
  id: "44444444-4444-4444-8444-444444444444",
  environmentId: "22222222-2222-4222-8222-222222222222",
  name: "existingRule",
  sourceTs: "return 1;",
  version: 0,
  createdBy: "33333333-3333-4333-8333-333333333333",
  updatedBy: "33333333-3333-4333-8333-333333333333",
  createdAt: new Date(0).toISOString(),
  updatedAt: new Date(0).toISOString(),
};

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
      return json({ dynamicRules: [EXISTING_RULE] });
    }
    throw new Error(`Richiesta non prevista dal test: ${method} ${url.pathname}`);
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("RouteEditor — navigazione a tab", () => {
  it("shows the General tab by default and switches panels on tab click, preserving each tab's own state", () => {
    render(<RouteEditor groups={[]} tags={[]} onSubmit={vi.fn()} />);

    expect(screen.getByRole("tabpanel", { name: "General", hidden: true })).toBeVisible();
    expect(screen.getByRole("tabpanel", { name: "Response", hidden: true })).not.toBeVisible();
    expect(screen.getByRole("tabpanel", { name: "Dynamic Rules", hidden: true })).not.toBeVisible();
    expect(screen.getByRole("tabpanel", { name: "Test", hidden: true })).not.toBeVisible();

    fireEvent.click(screen.getByRole("tab", { name: "Response" }));
    expect(screen.getByRole("tabpanel", { name: "Response", hidden: true })).toBeVisible();
    expect(screen.getByRole("tabpanel", { name: "General", hidden: true })).not.toBeVisible();

    fireEvent.click(screen.getByRole("tab", { name: "Test" }));
    expect(screen.getByRole("tabpanel", { name: "Test", hidden: true })).toBeVisible();
    // In creazione non esiste ancora una route da testare (Milestone 9): la
    // scheda lo spiega e non offre il controllo di esecuzione.
    expect(screen.getByText(/Salva la route per poterla testare/i)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /esegui/i })).not.toBeInTheDocument();
  });
});

describe("RouteEditor — tab General", () => {
  it("validates required fields with the shared Zod schema before submitting", async () => {
    const onSubmit = vi.fn();
    render(<RouteEditor groups={[]} tags={[]} onSubmit={onSubmit} />);

    // Path vuoto: lo schema condiviso lo rifiuta ("Il path è obbligatorio.").
    fireEvent.click(screen.getByRole("button", { name: "Crea Mock Route" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/path/i);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("submits a valid static route with the fields collected across General and Response", async () => {
    const onSubmit = vi.fn().mockResolvedValue({ ok: true });
    render(<RouteEditor groups={[]} tags={[]} onSubmit={onSubmit} />);

    fireEvent.change(screen.getByLabelText("Path"), { target: { value: "/health" } });
    fireEvent.change(screen.getByLabelText("Nome (opzionale)"), {
      target: { value: "Health check" },
    });

    fireEvent.click(screen.getByRole("tab", { name: "Response" }));
    fireEvent.click(screen.getByRole("button", { name: "Aggiungi header" }));
    fireEvent.change(screen.getByLabelText("Nome header"), {
      target: { value: "x-custom" },
    });
    fireEvent.change(screen.getByLabelText("Valore"), { target: { value: "yes" } });
    fireEvent.change(screen.getByLabelText(/Response body/), {
      target: { value: '{"status":"ok"}' },
    });

    fireEvent.click(screen.getByRole("button", { name: "Crea Mock Route" }));

    await waitFor(() => expect(onSubmit).toHaveBeenCalled());
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        method: "GET",
        path: "/health",
        name: "Health check",
        statusCode: 200,
        responseHeaders: { "x-custom": "yes" },
        responseBodyTemplate: { status: "ok" },
        enabled: true,
      }),
    );
  });

  it("rejects invalid JSON in the Response body and switches back to the Response tab", async () => {
    const onSubmit = vi.fn();
    render(<RouteEditor groups={[]} tags={[]} onSubmit={onSubmit} />);

    fireEvent.change(screen.getByLabelText("Path"), { target: { value: "/broken" } });
    fireEvent.click(screen.getByRole("tab", { name: "Response" }));
    fireEvent.change(screen.getByLabelText(/Response body/), {
      target: { value: "{not valid json" },
    });
    fireEvent.click(screen.getByRole("tab", { name: "General" }));

    fireEvent.click(screen.getByRole("button", { name: "Crea Mock Route" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/JSON valido/i);
    expect(onSubmit).not.toHaveBeenCalled();
    // L'errore riporta l'utente sul tab dove si trova il campo incriminato.
    expect(screen.getByRole("tabpanel", { name: "Response", hidden: true })).toBeVisible();
  });
});

describe("RouteEditor — tab Dynamic Rules", () => {
  it("lists placeholders referenced by the Response body, distinguishing defined from missing rules", async () => {
    render(<RouteEditor groups={[]} tags={[]} onSubmit={vi.fn()} />);

    fireEvent.click(screen.getByRole("tab", { name: "Response" }));
    fireEvent.change(screen.getByLabelText(/Response body/), {
      target: {
        value: '{"a": "{{existingRule}}", "b": "{{missingRule}}"}',
      },
    });

    fireEvent.click(screen.getByRole("tab", { name: "Dynamic Rules" }));

    // La rule esistente (dal fetch stubbato) è marcata come definita. Compare
    // sia nella sezione "referenziate da questo body" sia in "tutte le rule
    // disponibili": la prima occorrenza (in ordine di documento) è quella
    // della sezione "referenziate", che appare per prima nel markup.
    await waitFor(() => {
      expect(screen.getAllByText("{{existingRule}}").length).toBeGreaterThan(0);
    });
    const existingRow = screen.getAllByText("{{existingRule}}")[0]!.closest("li") as HTMLElement;
    expect(within(existingRow).getByText(/definita \(versione/)).toBeInTheDocument();

    // ...quella mancante è segnalata e offre di crearla (compare solo lì,
    // non essendo ancora una rule esistente).
    const missingRow = screen.getByText("{{missingRule}}").closest("li") as HTMLElement;
    expect(within(missingRow).getByText("non ancora definita")).toBeInTheDocument();
    expect(within(missingRow).getByRole("button", { name: "Crea" })).toBeInTheDocument();
  });

  it("opens an inline creation form pre-filled with the missing rule's name", async () => {
    render(<RouteEditor groups={[]} tags={[]} onSubmit={vi.fn()} />);
    fireEvent.click(screen.getByRole("tab", { name: "Response" }));
    fireEvent.change(screen.getByLabelText(/Response body/), {
      target: { value: '{"a": "{{brandNewRule}}"}' },
    });
    fireEvent.click(screen.getByRole("tab", { name: "Dynamic Rules" }));

    await waitFor(() => screen.getByText("{{brandNewRule}}"));
    fireEvent.click(screen.getByRole("button", { name: "Crea" }));

    expect(screen.getByLabelText("Nome")).toHaveValue("brandNewRule");
  });
});
