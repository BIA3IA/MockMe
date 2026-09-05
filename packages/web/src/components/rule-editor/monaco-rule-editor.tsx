/**
 * Editor Monaco per il sorgente TypeScript di una Dynamic Rule (Milestone 8,
 * docs/roadmap.md). Riusato sia da `DynamicRuleForm` (usato dalla
 * `DynamicRulesPanel`, M6, sia dal tab "Dynamic Rules" del Route Editor, M8)
 * — un solo posto che sa come configurare Monaco per questo scopo.
 *
 * Autocomplete su `request.body/params/query/headers` e su `context`/
 * `timestamp` è fornito dal language service TypeScript integrato in Monaco
 * via `monaco.languages.typescript.typescriptDefaults.addExtraLib(...)`, che
 * carica `MOCK_RULE_CONTEXT_DECLARATIONS` da `@mockme/shared` — lo stesso
 * testo `.d.ts` che il compile-gate server-side (M6,
 * `packages/api/src/runtime/rule-executor.ts`) inietta per validare il
 * sorgente al salvataggio (vedi il commento su `MOCK_RULE_CONTEXT_DECLARATIONS`
 * in `packages/shared/src/rule-context.ts` sul perché le due cose vanno
 * mantenute insieme).
 *
 * ATTENZIONE (dichiarata esplicitamente, come richiesto da docs/roadmap.md,
 * Milestone 8, task 3): la diagnostica mostrata qui è generata dal language
 * service TypeScript **integrato in Monaco**, interamente client-side,
 * **nessuna chiamata di rete** parte da questo componente. È un aiuto UX per
 * individuare un errore prima ancora di premere "salva" — non è, e non deve
 * mai diventare, il gate di validazione reale: quello resta
 * `validateRuleSource` lato server (M6), l'unica barriera che decide se una
 * rule può essere salvata. Questo componente non lo duplica né lo bypassa:
 * non blocca mai la submit di un form sulla base della propria diagnostica.
 */
import { useCallback, useId, useState } from "react";
import Editor, { type OnValidate } from "@monaco-editor/react";

// Side-effect: registra i worker locali, configura il loader di
// @monaco-editor/react per usare `monaco-editor` bundlato da Vite invece del
// CDN pubblico di default, e configura una sola volta (per l'intera pagina)
// il language service TypeScript — compiler options e `addExtraLib` per
// l'autocomplete su `request.*`/`context`/`timestamp`. Vedi
// packages/web/src/lib/monaco-setup.ts, incluso il commento sul perché
// questa configurazione non può vivere in un `beforeMount` qui sotto: il
// tipo `Monaco` esposto da `@monaco-editor/react` non espone
// `.typescript`, e il percorso "classico" `monaco.languages.typescript`
// non esiste con `monaco-editor` bundlato come pacchetto npm ESM (verificato
// manualmente in browser: produceva un crash dell'intera dashboard al primo
// mount di un editor).
import "../../lib/monaco-setup.js";

type EditorMarker = Parameters<OnValidate>[0][number];

export interface MonacoRuleEditorProps {
  value: string;
  onChange: (value: string) => void;
  /** Callback opzionale: diagnostica corrente (solo UX, vedi sopra). */
  onDiagnosticsChange?: (markers: EditorMarker[]) => void;
  ariaLabel?: string;
  height?: string | number;
}

export function MonacoRuleEditor({
  value,
  onChange,
  onDiagnosticsChange,
  ariaLabel = "Sorgente TypeScript della Dynamic Rule",
  height = 240,
}: MonacoRuleEditorProps): JSX.Element {
  const reactId = useId().replace(/[^a-zA-Z0-9-]/g, "");
  const [diagnostics, setDiagnostics] = useState<EditorMarker[]>([]);

  const handleValidate = useCallback<OnValidate>(
    (markers) => {
      setDiagnostics(markers);
      onDiagnosticsChange?.(markers);
    },
    [onDiagnosticsChange],
  );

  return (
    <div>
      <div data-testid={`monaco-rule-editor-${reactId}`} style={{ border: "1px solid #ccc" }}>
        <Editor
          height={height}
          defaultLanguage="typescript"
          path={`rule-${reactId}.ts`}
          value={value}
          onChange={(next) => onChange(next ?? "")}
          onValidate={handleValidate}
          options={{
            // `ariaLabel` è l'unico posto corretto per esporre un nome
            // accessibile: è l'opzione che Monaco applica alla `<textarea>`
            // nascosta che usa realmente per catturare l'input, non un
            // `aria-label` su un `<div>` wrapper esterno (che duplicherebbe
            // il nome accessibile e confonderebbe `getByLabelText`).
            ariaLabel,
            minimap: { enabled: false },
            fontSize: 13,
            scrollBeyondLastLine: false,
            automaticLayout: true,
            tabSize: 2,
          }}
        />
      </div>
      {/*
        Elenco testuale della diagnostica, oltre alle sottolineature inline
        di Monaco: rende l'errore leggibile senza dover interpretare
        posizione/colore nell'editor, ed è ciò su cui si appoggiano i test di
        componente (Monaco reale non gira in jsdom, vedi
        packages/web/test/mocks/MonacoEditorMock.tsx).
      */}
      {diagnostics.length > 0 && (
        <ul aria-label="Diagnostica TypeScript (solo editor, non è il compile-gate)">
          {diagnostics.map((marker, index) => (
            <li key={`${marker.startLineNumber}:${marker.startColumn}:${index}`}>
              Riga {marker.startLineNumber}, colonna {marker.startColumn}: {marker.message}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
