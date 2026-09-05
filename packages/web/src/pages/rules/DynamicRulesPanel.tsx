/**
 * UI minimale di gestione delle Dynamic Rule (Milestone 6): lista, creazione e
 * modifica con una semplice `<textarea>`, eliminazione, e visualizzazione della
 * diagnostica di compilazione restituita dal compile-gate server-side.
 *
 * Deliberatamente senza Monaco: l'editor completo con autocomplete e
 * diagnostica live arriva in M8 (docs/roadmap.md). Questo milestone dimostra il
 * **motore**, non l'esperienza di editing — la textarea basta a esercitare
 * l'intero percorso salvataggio → compile-gate → persistenza.
 */
import { useState, type FormEvent } from "react";
import type { DynamicRule, RuleDiagnostic } from "@mockme/shared";

import { useDynamicRules, type RuleMutationResult } from "./use-dynamic-rules.js";

const SOURCE_PLACEHOLDER = `// Il corpo di una funzione che riceve \`context\`.
// Esempio: return context.request.params.id;
return "valore";`;

function DiagnosticsList({ diagnostics }: { diagnostics: RuleDiagnostic[] }): JSX.Element {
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

interface RuleFormProps {
  /** Rule da modificare, oppure `null` per la creazione. */
  rule: DynamicRule | null;
  onSubmit: (name: string, sourceTs: string) => Promise<RuleMutationResult>;
  onCancel?: () => void;
  /** Ricarica lo stato dal server; usata per uscire da un conflitto di versione. */
  onReload?: () => Promise<void>;
}

function RuleForm({ rule, onSubmit, onCancel, onReload }: RuleFormProps): JSX.Element {
  const [name, setName] = useState(rule?.name ?? "");
  const [sourceTs, setSourceTs] = useState(rule?.sourceTs ?? "");
  const [failure, setFailure] = useState<RuleMutationResult | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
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
    <form onSubmit={(event) => void handleSubmit(event)}>
      <div>
        <label htmlFor={`rule-name-${rule?.id ?? "new"}`}>Nome</label>
        <input
          id={`rule-name-${rule?.id ?? "new"}`}
          value={name}
          onChange={(event) => setName(event.target.value)}
          placeholder="authToken"
        />
      </div>
      <div>
        <label htmlFor={`rule-source-${rule?.id ?? "new"}`}>Sorgente TypeScript</label>
        <textarea
          id={`rule-source-${rule?.id ?? "new"}`}
          value={sourceTs}
          onChange={(event) => setSourceTs(event.target.value)}
          placeholder={SOURCE_PLACEHOLDER}
          rows={8}
          spellCheck={false}
        />
      </div>

      {failure && !failure.ok && failure.kind === "compile" && (
        <div role="alert">
          <p>{failure.message}</p>
          <DiagnosticsList diagnostics={failure.diagnostics} />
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
            continuerebbe a inviare la `expectedVersion` ormai superata e ogni
            nuovo tentativo verrebbe rifiutato allo stesso modo. Ricaricare
            rimonta il form (è keyed su `id:version`) sui valori del server,
            stesso comportamento adottato per le Mock Route in M5.
          */}
          {onReload && (
            <button type="button" onClick={() => void onReload()} disabled={submitting}>
              Ricarica la versione corrente (scarta le mie modifiche)
            </button>
          )}
        </div>
      )}
      {failure && !failure.ok && failure.kind === "other" && <p role="alert">{failure.message}</p>}

      <button type="submit" disabled={submitting}>
        {rule ? "Salva modifiche" : "Crea rule"}
      </button>
      {onCancel && (
        <button type="button" onClick={onCancel} disabled={submitting}>
          Annulla
        </button>
      )}
    </form>
  );
}

export function DynamicRulesPanel(): JSX.Element {
  const { dynamicRules, loading, error, refresh, createRule, updateRule, deleteRule } =
    useDynamicRules();
  const [editingId, setEditingId] = useState<string | null>(null);
  const [listError, setListError] = useState<string | null>(null);

  const editingRule = dynamicRules.find((rule) => rule.id === editingId) ?? null;

  async function handleDelete(id: string): Promise<void> {
    setListError(null);
    const result = await deleteRule(id);
    if (!result.ok) {
      setListError(result.message);
      return;
    }
    if (editingId === id) setEditingId(null);
  }

  return (
    <section>
      <h2>Dynamic Rules</h2>
      <p>
        Il sorgente è il corpo di una funzione che riceve <code>context</code> (sono disponibili
        anche gli alias <code>request</code> e <code>timestamp</code>) e restituisce il valore che
        sostituirà il placeholder <code>{"{{nome}}"}</code> nel body di una risposta.
      </p>

      {loading && <p>Caricamento…</p>}
      {error && <p role="alert">{error}</p>}
      {listError && <p role="alert">{listError}</p>}

      <h3>Nuova rule</h3>
      <RuleForm rule={null} onSubmit={(name, sourceTs) => createRule({ name, sourceTs })} />

      <h3>Rule esistenti ({dynamicRules.length})</h3>
      {dynamicRules.length === 0 && !loading && <p>Nessuna dynamic rule definita.</p>}
      <ul>
        {dynamicRules.map((rule) => (
          <li key={rule.id}>
            <code>{`{{${rule.name}}}`}</code> <small>versione {rule.version}</small>
            <button
              type="button"
              onClick={() => setEditingId(editingId === rule.id ? null : rule.id)}
            >
              {editingId === rule.id ? "Chiudi" : "Modifica"}
            </button>
            <button type="button" onClick={() => void handleDelete(rule.id)}>
              Elimina
            </button>
            {editingId === rule.id && editingRule && (
              // `key` sulla coppia id:version: dopo un salvataggio riuscito (o
              // un reload che scopre una versione più recente) il form viene
              // rimontato sui valori del server, come per le Mock Route in M5.
              <RuleForm
                key={`${editingRule.id}:${editingRule.version}`}
                rule={editingRule}
                onSubmit={(name, sourceTs) =>
                  updateRule(editingRule.id, {
                    name,
                    sourceTs,
                    expectedVersion: editingRule.version,
                  })
                }
                onCancel={() => setEditingId(null)}
                onReload={refresh}
              />
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
