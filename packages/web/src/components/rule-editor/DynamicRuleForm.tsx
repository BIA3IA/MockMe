/**
 * Form di creazione/modifica di una Dynamic Rule: nome + sorgente TypeScript
 * editato con Monaco (`MonacoRuleEditor`, Milestone 8). Estratto da
 * `DynamicRulesPanel` (Milestone 6, dove il sorgente era una `<textarea>`
 * semplice) perché ora è riusato in due punti distinti:
 * - `packages/web/src/pages/rules/DynamicRulesPanel.tsx` (gestione diretta
 *   delle rule);
 * - il tab "Dynamic Rules" del Route Editor
 *   (`packages/web/src/pages/routes/editor/DynamicRulesTab.tsx`), per
 *   creare/modificare senza lasciare l'editor della route.
 *
 * La diagnostica di compilazione mostrata qui sotto ("Errori di
 * compilazione") è quella del **compile-gate server-side**
 * (`RULE_COMPILE_ERROR`, restituita da `POST/PATCH /api/dynamic-rules`), non
 * quella di Monaco: sono due cose distinte e non vanno confuse (vedi il
 * commento in `monaco-rule-editor.tsx`).
 *
 * Deliberatamente **senza** un proprio elemento `<form>`: il tab "Dynamic
 * Rules" del Route Editor incorpora questo componente dentro il `<form>`
 * esterno dell'editor di route (`RouteEditor.tsx`), e l'HTML non permette
 * `<form>` annidati (React lo segnala a runtime con
 * `validateDOMNesting(...): <form> cannot appear as a descendant of
 * <form>`, osservato durante lo sviluppo). Il salvataggio è quindi un
 * `onClick` diretto sul bottone "Crea rule"/"Salva modifiche", non un
 * evento `submit`.
 */
import { useState } from "react";
import type { DynamicRule, RuleDiagnostic } from "@mockme/shared";

import type { RuleMutationResult } from "../../pages/rules/use-dynamic-rules.js";
import { MonacoRuleEditor } from "./monaco-rule-editor.js";

const SOURCE_PLACEHOLDER = `// Il corpo di una funzione che riceve \`context\`.
// Esempio: return context.request.params.id;
return "valore";`;

function CompileDiagnosticsList({ diagnostics }: { diagnostics: RuleDiagnostic[] }): JSX.Element {
  return (
    <ul>
      {diagnostics.map((diagnostic, index) => (
        <li key={`${diagnostic.line}:${diagnostic.column}:${diagnostic.code}:${index}`}>
          Riga {diagnostic.line}, colonna {diagnostic.column}: {diagnostic.message}
        </li>
      ))}
    </ul>
  );
}

export interface DynamicRuleFormProps {
  /** Rule da modificare, oppure `null` per la creazione. */
  rule: DynamicRule | null;
  /**
   * Precompila il campo nome in modalità creazione (`rule === null`), es.
   * quando il tab "Dynamic Rules" del Route Editor propone di creare la rule
   * che un placeholder del body referenzia ma che non esiste ancora.
   * Ignorato in modalità modifica.
   */
  initialName?: string;
  onSubmit: (name: string, sourceTs: string) => Promise<RuleMutationResult>;
  onCancel?: () => void;
  /** Ricarica lo stato dal server; usata per uscire da un conflitto di versione. */
  onReload?: () => Promise<void>;
}

export function DynamicRuleForm({
  rule,
  initialName,
  onSubmit,
  onCancel,
  onReload,
}: DynamicRuleFormProps): JSX.Element {
  const [name, setName] = useState(rule?.name ?? initialName ?? "");
  const [sourceTs, setSourceTs] = useState(rule?.sourceTs ?? "");
  const [failure, setFailure] = useState<RuleMutationResult | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const idSuffix = rule?.id ?? "new";

  async function handleSubmit(): Promise<void> {
    setFailure(null);
    setSubmitting(true);
    try {
      const result = await onSubmit(name.trim(), sourceTs);
      if (!result.ok) {
        setFailure(result);
        return;
      }
      if (!rule) {
        setName("");
        setSourceTs("");
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div>
      <div>
        <label htmlFor={`rule-name-${idSuffix}`}>Nome</label>
        <input
          id={`rule-name-${idSuffix}`}
          value={name}
          onChange={(event) => setName(event.target.value)}
          placeholder="authToken"
        />
      </div>
      <div>
        <label htmlFor={`rule-source-${idSuffix}`}>Sorgente TypeScript</label>
        {/*
          A differenza di una `<textarea placeholder="…">`, Monaco non ha un
          vero placeholder che sparisce al primo carattere digitato: un
          esempio iniettato nel `value` diventerebbe codice reale e
          verrebbe salvato se l'utente non lo tocca. L'esempio resta quindi
          un testo statico sopra l'editor, non dentro.
        */}
        <p id={`rule-source-hint-${idSuffix}`}>
          <small>{SOURCE_PLACEHOLDER}</small>
        </p>
        <MonacoRuleEditor
          value={sourceTs}
          onChange={(value) => setSourceTs(value)}
          ariaLabel={`Sorgente TypeScript della rule ${name || "nuova"}`}
        />
      </div>

      {failure && !failure.ok && failure.kind === "compile" && (
        <div role="alert">
          <p>{failure.message}</p>
          <CompileDiagnosticsList diagnostics={failure.diagnostics} />
        </div>
      )}
      {failure && !failure.ok && failure.kind === "stale" && (
        <div role="alert">
          <p>
            {failure.message}
            {failure.currentVersion !== null && ` (versione corrente: ${failure.currentVersion})`}
          </p>
          {/*
            Senza questa azione il conflitto sarebbe senza uscita: il form
            continuerebbe a inviare la `expectedVersion` ormai superata.
            Ricaricare rimonta il form (è keyed su `id:version` dal
            chiamante) sui valori del server, stesso comportamento adottato
            per le Mock Route in M5.
          */}
          {onReload && (
            <button type="button" onClick={() => void onReload()} disabled={submitting}>
              Ricarica la versione corrente (scarta le mie modifiche)
            </button>
          )}
        </div>
      )}
      {failure && !failure.ok && failure.kind === "other" && <p role="alert">{failure.message}</p>}

      <button type="button" onClick={() => void handleSubmit()} disabled={submitting}>
        {rule ? "Salva modifiche" : "Crea rule"}
      </button>
      {onCancel && (
        <button type="button" onClick={onCancel} disabled={submitting}>
          Annulla
        </button>
      )}
    </div>
  );
}
