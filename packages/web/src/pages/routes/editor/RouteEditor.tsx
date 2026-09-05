/**
 * Route Editor completo (Milestone 8, docs/roadmap.md): sostituisce il form
 * minimale di M3/M4 (`MockRouteForm`, rimosso in questo milestone) con un
 * layout a tab — General / Response / Dynamic Rules / Test — tutti montati
 * contemporaneamente (nascosti con `hidden`, non smontati) così che passare
 * da una scheda all'altra non perda le modifiche non salvate nelle altre.
 *
 * Un solo `<form>` avvolge tutte le schede: il salvataggio (e la
 * validazione client-side con lo schema Zod condiviso,
 * `createMockRouteRequestSchema` da `@mockme/shared` — stessa unica fonte di
 * verità usata dal server) resta un'unica azione indipendente dalla scheda
 * attiva, esattamente come nel form minimale che sostituisce.
 *
 * Il tab "Test" (`TestTab`, Milestone 9) esegue la route **salvata** riusando
 * in-process la stessa pipeline del Mock Gateway e ne mostra status, header e
 * body — o l'errore della Dynamic Rule coinvolta. In creazione (nessun id
 * ancora) la scheda lo spiega invece di offrire controlli inerti.
 */
import { useState, type FormEvent } from "react";
import {
  createMockRouteRequestSchema,
  type CreateMockRouteRequest,
  type DynamicRule,
  type Group,
  type HttpMethod,
  type MockRoute,
  type Tag,
} from "@mockme/shared";

import { useDynamicRules } from "../../rules/use-dynamic-rules.js";
import { DynamicRulesTab } from "./DynamicRulesTab.js";
import { GeneralTab, type GeneralTabValues } from "./GeneralTab.js";
import { ResponseTab, type HeaderPair } from "./ResponseTab.js";
import { TestTab } from "./TestTab.js";

export interface RouteEditorProps {
  groups: Group[];
  tags: Tag[];
  /** Presente in modalità modifica: precompila l'editor con la route esistente. */
  initialValue?: MockRoute;
  onSubmit: (
    input: CreateMockRouteRequest,
  ) => Promise<{ ok: true } | { ok: false; message: string }>;
  onCancel?: () => void;
}

type TabId = "general" | "response" | "rules" | "test";

const TABS: { id: TabId; label: string }[] = [
  { id: "general", label: "General" },
  { id: "response", label: "Response" },
  { id: "rules", label: "Dynamic Rules" },
  { id: "test", label: "Test" },
];

function headersToPairs(headers: Record<string, string>): HeaderPair[] {
  return Object.entries(headers).map(([key, value], index) => ({
    id: `initial-header-${index}`,
    key,
    value,
  }));
}

function pairsToHeaders(pairs: HeaderPair[]): Record<string, string> {
  const result: Record<string, string> = {};
  for (const pair of pairs) {
    const key = pair.key.trim();
    if (key === "") continue;
    result[key] = pair.value;
  }
  return result;
}

