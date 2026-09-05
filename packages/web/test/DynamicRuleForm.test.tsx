/**
 * Test di componente per `DynamicRuleForm` (Milestone 8): il form condiviso
 * da `DynamicRulesPanel` e dal tab "Dynamic Rules" del Route Editor. Monaco è
 * sostituito dallo stand-in (vedi MonacoRuleEditor.test.tsx per il perché).
 *
 * Copre: precompilazione in modalità modifica, submit con nome e sorgente,
 * rendering della diagnostica di compile-gate (`RULE_COMPILE_ERROR`, dal
 * server — non quella di Monaco) e del banner di conflitto di versione
 * (`STALE_VERSION`, M5) con l'azione di ricarica.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("@monaco-editor/react", () => import("./mocks/MonacoEditorMock.js"));
vi.mock("../src/lib/monaco-setup.js", () => ({}));

import type { DynamicRule } from "@mockme/shared";

import { DynamicRuleForm } from "../src/components/rule-editor/DynamicRuleForm.js";

const RULE: DynamicRule = {
  id: "11111111-1111-4111-8111-111111111111",
  environmentId: "22222222-2222-4222-8222-222222222222",
  name: "authToken",
  sourceTs: "return context.request.params.id;",
  version: 3,
  createdBy: "33333333-3333-4333-8333-333333333333",
  updatedBy: "33333333-3333-4333-8333-333333333333",
  createdAt: new Date(0).toISOString(),
  updatedAt: new Date(0).toISOString(),
};

describe("DynamicRuleForm", () => {
  it("creation mode: prefills the name from `initialName` and submits name+source", async () => {
    const onSubmit = vi.fn().mockResolvedValue({ ok: true });
    render(<DynamicRuleForm rule={null} initialName="currentUser" onSubmit={onSubmit} />);

    expect(screen.getByLabelText("Nome")).toHaveValue("currentUser");

    fireEvent.change(screen.getByLabelText(/Sorgente TypeScript/), {
      target: { value: "return context.request.body.username;" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Crea rule" }));

    expect(onSubmit).toHaveBeenCalledWith(
      "currentUser",
      "return context.request.body.username;",
    );
  });

  it("edit mode: prefills name and source from the existing rule", () => {
    render(<DynamicRuleForm rule={RULE} onSubmit={vi.fn()} />);
    expect(screen.getByLabelText("Nome")).toHaveValue("authToken");
    expect(screen.getByLabelText(/Sorgente TypeScript/)).toHaveValue(
      "return context.request.params.id;",
    );
    expect(screen.getByRole("button", { name: "Salva modifiche" })).toBeInTheDocument();
  });

  it("shows the server compile-gate diagnostics on a RULE_COMPILE_ERROR result", async () => {
    const onSubmit = vi.fn().mockResolvedValue({
      ok: false,
      kind: "compile",
      message: "Il sorgente non compila.",
      diagnostics: [{ message: "Cannot find name 'foo'.", line: 1, column: 8, code: 2304, category: "error" }],
    });
    render(<DynamicRuleForm rule={null} onSubmit={onSubmit} />);
    fireEvent.click(screen.getByRole("button", { name: "Crea rule" }));

    expect(await screen.findByText("Il sorgente non compila.")).toBeInTheDocument();
    expect(screen.getByText(/Cannot find name 'foo'/)).toBeInTheDocument();
  });

  it("shows a stale-version conflict banner with a reload action", async () => {
    const onReload = vi.fn().mockResolvedValue(undefined);
    const onSubmit = vi.fn().mockResolvedValue({
      ok: false,
      kind: "stale",
      currentVersion: 4,
      message: "La rule è stata modificata da qualcun altro.",
    });
    render(<DynamicRuleForm rule={RULE} onSubmit={onSubmit} onReload={onReload} />);
    fireEvent.click(screen.getByRole("button", { name: "Salva modifiche" }));

    expect(await screen.findByText(/è stata modificata da qualcun altro/)).toBeInTheDocument();
    expect(screen.getByText(/versione corrente: 4/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /ricarica/i }));
    expect(onReload).toHaveBeenCalled();
  });
});
