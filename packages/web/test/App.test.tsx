import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

// `App` importa staticamente (via `DashboardPage`) il Route Editor di
// Milestone 8, che a sua volta importa `@monaco-editor/react` e
// `src/lib/monaco-setup.ts`: quest'ultimo esegue `import * as monaco from
// "monaco-editor"` come side-effect a livello di modulo, e il pacchetto
// reale non è compatibile con jsdom (usa API browser assenti, es.
// `document.queryCommandSupported`) — si rompe al solo *import*, ancor
// prima che un `<Editor>` sia mai montato. Questo test non ha nulla a che
// fare con Monaco (verifica solo la pagina di login per un utente non
// autenticato): i mock qui sotto esistono solo per evitare che l'intero
// grafo dei moduli trascini dentro `monaco-editor` reale.
vi.mock("@monaco-editor/react", () => import("./mocks/MonacoEditorMock.js"));
vi.mock("../src/lib/monaco-setup.js", () => ({}));

import { App } from "../src/App.js";

describe("App", () => {
  it("shows the login page when there is no authenticated session", async () => {
    render(<App />);
    // `GET /api/auth/me` fallisce (nessun server in ascolto in questo test):
    // `useCurrentUser` tratta l'errore come "non autenticato" e mostra il login.
    expect(await screen.findByRole("heading", { name: /accesso/i })).toBeInTheDocument();
  });
});