export function RouteEditor({
  groups,
  tags,
  initialValue,
  onSubmit,
  onCancel,
}: RouteEditorProps): JSX.Element {
  const [activeTab, setActiveTab] = useState<TabId>("general");

  const [method, setMethod] = useState<HttpMethod>(initialValue?.method ?? "GET");
  const [path, setPath] = useState(initialValue?.path ?? "");
  const [name, setName] = useState(initialValue?.name ?? "");
  const [groupId, setGroupId] = useState(initialValue?.groupId ?? "");
  const [tagIds, setTagIds] = useState<string[]>(initialValue?.tagIds ?? []);
  const [enabled, setEnabled] = useState(initialValue?.enabled ?? true);

  const [statusCode, setStatusCode] = useState(String(initialValue?.statusCode ?? 200));
  const [headerPairs, setHeaderPairs] = useState<HeaderPair[]>(
    headersToPairs(initialValue?.responseHeaders ?? {}),
  );
  const [bodyText, setBodyText] = useState(
    initialValue?.responseBodyTemplate !== undefined && initialValue?.responseBodyTemplate !== null
      ? JSON.stringify(initialValue.responseBodyTemplate, null, 2)
      : "",
  );

  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // Le Dynamic Rule sono uno stato indipendente da questo editor (nessuna
  // cache condivisa con `DynamicRulesPanel`, coerente con l'assenza di un
  // layer di data fetching condiviso nel resto dell'app — vedi
  // use-mock-routes.ts/use-dynamic-rules.ts, M3/M6): il tab "Dynamic Rules"
  // qui sotto ha bisogno di leggere/creare/modificare rule indipendentemente
  // da quale altra superficie della UI sia montata.
  const {
    dynamicRules,
    refresh: refreshRules,
    createRule,
    updateRule,
  } = useDynamicRules();

  function handleGeneralChange<K extends keyof GeneralTabValues>(
    field: K,
    value: GeneralTabValues[K],
  ): void {
    switch (field) {
      case "method":
        setMethod(value as HttpMethod);
        break;
      case "path":
        setPath(value as string);
        break;
      case "name":
        setName(value as string);
        break;
      case "groupId":
        setGroupId(value as string);
        break;
      case "tagIds":
        setTagIds(value as string[]);
        break;
      case "enabled":
        setEnabled(value as boolean);
        break;
    }
  }

  async function handleUpdateRule(
    rule: DynamicRule,
    ruleName: string,
    sourceTs: string,
  ): ReturnType<typeof updateRule> {
    return updateRule(rule.id, { name: ruleName, sourceTs, expectedVersion: rule.version });
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setError(null);

    const responseHeaders = pairsToHeaders(headerPairs);

    let parsedBody: unknown;
    if (bodyText.trim() !== "") {
      try {
        parsedBody = JSON.parse(bodyText);
      } catch {
        setError(
          "Il body deve essere un JSON valido (lascia vuoto per nessun body, es. per un 204). Controlla il tab Response.",
        );
        setActiveTab("response");
        return;
      }
    }

    const candidate = {
      method,
      path,
      name: name.trim() === "" ? undefined : name,
      statusCode: Number(statusCode),
      responseHeaders,
      responseBodyTemplate: parsedBody,
      enabled,
      groupId: groupId === "" ? null : groupId,
      tagIds,
    };

    const result = createMockRouteRequestSchema.safeParse(candidate);
    if (!result.success) {
      setError(result.error.issues[0]?.message ?? "Dati non validi.");
      setActiveTab("general");
      return;
    }

    setSubmitting(true);
    try {
      const outcome = await onSubmit(result.data);
      if (!outcome.ok) {
        setError(outcome.message);
      }
    } finally {
      setSubmitting(false);
    }
  }

  const idPrefix = initialValue ? `route-editor-${initialValue.id}` : "route-editor-new";

  return (
    <form onSubmit={(event) => void handleSubmit(event)}>
      <h2>{initialValue ? "Modifica Mock Route" : "Nuova Mock Route"}</h2>

      <div role="tablist" aria-label="Sezioni dell'editor di route">
        {TABS.map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            id={`${idPrefix}-tab-${tab.id}`}
            aria-selected={activeTab === tab.id}
            aria-controls={`${idPrefix}-panel-${tab.id}`}
            onClick={() => setActiveTab(tab.id)}
          >
            {tab.label}
          </button>
        ))}
      </div>

      <div hidden={activeTab !== "general"}>
        <GeneralTab
          idPrefix={idPrefix}
          values={{ method, path, name, groupId, tagIds, enabled }}
          groups={groups}
          tags={tags}
          onChange={handleGeneralChange}
        />
      </div>

      <div hidden={activeTab !== "response"}>
        <ResponseTab
          idPrefix={idPrefix}
          statusCode={statusCode}
          onStatusCodeChange={setStatusCode}
          headerPairs={headerPairs}
          onHeaderPairsChange={setHeaderPairs}
          bodyText={bodyText}
          onBodyTextChange={setBodyText}
        />
      </div>

      <div hidden={activeTab !== "rules"}>
        <DynamicRulesTab
          idPrefix={idPrefix}
          bodyText={bodyText}
          dynamicRules={dynamicRules}
          onCreateRule={(ruleName, sourceTs) => createRule({ name: ruleName, sourceTs })}
          onUpdateRule={handleUpdateRule}
          onReloadRules={refreshRules}
        />
      </div>

      <div hidden={activeTab !== "test"}>
        {/*
          Il Tester (M9) ha bisogno di una route **salvata**: `initialValue` è
          assente in creazione e il tab lo spiega invece di offrire controlli
          che non potrebbero funzionare. `path` corrente passato per segnalare
          quando l'editor diverge dalla versione che verrà davvero eseguita.
        */}
        <TestTab idPrefix={idPrefix} route={initialValue} currentPath={path} />
      </div>

      <button type="submit" disabled={submitting}>
        {submitting ? "Salvataggio in corso…" : initialValue ? "Salva modifiche" : "Crea Mock Route"}
      </button>
      {onCancel && (
        <button type="button" onClick={onCancel} disabled={submitting}>
          Annulla
        </button>
      )}
      {error && <p role="alert">{error}</p>}
    </form>
  );
}
