/**
 * Bootstrap locale di Monaco per Vite (Milestone 8).
 *
 * Bundla `monaco-editor` dal pacchetto npm invece di scaricarlo da CDN a
 * runtime (comportamento di default di `@monaco-editor/react`): coerente con
 * `monaco-editor` elencato come dipendenza esplicita in
 * docs/technical-spec.md, "External dependencies", e necessario perché il
 * Mock Gateway/dashboard sono pensati per un deployment interno che non deve
 * dipendere da un CDN pubblico raggiungibile a runtime.
 *
 * Solo i worker realmente usati sono registrati: l'unico linguaggio
 * richiesto dall'editor delle Dynamic Rules è TypeScript (M8), quindi non
 * serve registrare i worker di JSON/CSS/HTML che @monaco-editor/react
 * caricherebbe per altri linguaggi.
 *
 * Importato una sola volta per side-effect (moduli ES sono cache singleton)
 * da `components/rule-editor/monaco-rule-editor.tsx`, prima che qualunque
 * `<Editor>` monti.
 *
 * **Gotcha verificato manualmente in browser** (non nella documentazione
 * Context7, che descrive solo il `monaco` globale caricato via AMD/CDN
 * classico): con `monaco-editor` importato come pacchetto npm ESM
 * (`import * as monaco from "monaco-editor"`, mappato da `package.json`
 * campo "exports" su `esm/vs/index.js`), l'API TypeScript **non** vive sotto
 * `monaco.languages.typescript` (quel percorso esiste solo con l'oggetto
 * `monaco` globale classico, quello che la documentazione di
 * `@monaco-editor/react`/Monaco mostra quasi ovunque) — vive invece sotto
 * `monaco.typescript` a livello radice (`monaco.typescript.typescriptDefaults`).
 * Usare il percorso "classico" con questo bundling produce
 * `TypeError: Cannot read properties of undefined (reading
 * 'typescriptDefaults')` al primo mount di un `<Editor>` (osservato
 * causando un crash dell'intera dashboard, non solo dell'editor, perché
 * React 18 smonta l'intero albero su un errore di rendering non catturato).
 * Configurato qui, una sola volta, con l'import tipizzato correttamente dal
 * pacchetto `monaco-editor` stesso (che dichiara `typescript` come export
 * radice) — non nel `beforeMount` dell'`<Editor>`, il cui parametro `Monaco`
 * (tipo esposto da `@monaco-editor/react`) è tipizzato solo su
 * `monaco-editor/esm/vs/editor/editor.api`, che non include `typescript`.
 */
import { loader } from "@monaco-editor/react";
import * as monaco from "monaco-editor";
// Nota: il subpath **non** include `esm/vs/` — la "exports" map di
// `monaco-editor` mappa `monaco-editor/<X>` su `./esm/vs/<X>.js`
// (`package.json`, campo "exports": `"./*": "./esm/vs/*.js"`); un import con
// il prefisso `esm/vs/` duplicato non risolve (verificato: fallisce la build
// Rollup con "Failed to resolve import").
import editorWorker from "monaco-editor/editor/editor.worker?worker";
import tsWorker from "monaco-editor/language/typescript/ts.worker?worker";
import { MOCK_RULE_CONTEXT_DECLARATIONS } from "@mockme/shared";

self.MonacoEnvironment = {
  getWorker(_workerId: string, label: string) {
    if (label === "typescript" || label === "javascript") return new tsWorker();
    return new editorWorker();
  },
};

loader.config({ monaco });

// Configurazione del language service TypeScript (Milestone 8): globale a
// tutti i model Monaco della pagina (`typescriptDefaults` non è per-editor),
// quindi va fatta una sola volta qui, non ripetuta per ogni
// `MonacoRuleEditor` montato.
monaco.typescript.typescriptDefaults.setCompilerOptions({
  target: monaco.typescript.ScriptTarget.ESNext,
  allowNonTsExtensions: true,
  noEmit: true,
  strict: true,
  // Nessun lib DOM: la sandbox delle rule (M6) non espone fetch/console/
  // timer, e non devono farlo autocomplete/diagnostica di Monaco (sarebbe un
  // suggerimento fuorviante rispetto a ciò che la rule può davvero usare a
  // runtime).
  lib: ["es2022"],
  typeRoots: [],
});
monaco.typescript.typescriptDefaults.setDiagnosticsOptions({
  noSemanticValidation: false,
  noSyntaxValidation: false,
});
monaco.typescript.typescriptDefaults.addExtraLib(
  MOCK_RULE_CONTEXT_DECLARATIONS,
  "ts:mockme/rule-context.d.ts",
);

/**
 * **Secondo bug verificato manualmente in browser** (non rilevabile dai test
 * Vitest, che sostituiscono Monaco con uno stand-in — vedi
 * `test/mocks/MonacoEditorMock.tsx`): `MOCK_RULE_CONTEXT_DECLARATIONS`
 * dichiara solo le *interfacce* `MockRuleContext`/`MockRuleRequestContext`,
 * non le variabili `context`/`request`/`timestamp` stesse. Lato server,
 * quelle diventano identificatori validi perché `rule-executor.ts`
 * (`buildRuleFunctionSource`) avvolge il sorgente utente dentro
 * `function __mockRule(context: MockRuleContext, request:
 * MockRuleRequestContext, timestamp: string) { <sorgente utente> }` prima di
 * compilarlo — sono parametri di funzione, non globali. Monaco non applica
 * quel wrapper al testo del model (l'utente vede/edita solo il corpo, non la
 * riga di funzione generata), quindi senza questo passo `request.` non
 * autocompleta affatto: digitare `request.` in Monaco produceva solo
 * suggerimenti di completamento-parola generici ("request", "return", …),
 * non i membri di `MockRuleRequestContext`.
 *
 * Fix: dichiarare `context`/`request`/`timestamp` come `declare const`
 * ambientali, **solo per l'editor**, in una extra lib separata da
 * `MOCK_RULE_CONTEXT_DECLARATIONS`. Deliberatamente **non** aggiunta al
 * testo condiviso in `@mockme/shared`: quel testo è iniettato anche nel
 * compile-gate server-side, che già dichiara `context`/`request`/`timestamp`
 * come parametri della funzione wrapper — un `declare const` con lo stesso
 * nome lì causerebbe un errore di doppia dichiarazione nella validazione
 * reale. Per l'autocomplete/diagnostica lato editor (puro ausilio UX, mai il
 * gate reale) la differenza `const` vs parametro di funzione è irrilevante:
 * il language service espone comunque i membri corretti.
 */
monaco.typescript.typescriptDefaults.addExtraLib(
  `
declare const context: MockRuleContext;
declare const request: MockRuleRequestContext;
declare const timestamp: string;
`,
  "ts:mockme/rule-editor-globals.d.ts",
);
