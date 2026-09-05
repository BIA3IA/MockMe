/**
 * Tab "Dynamic Rules" del Route Editor (Milestone 8, docs/roadmap.md):
 * selezione/creazione delle Dynamic Rule referenziate dal body configurato
 * nel tab "Response" (stesso `bodyText`, non uno stato separato — un
 * placeholder `{{nome}}` scritto lì deve comparire qui senza dover
 * salvare prima la route).
 *
 * I nomi referenziati sono individuati con uno scan lessicale client-side
 * (`extractPlaceholderNames`, packages/web/src/lib/rule-placeholders.ts),
 * non con la vera risoluzione (quella resta lato Gateway, M7): questo tab
 * serve solo a capire, prima di salvare, quali rule esistono già e quali
 * vanno create.
 *
 * L'editor del sorgente (`DynamicRuleForm`) è lo stesso Monaco-based
 * component riusato da `DynamicRulesPanel` — nessuna duplicazione della
 * logica di compile-gate/conflitto di versione.
 */
import { useState } from "react";
import type { DynamicRule } from "@mockme/shared";

import { DynamicRuleForm } from "../../../components/rule-editor/DynamicRuleForm.js";
import { extractPlaceholderNames } from "../../../lib/rule-placeholders.js";
import type { RuleMutationResult } from "../../rules/use-dynamic-rules.js";

export interface DynamicRulesTabProps {
  idPrefix: string;
  /** Testo grezzo del body dal tab Response: lo scan lavora sul testo, JSON valido o no. */
  bodyText: string;
  dynamicRules: DynamicRule[];
  onCreateRule: (name: string, sourceTs: string) => Promise<RuleMutationResult>;
  onUpdateRule: (
    rule: DynamicRule,
    name: string,
    sourceTs: string,
  ) => Promise<RuleMutationResult>;
  onReloadRules: () => Promise<void>;
}

export function DynamicRulesTab({
  idPrefix,
  bodyText,
  dynamicRules,
  onCreateRule,
  onUpdateRule,
  onReloadRules,
}: DynamicRulesTabProps): JSX.Element {
  // Riga (identificata per nome referenziato) il cui form di modifica/
  // creazione è aperto nella sezione "referenziate da questo body".
  const [openReferencedRow, setOpenReferencedRow] = useState<string | null>(null);
  // Riga (identificata per id rule) aperta nella sezione "tutte le rule
  // disponibili": stato separato, i due elenchi possono mostrare la stessa
  // rule ma non devono aprirsi/chiudersi insieme per coincidenza di chiave.
  const [openAllRulesId, setOpenAllRulesId] = useState<string | null>(null);
  const [showCreateNew, setShowCreateNew] = useState(false);

  const referencedNames = extractPlaceholderNames(bodyText);
  const byName = new Map(dynamicRules.map((rule) => [rule.name, rule]));

  return (
    <div role="tabpanel" id={`${idPrefix}-panel-rules`} aria-labelledby={`${idPrefix}-tab-rules`}>
      <h3>Rule referenziate dal body di questa route</h3>
      {referencedNames.length === 0 && (
        <p>
          Nessun placeholder <code>{"{{nome}}"}</code> trovato nel body configurato nel tab
          Response.
        </p>
      )}
      {referencedNames.length > 0 && (
        <ul>
          {referencedNames.map((refName) => {
            const rule = byName.get(refName);
            const rowOpen = openReferencedRow === refName;
            return (
              <li key={refName}>
                <code>{`{{${refName}}}`}</code>{" "}
                {rule ? (
                  <>
                    <span>definita (versione {rule.version})</span>{" "}
                    <button
                      type="button"
                      onClick={() => setOpenReferencedRow(rowOpen ? null : refName)}
                    >
                      {rowOpen ? "Chiudi" : "Modifica"}
                    </button>
                  </>
                ) : (
                  <>
                    <span role="alert">non ancora definita</span>{" "}
                    <button
                      type="button"
                      onClick={() => setOpenReferencedRow(rowOpen ? null : refName)}
                    >
                      {rowOpen ? "Chiudi" : "Crea"}
                    </button>
                  </>
                )}
                {rowOpen && rule && (
                  <DynamicRuleForm
                    key={`${rule.id}:${rule.version}`}
                    rule={rule}
                    onSubmit={(name, sourceTs) => onUpdateRule(rule, name, sourceTs)}
                    onCancel={() => setOpenReferencedRow(null)}
                    onReload={onReloadRules}
                  />
                )}
                {rowOpen && !rule && (
                  <DynamicRuleForm
                    rule={null}
                    initialName={refName}
                    onSubmit={(name, sourceTs) => onCreateRule(name, sourceTs)}
                    onCancel={() => setOpenReferencedRow(null)}
                  />
                )}
              </li>
            );
          })}
        </ul>
      )}

      <h3>Tutte le Dynamic Rule disponibili ({dynamicRules.length})</h3>
      {dynamicRules.length === 0 && <p>Nessuna dynamic rule definita in questo environment.</p>}
      {dynamicRules.length > 0 && (
        <ul>
          {dynamicRules.map((rule) => {
            const rowOpen = openAllRulesId === rule.id;
            return (
              <li key={rule.id}>
                <code>{`{{${rule.name}}}`}</code> <small>versione {rule.version}</small>{" "}
                <button type="button" onClick={() => setOpenAllRulesId(rowOpen ? null : rule.id)}>
                  {rowOpen ? "Chiudi" : "Modifica"}
                </button>
                {rowOpen && (
                  <DynamicRuleForm
                    key={`${rule.id}:${rule.version}`}
                    rule={rule}
                    onSubmit={(name, sourceTs) => onUpdateRule(rule, name, sourceTs)}
                    onCancel={() => setOpenAllRulesId(null)}
                    onReload={onReloadRules}
                  />
                )}
              </li>
            );
          })}
        </ul>
      )}

      <button type="button" onClick={() => setShowCreateNew((current) => !current)}>
        {showCreateNew ? "Chiudi" : "Crea una nuova rule"}
      </button>
      {showCreateNew && (
        <DynamicRuleForm
          rule={null}
          onSubmit={(name, sourceTs) => onCreateRule(name, sourceTs)}
          onCancel={() => setShowCreateNew(false)}
        />
      )}
    </div>
  );
}
