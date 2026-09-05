/**
 * Sostituto di test per `@monaco-editor/react` (Milestone 8).
 *
 * Monaco reale monta un editor basato su canvas e web worker, che jsdom non
 * supporta: montarlo davvero nei test di componente sarebbe lento, fragile
 * e non aggiungerebbe garanzie oltre a quelle già coperte dalla
 * verifica **manuale** in browser richiesta esplicitamente da
 * docs/roadmap.md (Milestone 8, Verification: "verifica manuale
 * dell'autocomplete/diagnostica Monaco in browser").
 *
 * Questo stand-in espone lo stesso contratto `value`/`onChange` di
 * `<Editor>` con una `<textarea>`, sufficiente per esercitare il resto della
 * UI (RuleForm, tab Dynamic Rules) senza dipendere dal language service TS
 * reale. `onValidate`/`onMount`/`beforeMount` sono no-op: nessun test qui
 * dentro asserisce diagnostica Monaco reale (quella parte resta verificata
 * solo manualmente).
 */
import type { EditorProps } from "@monaco-editor/react";

export default function MockMonacoEditor({
  value,
  defaultValue,
  onChange,
  options,
}: EditorProps): JSX.Element {
  return (
    <textarea
      aria-label={options?.ariaLabel ?? "Sorgente TypeScript della Dynamic Rule"}
      value={value ?? defaultValue ?? ""}
      onChange={(event) => onChange?.(event.target.value, {} as never)}
    />
  );
}
