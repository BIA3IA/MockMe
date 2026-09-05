/**
 * Test di componente per `MonacoRuleEditor` (Milestone 8). Monaco reale
 * (canvas + web worker) non gira in jsdom: il modulo `@monaco-editor/react`
 * è sostituito da uno stand-in (`test/mocks/MonacoEditorMock.tsx`) con lo
 * stesso contratto `value`/`onChange`, e il bootstrap dei worker locali
 * (`src/lib/monaco-setup.ts`, side-effect-only) è azzerato: nessuno dei due
 * verifica il vero language service TypeScript di Monaco (autocomplete su
 * `request.*`, diagnostica di sintassi) — quella parte è coperta solo dalla
 * verifica **manuale** in browser richiesta esplicitamente da
 * docs/roadmap.md (Milestone 8, Verification).
 *
 * Quello che questo test verifica è il contratto del componente verso il
 * resto dell'app: valore controllato, propagazione di `onChange`.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("@monaco-editor/react", () => import("./mocks/MonacoEditorMock.js"));
vi.mock("../src/lib/monaco-setup.js", () => ({}));

import { MonacoRuleEditor } from "../src/components/rule-editor/monaco-rule-editor.js";

describe("MonacoRuleEditor", () => {
  it("renders the current value and reports edits via onChange", () => {
    const handleChange = vi.fn();
    render(<MonacoRuleEditor value="return 1;" onChange={handleChange} />);

    const field = screen.getByLabelText("Sorgente TypeScript della Dynamic Rule");
    expect(field).toHaveValue("return 1;");

    fireEvent.change(field, { target: { value: "return context.request.params.id;" } });
    expect(handleChange).toHaveBeenCalledWith("return context.request.params.id;");
  });

  it("is a controlled component: the displayed value follows the `value` prop, not local edits", () => {
    const { rerender } = render(<MonacoRuleEditor value="return 1;" onChange={() => {}} />);
    rerender(<MonacoRuleEditor value="return 2;" onChange={() => {}} />);
    expect(screen.getByLabelText("Sorgente TypeScript della Dynamic Rule")).toHaveValue(
      "return 2;",
    );
  });
});
