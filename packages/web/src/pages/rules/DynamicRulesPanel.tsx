/**
 * UI di gestione delle Dynamic Rule. A partire dal Milestone 6: lista,
 * creazione e modifica, eliminazione, e visualizzazione della diagnostica di
 * compilazione restituita dal compile-gate server-side.
 *
 * A partire dal Milestone 8 (docs/roadmap.md): il sorgente è editato con
 * Monaco (`DynamicRuleForm`, condiviso col tab "Dynamic Rules" del Route
 * Editor — vedi packages/web/src/components/rule-editor/DynamicRuleForm.tsx)
 * invece della `<textarea>` semplice di M6, e ogni rule mostra quali Mock
 * Route la referenziano nel proprio `response_body_template`
 * ("quali route usano questa rule", roadmap Milestone 8 task 4): uno scan
 * client-side on-demand sulle route già caricate, nessun indice
 * server-side — scelta esplicita per il volume atteso, vedi
 * packages/web/src/lib/rule-placeholders.ts.
 */
import { useState } from "react";
import type { DynamicRule, MockRoute } from "@mockme/shared";

import { DynamicRuleForm } from "../../components/rule-editor/DynamicRuleForm.js";
import { extractPlaceholderNames } from "../../lib/rule-placeholders.js";
import { useMockRoutes } from "../routes/use-mock-routes.js";
import { useDynamicRules } from "./use-dynamic-rules.js";

/** Route (di tutte, nessun filtro) che referenziano `{{ruleName}}` nel proprio body. */
function routesUsingRule(routes: MockRoute[], ruleName: string): MockRoute[] {
  return routes.filter((route) =>
    extractPlaceholderNames(route.responseBodyTemplate).includes(ruleName),
  );
}

function RuleUsage({ rule, routes }: { rule: DynamicRule; routes: MockRoute[] }): JSX.Element {
  const usedBy = routesUsingRule(routes, rule.name);
  if (usedBy.length === 0) {
    return <p>Nessuna route referenzia ancora {`{{${rule.name}}}`}.</p>;
  }
  return (
    <div>
      <p>Route che usano questa rule ({usedBy.length}):</p>
      <ul>
        {usedBy.map((route) => (
          <li key={route.id}>
            <code>
              {route.method} {route.path}
            </code>
            {route.name ? ` — ${route.name}` : ""}
          </li>
        ))}
      </ul>
    </div>
  );
}

export function DynamicRulesPanel(): JSX.Element {
  const { dynamicRules, loading, error, refresh, createRule, updateRule, deleteRule } =
    useDynamicRules();
  // Nessun filtro: serve l'intero insieme di route per lo scan "quali route
  // usano questa rule" qui sotto, non solo il sottoinsieme che la dashboard
  // sta mostrando in un dato momento.
  const { mockRoutes } = useMockRoutes();
  const [editingId, setEditingId] = useState<string | null>(null);
  const [showUsageId, setShowUsageId] = useState<string | null>(null);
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
        L&apos;autocomplete e la diagnostica dell&apos;editor sono forniti dal language service
        TypeScript integrato in Monaco (nessuna chiamata di rete): il vero controllo che decide se
        una rule può essere salvata resta il compile-gate del server.
      </p>

      {loading && <p>Caricamento…</p>}
      {error && <p role="alert">{error}</p>}
      {listError && <p role="alert">{listError}</p>}

      <h3>Nuova rule</h3>
      <DynamicRuleForm rule={null} onSubmit={(name, sourceTs) => createRule({ name, sourceTs })} />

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
            <button
              type="button"
              onClick={() => setShowUsageId(showUsageId === rule.id ? null : rule.id)}
            >
              {showUsageId === rule.id ? "Nascondi utilizzo" : "Chi usa questa rule?"}
            </button>
            {showUsageId === rule.id && <RuleUsage rule={rule} routes={mockRoutes} />}
            {editingId === rule.id && editingRule && (
              // `key` sulla coppia id:version: dopo un salvataggio riuscito (o
              // un reload che scopre una versione più recente) il form viene
              // rimontato sui valori del server, come per le Mock Route in M5.
              <DynamicRuleForm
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
