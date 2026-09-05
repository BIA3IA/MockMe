/**
 * Test di componente del tab "Test" — Tester integrato (Milestone 9, FR-20;
 * docs/roadmap.md, Milestone 9, task 2 e 3).
 *
 * Verifica ciò che è responsabilità della UI: generare un input per ogni
 * `:param` del path, costruire la richiesta di test dai campi key/value e dal
 * body JSON, e rendere l'esito — inclusi il caso di rule fallita (con il nome
 * della rule) e gli errori dell'endpoint. Che il risultato coincida con quello
 * del Mock Gateway reale è provato contro Postgres reale in
 * packages/api/test/mock-route-tester.test.ts, non qui.
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MockRoute, TestMockRouteResult } from "@mockme/shared";

vi.mock("@monaco-editor/react", () => import("./mocks/MonacoEditorMock.js"));
vi.mock("../src/lib/monaco-setup.js", () => ({}));

import { RouteEditor } from "../src/pages/routes/editor/RouteEditor.js";
import { TestTab } from "../src/pages/routes/editor/TestTab.js";

const ROUTE: MockRoute = {
  id: "11111111-1111-4111-8111-111111111111",
  environmentId: "22222222-2222-4222-8222-222222222222",
  method: "POST",
  path: "/users/:id/posts/:postId",
  name: "Utente",
  enabled: true,
  statusCode: 200,
  responseHeaders: {},
  responseBodyTemplate: { ok: true },
  groupId: null,
  groupName: null,
  tagIds: [],
  version: 0,
  createdBy: "33333333-3333-4333-8333-333333333333",
  updatedBy: "33333333-3333-4333-8333-333333333333",
  createdAt: new Date(0).toISOString(),
  updatedAt: new Date(0).toISOString(),
};

function successResult(overrides: Partial<TestMockRouteResult> = {}): TestMockRouteResult {
  return {
    outcome: "success",
    request: { method: "POST", path: "/users/42/posts/7" },
    status: 201,
    headers: { "content-type": "application/json", "x-mockme": "test" },
    body: { ok: true },
    bodyText: '{"ok":true}',
    executedRules: ["echoRule"],
    warnings: [],
    durationMs: 3,
    ...overrides,
  };
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/** Ultima richiesta di test intercettata, per asserire il payload costruito dalla UI. */
let lastTestRequest: { url: string; body: unknown } | null = null;
/** Risposta che il finto server restituisce a `POST /api/mock-routes/:id/test`. */
let testResponse: Response;

