import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { App } from "../src/App.js";

describe("App", () => {
  it("shows the login page when there is no authenticated session", async () => {
    render(<App />);
    // `GET /api/auth/me` fallisce (nessun server in ascolto in questo test):
    // `useCurrentUser` tratta l'errore come "non autenticato" e mostra il login.
    expect(await screen.findByRole("heading", { name: /accesso/i })).toBeInTheDocument();
  });
});
