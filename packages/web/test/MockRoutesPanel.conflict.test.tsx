/**
 * Flow "Modifica concorrente" lato dashboard (Milestone 5, FR-21;
 * docs/product-spec.md): un `PATCH` che parte da una `version` non più
 * corrente riceve `409 STALE_VERSION` e la UI deve mostrare un banner di
 * conflitto con un'azione "ricarica" che rifetcha lo stato corrente, non un
 * messaggio d'errore generico.
 *
 * `fetch` è sostituito da un finto server minimale che applica la stessa
 * regola dell'API reale (update accettato solo se `expectedVersion` coincide
 * con la versione corrente): il test verifica il comportamento della UI, non
 * di nuovo l'invariante di concorrenza (quella è provata contro Postgres reale
 * in packages/api/test/optimistic-concurrency.test.ts).
 */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// `MockRoutesPanel` monta il Route Editor di Milestone 8
// (`./editor/RouteEditor.js`), che importa `@monaco-editor/react` e il
// bootstrap Monaco (`src/lib/monaco-setup.ts`, side-effect a livello di
// modulo su `monaco-editor` reale, incompatibile con jsdom — vedi lo stesso
// commento in test/App.test.tsx). Questo test verifica solo il banner di
// conflitto di versione (M5), non ha nulla a che fare con Monaco.
vi.mock("@monaco-editor/react", () => import("./mocks/MonacoEditorMock.js"));
vi.mock("../src/lib/monaco-setup.js", () => ({}));

import { MockRoutesPanel } from "../src/pages/routes/MockRoutesPanel.js";

const ROUTE_ID = "11111111-1111-4111-8111-111111111111";

/** Stato del finto server: la route così com'è "sul server". */
let serverRoute: {
  id: string;
  environmentId: string;
  method: string;
  path: string;
  name: string | null;
  enabled: boolean;
  statusCode: number;
  responseHeaders: Record<string, string>;
  responseBodyTemplate: unknown;
  groupId: string | null;
  groupName: string | null;
  tagIds: string[];
  version: number;
  createdBy: string;
  updatedBy: string;
  createdAt: string;
  updatedAt: string;
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

beforeEach(() => {
  serverRoute = {
    id: ROUTE_ID,
    environmentId: "22222222-2222-4222-8222-222222222222",
    method: "GET",
    path: "/conflitto",
    name: "Nome iniziale",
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
  };

  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input.toString(), "http://localhost");
    const method = init?.method ?? "GET";

    if (url.pathname === "/api/groups") return json({ groups: [] });
    if (url.pathname === "/api/tags") return json({ tags: [] });
    // Il Route Editor (M8) ha una propria `useDynamicRules()` per il tab
    // "Dynamic Rules": non centrale per questo test di conflitto di
    // versione, ma va comunque gestita perché il componente la richiede al
    // mount.
    if (url.pathname === "/api/dynamic-rules" && method === "GET") {
      return json({ dynamicRules: [] });
    }
    if (url.pathname === "/api/mock-routes" && method === "GET") {
      return json({ mockRoutes: [serverRoute] });
    }
    if (url.pathname === `/api/mock-routes/${ROUTE_ID}` && method === "PATCH") {
      const body = JSON.parse(String(init?.body)) as { expectedVersion: number; enabled?: boolean };
      if (body.expectedVersion !== serverRoute.version) {
        return json(
          {
            error: {
              code: "STALE_VERSION",
              message: "La risorsa è stata modificata da qualcun altro.",
              details: { currentVersion: serverRoute.version },
            },
          },
          409,
        );
      }
      serverRoute = { ...serverRoute, ...body, version: serverRoute.version + 1 };
      return json({ mockRoute: serverRoute });
    }
    throw new Error(`Richiesta non prevista dal test: ${method} ${url.pathname}`);
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("MockRoutesPanel — conflitto di versione", () => {
  it("shows a conflict banner on 409 STALE_VERSION and reloads the current state on demand", async () => {
    render(<MockRoutesPanel />);
    await screen.findByText("/conflitto");
    // La riga della route, riletta dal DOM ad ogni asserzione:
    // "Abilitata"/"Disabilitata" compaiono anche nel filtro di stato, quindi
    // le asserzioni vanno circoscritte qui.
    const row = (): HTMLElement => screen.getByText("/conflitto").closest("tr") as HTMLElement;

    // Qualcun altro salva una modifica: la versione sul server avanza mentre
    // questa dashboard è ferma alla 0.
    serverRoute = { ...serverRoute, name: "Nome di qualcun altro", version: 1 };

    fireEvent.click(within(row()).getByRole("button", { name: "Disabilita" }));

    const banner = await screen.findByText(/è stata modificata da qualcun altro/i);
    expect(banner).toBeInTheDocument();
    expect(banner.textContent).toContain("versione corrente: 1");
    // La route resta abilitata: l'update non è passato, nessuna sovrascrittura.
    expect(within(row()).getByText("Abilitata")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /ricarica/i }));

    await waitFor(() => {
      expect(screen.queryByText(/è stata modificata da qualcun altro/i)).not.toBeInTheDocument();
    });
    expect(screen.getByText("Nome di qualcun altro")).toBeInTheDocument();

    // Dopo il reload la dashboard riparte dalla versione corrente: lo stesso
    // update ora viene accettato.
    fireEvent.click(within(row()).getByRole("button", { name: "Disabilita" }));
    await waitFor(() => {
      expect(within(row()).getByText("Disabilitata")).toBeInTheDocument();
    });
    expect(serverRoute.version).toBe(2);
  });
});