beforeEach(() => {
  lastTestRequest = null;
  testResponse = json({ result: successResult() });

  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input.toString(), "http://localhost");
    const method = init?.method ?? "GET";
    if (url.pathname === "/api/dynamic-rules" && method === "GET") {
      return json({ dynamicRules: [] });
    }
    if (url.pathname.endsWith("/test") && method === "POST") {
      lastTestRequest = {
        url: url.pathname,
        body: JSON.parse(String(init?.body ?? "{}")) as unknown,
      };
      return testResponse.clone();
    }
    throw new Error(`Richiesta non prevista dal test: ${method} ${url.pathname}`);
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("TestTab", () => {
  it("genera un input per ogni path param e invia params, query, header e body all'endpoint di test", async () => {
    render(<TestTab idPrefix="t" route={ROUTE} currentPath={ROUTE.path} />);

    fireEvent.change(screen.getByLabelText(":id"), { target: { value: "42" } });
    fireEvent.change(screen.getByLabelText(":postId"), { target: { value: "7" } });

    fireEvent.click(screen.getByRole("button", { name: "Aggiungi query parameter" }));
    fireEvent.change(screen.getByLabelText("Nome", { selector: "#t-test-query-key-0" }), {
      target: { value: "tag" },
    });
    fireEvent.change(screen.getByLabelText("Valore", { selector: "#t-test-query-value-0" }), {
      target: { value: "a" },
    });

    fireEvent.click(screen.getByRole("button", { name: "Aggiungi header" }));
    fireEvent.change(screen.getByLabelText("Nome", { selector: "#t-test-header-key-0" }), {
      target: { value: "x-test-auth" },
    });
    fireEvent.change(screen.getByLabelText("Valore", { selector: "#t-test-header-value-0" }), {
      target: { value: "token" },
    });

    fireEvent.change(screen.getByLabelText(/Request body/i), {
      target: { value: '{"username":"bianca"}' },
    });

    fireEvent.click(screen.getByRole("button", { name: "Esegui test" }));

    await waitFor(() => expect(lastTestRequest).not.toBeNull());
    expect(lastTestRequest?.url).toBe(`/api/mock-routes/${ROUTE.id}/test`);
    expect(lastTestRequest?.body).toEqual({
      params: { id: "42", postId: "7" },
      query: { tag: "a" },
      headers: { "x-test-auth": "token" },
      body: { username: "bianca" },
    });

    // Rendering della risposta generata: status, header e body.
    expect(await screen.findByText(/Status 201/)).toBeInTheDocument();
    expect(screen.getByText("x-mockme: test")).toBeInTheDocument();
    expect(screen.getByText(/"ok": true/)).toBeInTheDocument();
    expect(screen.getByText("echoRule")).toBeInTheDocument();
  });

  it("una stessa chiave di query ripetuta viene inviata come array", async () => {
    render(<TestTab idPrefix="t" route={{ ...ROUTE, path: "/senza-param" }} currentPath="/senza-param" />);

    for (const index of [0, 1]) {
      fireEvent.click(screen.getByRole("button", { name: "Aggiungi query parameter" }));
      fireEvent.change(screen.getByLabelText("Nome", { selector: `#t-test-query-key-${index}` }), {
        target: { value: "tag" },
      });
      fireEvent.change(
        screen.getByLabelText("Valore", { selector: `#t-test-query-value-${index}` }),
        { target: { value: index === 0 ? "a" : "b" } },
      );
    }

    fireEvent.click(screen.getByRole("button", { name: "Esegui test" }));
    await waitFor(() => expect(lastTestRequest).not.toBeNull());
    expect((lastTestRequest?.body as { query: unknown }).query).toEqual({ tag: ["a", "b"] });
  });

  // Rilevato da codex exec review (Milestone 9): un nome di query/header
  // uguale a una proprietà ereditata (`constructor`) o a `__proto__` veniva
  // letto come "già presente" da un assegnamento `record[key]` diretto,
  // trasformando un singolo valore in un array spurio (`[null, valore]`) o
  // scomparendo del tutto — invece di essere inviato all'endpoint di test
  // esattamente come digitato dall'utente.
  it("una query chiamata 'constructor' o '__proto__' viene inviata come singolo valore, non come array spurio", async () => {
    render(<TestTab idPrefix="t" route={{ ...ROUTE, path: "/senza-param" }} currentPath="/senza-param" />);

    for (const [index, key] of ["constructor", "__proto__"].entries()) {
      fireEvent.click(screen.getByRole("button", { name: "Aggiungi query parameter" }));
      fireEvent.change(screen.getByLabelText("Nome", { selector: `#t-test-query-key-${index}` }), {
        target: { value: key },
      });
      fireEvent.change(screen.getByLabelText("Valore", { selector: `#t-test-query-value-${index}` }), {
        target: { value: "a" },
      });
    }

    fireEvent.click(screen.getByRole("button", { name: "Esegui test" }));
    await waitFor(() => expect(lastTestRequest).not.toBeNull());
    const query = (lastTestRequest?.body as { query: Record<string, unknown> }).query;
    expect(query["constructor"]).toBe("a");
    expect(Object.hasOwn(query, "__proto__")).toBe(true);
    expect(query["__proto__"]).toBe("a");
  });

  // Rilevato da codex exec review (Milestone 9): un path param chiamato
  // `constructor` o `toString` (path valido, vedi path-params.ts) è una
  // proprietà ereditata da `Object.prototype` — un accesso diretto
  // `paramValues[name]` mostrerebbe quella funzione nativa invece di un campo
  // vuoto finché l'utente non scrive davvero un valore.
  it("un path param chiamato 'constructor' mostra un campo vuoto, non la proprietà ereditata", () => {
    render(
      <TestTab
        idPrefix="t"
        route={{ ...ROUTE, path: "/x/:constructor" }}
        currentPath="/x/:constructor"
      />,
    );
    const input = screen.getByLabelText(":constructor") as HTMLInputElement;
    expect(input.value).toBe("");
  });

  // Rilevato da codex exec review (Milestone 9): il bottone "Esegui test" si
  // disabilita solo dopo un re-render (e un Enter in un campo del Tester non
  // passa affatto dal bottone), quindi nulla impediva a due esecuzioni di
  // sovrapporsi. La rete non garantisce l'ordine di arrivo delle risposte: se
  // quella della prima esecuzione arriva **dopo** quella della seconda (più
  // recente), non deve sovrascriverne il risultato mostrato.
  it("una risposta più vecchia, arrivata dopo quella dell'ultima esecuzione, non sovrascrive il risultato mostrato", async () => {
    const pending: Array<(response: Response) => void> = [];
    vi.stubGlobal("fetch", (input: RequestInfo | URL) => {
      const url = new URL(typeof input === "string" ? input : input.toString(), "http://localhost");
      if (url.pathname.endsWith("/test")) {
        return new Promise<Response>((resolve) => pending.push(resolve));
      }
      throw new Error(`Richiesta non prevista dal test: ${url.pathname}`);
    });

    render(<TestTab idPrefix="t" route={{ ...ROUTE, path: "/senza-param" }} currentPath="/senza-param" />);
    fireEvent.click(screen.getByRole("button", { name: "Aggiungi query parameter" }));
    const queryKeyInput = screen.getByLabelText("Nome", { selector: "#t-test-query-key-0" });

    // Il bottone si disabilita dopo il primo click (sincrono in questo test),
    // quindi il secondo trigger passa dal path realmente vulnerabile: un
    // `Enter` in un campo, che non controlla affatto `running`.
    fireEvent.click(screen.getByRole("button", { name: "Esegui test" }));
    fireEvent.keyDown(queryKeyInput, { key: "Enter", code: "Enter" });
    await waitFor(() => expect(pending).toHaveLength(2));

    // Arrivo fuori ordine: la risposta della seconda (più recente) esecuzione
    // arriva per prima, quella della prima (superata) arriva dopo.
    pending[1](json({ result: successResult({ durationMs: 2 }) }));
    await waitFor(() => expect(screen.getByText(/\(2 ms\)/)).toBeInTheDocument());

    pending[0](json({ result: successResult({ durationMs: 1 }) }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(screen.getByText(/\(2 ms\)/)).toBeInTheDocument();
    expect(screen.queryByText(/\(1 ms\)/)).not.toBeInTheDocument();
  });

  it("rule fallita: mostra un errore esplicito con il nome della rule coinvolta e lo status del Gateway", async () => {
    testResponse = json({
      result: successResult({
        outcome: "ruleError",
        status: 500,
        body: {
          error: {
            code: "RULE_EXECUTION_ERROR",
            message: "esplosione controllata",
            details: { ruleName: "boomRule", ruleErrorCode: "RULE_RUNTIME_ERROR" },
          },
        },
        bodyText: "{}",
        executedRules: ["boomRule"],
        ruleError: {
          code: "RULE_EXECUTION_ERROR",
          message: "esplosione controllata",
          ruleName: "boomRule",
          ruleErrorCode: "RULE_RUNTIME_ERROR",
        },
      }),
    });

    render(<TestTab idPrefix="t" route={{ ...ROUTE, path: "/boom" }} currentPath="/boom" />);
    fireEvent.click(screen.getByRole("button", { name: "Esegui test" }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("boomRule");
    expect(alert).toHaveTextContent("RULE_EXECUTION_ERROR");
    expect(alert).toHaveTextContent("esplosione controllata");
    expect(screen.getByText(/Status 500/)).toBeInTheDocument();
  });

  it("errore dell'endpoint (es. path param mancanti): messaggio dell'API, nessun risultato mostrato", async () => {
    testResponse = json(
      {
        error: {
          code: "MISSING_PATH_PARAMS",
          message: "Valori mancanti per i path parameter: postId.",
          details: { missingParams: ["postId"] },
        },
      },
      400,
    );

    render(<TestTab idPrefix="t" route={ROUTE} currentPath={ROUTE.path} />);
    fireEvent.change(screen.getByLabelText(":id"), { target: { value: "42" } });
    fireEvent.click(screen.getByRole("button", { name: "Esegui test" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Valori mancanti per i path parameter: postId.",
    );
    expect(screen.queryByText(/Risposta generata/)).not.toBeInTheDocument();
  });

  it("body non JSON: errore locale, nessuna chiamata all'API", async () => {
    render(<TestTab idPrefix="t" route={{ ...ROUTE, path: "/x" }} currentPath="/x" />);
    fireEvent.change(screen.getByLabelText(/Request body/i), { target: { value: "{non-json" } });
    fireEvent.click(screen.getByRole("button", { name: "Esegui test" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/JSON valido/i);
    expect(lastTestRequest).toBeNull();
  });

  it("mostra i warning del server (es. route disabilitata) senza trattarli come errori", async () => {
    testResponse = json({
      result: successResult({
        warnings: ["La route è disabilitata: il Mock Gateway reale risponderebbe 404."],
      }),
    });

    render(<TestTab idPrefix="t" route={{ ...ROUTE, path: "/x", enabled: false }} currentPath="/x" />);
    fireEvent.click(screen.getByRole("button", { name: "Esegui test" }));

    expect(await screen.findByText(/il Mock Gateway reale risponderebbe 404/)).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});

describe("TestTab dentro il Route Editor", () => {
  it("segnala che il test usa la versione salvata quando il path nell'editor è stato modificato", async () => {
    render(
      <RouteEditor groups={[]} tags={[]} initialValue={ROUTE} onSubmit={vi.fn()} />,
    );
    fireEvent.click(screen.getByRole("tab", { name: "Test" }));
    expect(screen.queryByRole("status")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("tab", { name: "General" }));
    fireEvent.change(screen.getByLabelText(/^Path/i), { target: { value: "/nuovo/:id" } });
    fireEvent.click(screen.getByRole("tab", { name: "Test" }));

    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent(/versione salvata|salvato/i),
    );
  });

  it("Enter in un campo del Tester esegue il test e non salva la route", async () => {
    const onSubmit = vi.fn();
    render(<RouteEditor groups={[]} tags={[]} initialValue={ROUTE} onSubmit={onSubmit} />);
    fireEvent.click(screen.getByRole("tab", { name: "Test" }));

    const paramInput = screen.getByLabelText(":id");
    fireEvent.change(paramInput, { target: { value: "42" } });
    fireEvent.change(screen.getByLabelText(":postId"), { target: { value: "7" } });
    fireEvent.keyDown(paramInput, { key: "Enter", code: "Enter" });

    await waitFor(() => expect(lastTestRequest).not.toBeNull());
    // Il pericolo concreto: il tab vive dentro il `<form>` del Route Editor, e
    // un Enter distratto salverebbe la route invece di eseguire il test.
    expect(onSubmit).not.toHaveBeenCalled();
  });
});
