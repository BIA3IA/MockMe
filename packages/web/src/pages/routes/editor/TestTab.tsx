/**
 * Tab "Test" del Route Editor — Tester integrato (Milestone 9, FR-20;
 * docs/roadmap.md, Milestone 9, task 2 e 3). Sostituisce lo stub
 * `TestTabPlaceholder` predisposto da M8.
 *
 * Costruisce una richiesta simulata verso **questa** route (path params rilevati
 * dal path, query e header come righe key/value, body JSON) e ne mostra la
 * risposta generata: status, header, body, oppure l'errore di una Dynamic Rule
 * con il nome della rule coinvolta.
 *
 * Scelte deliberate:
 * - **Il Tester esegue la route salvata**, non lo stato non salvato dell'editor:
 *   l'endpoint lavora sull'`id` della route e legge la sua configurazione da DB
 *   (è l'unico modo per garantire che ciò che si testa sia ciò che il Gateway
 *   servirebbe *ora*). La scheda lo dichiara, e se il path nell'editor è stato
 *   modificato senza salvare lo segnala in modo esplicito, invece di mostrare
 *   silenziosamente un risultato che non corrisponde a ciò che si vede.
 * - **Nessun Monaco per il body**: M8 ha stabilito Monaco per il *sorgente TS*
 *   delle rule e una `<textarea>` per il JSON (vedi ResponseTab.tsx); questa
 *   scheda resta coerente con quella scelta.
 * - **Le righe key/value riusano `HeaderPair`** di ResponseTab (stesso tipo,
 *   stesso pattern di add/update/remove), qui in un componente locale usato due
 *   volte (query e header) invece di duplicare il markup.
 */
import { useState, type KeyboardEvent } from "react";
import {
  extractPathParamNames,
  readPathParamValue,
  type MockRoute,
  type TestMockRouteResult,
} from "@mockme/shared";

import type { HeaderPair } from "./ResponseTab.js";
import { useRouteTester } from "./use-route-tester.js";

export interface TestTabProps {
  idPrefix: string;
  /**
   * Route salvata. Assente quando l'editor è in creazione: senza un `id` non
   * esiste nulla da testare (l'endpoint lavora per id), e la scheda lo spiega
   * invece di offrire controlli che fallirebbero.
   */
  route?: MockRoute;
  /** Path attualmente nel form, per segnalare modifiche non salvate. */
  currentPath: string;
}

interface KeyValueRowsProps {
  idPrefix: string;
  legend: string;
  emptyLabel: string;
  addLabel: string;
  keyPlaceholder: string;
  pairs: HeaderPair[];
  onChange: (pairs: HeaderPair[]) => void;
}

function KeyValueRows({
  idPrefix,
  legend,
  emptyLabel,
  addLabel,
  keyPlaceholder,
  pairs,
  onChange,
}: KeyValueRowsProps): JSX.Element {
  return (
    <fieldset>
      <legend>{legend}</legend>
      {pairs.length === 0 && <p>{emptyLabel}</p>}
      {pairs.map((pair, index) => (
        <div key={pair.id}>
          <label htmlFor={`${idPrefix}-key-${index}`}>Nome</label>
          <input
            id={`${idPrefix}-key-${index}`}
            type="text"
            placeholder={keyPlaceholder}
            value={pair.key}
            onChange={(event) =>
              onChange(
                pairs.map((item, i) => (i === index ? { ...item, key: event.target.value } : item)),
              )
            }
          />
          <label htmlFor={`${idPrefix}-value-${index}`}>Valore</label>
          <input
            id={`${idPrefix}-value-${index}`}
            type="text"
            value={pair.value}
            onChange={(event) =>
              onChange(
                pairs.map((item, i) =>
                  i === index ? { ...item, value: event.target.value } : item,
                ),
              )
            }
          />
          <button type="button" onClick={() => onChange(pairs.filter((_, i) => i !== index))}>
            Rimuovi
          </button>
        </div>
      ))}
      <button
        type="button"
        onClick={() =>
          onChange([...pairs, { id: `${idPrefix}-${Date.now()}-${pairs.length}`, key: "", value: "" }])
        }
      >
        {addLabel}
      </button>
    </fieldset>
  );
}

/**
 * Coppie key/value → record inviato all'API. Una chiave ripetuta diventa un
 * array (`?tag=a&tag=b`), esattamente come la vedrebbe una rule in
 * `request.query`; le righe con nome vuoto vengono ignorate.
 *
 * `Object.hasOwn`/`Object.defineProperty` e non `record[key]`/`record[key] =
 * ...`: un utente può legittimamente voler testare una query o un header
 * chiamato `__proto__`, `constructor` o `toString` (bug reale rilevato da
 * `codex exec review` su questa stessa milestone — riprodotto: `constructor=a`
 * finiva letto come proprietà ereditata già presente, producendo
 * `["constructor" -> [null, "a"]]` invece di `"a"`, e `__proto__=a` spariva
 * silenziosamente). Stesso principio già applicato lato server in
 * `router-cache.ts`/`placeholder-resolver.ts`.
 */
function pairsToRecord(pairs: HeaderPair[]): Record<string, string | string[]> {
  const record: Record<string, string | string[]> = {};
  for (const pair of pairs) {
    const key = pair.key.trim();
    if (key === "") continue;
    if (!Object.hasOwn(record, key)) {
      Object.defineProperty(record, key, {
        value: pair.value,
        enumerable: true,
        writable: true,
        configurable: true,
      });
      continue;
    }
    const existing = record[key];
    if (Array.isArray(existing)) {
      existing.push(pair.value);
    } else {
      Object.defineProperty(record, key, {
        value: [existing, pair.value],
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
  }
  return record;
}

/**
 * Gli header non ammettono valori multipli in questo Tester: ultima riga
 * vince. Stessa cautela di `pairsToRecord` sulle chiavi (`__proto__`,
 * `constructor`, `toString`).
 */
function pairsToStringRecord(pairs: HeaderPair[]): Record<string, string> {
  const record: Record<string, string> = {};
  for (const pair of pairs) {
    const key = pair.key.trim();
    if (key === "") continue;
    Object.defineProperty(record, key, {
      value: pair.value,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return record;
}

function ResultView({ result }: { result: TestMockRouteResult }): JSX.Element {
  const headerEntries = Object.entries(result.headers);
  const bodyPreview =
    result.body !== null && result.body !== undefined
      ? JSON.stringify(result.body, null, 2)
      : (result.bodyText ?? "");

  return (
    <div>
      <h4>Risposta generata</h4>
      <p>
        <strong>{result.request.method}</strong> <code>{result.request.path}</code> →{" "}
        <strong>Status {result.status}</strong> <small>({result.durationMs} ms)</small>
      </p>

      {result.outcome === "ruleError" && result.ruleError && (
        <div role="alert">
          <p>
            Errore nella dynamic rule <strong>{result.ruleError.ruleName}</strong> (
            {result.ruleError.code}
            {result.ruleError.ruleErrorCode ? `, ${result.ruleError.ruleErrorCode}` : ""}):{" "}
            {result.ruleError.message}
          </p>
          <p>
            <small>
              Il Mock Gateway reale risponderebbe con questo stesso status e body a un client vero.
            </small>
          </p>
        </div>
      )}

      {result.warnings.map((warning) => (
        <p key={warning} role="status">
          {warning}
        </p>
      ))}

      <h5>Response headers</h5>
      {headerEntries.length === 0 ? (
        <p>Nessun header.</p>
      ) : (
        <ul>
          {headerEntries.map(([key, value]) => (
            <li key={key}>
              <code>
                {key}: {value}
              </code>
            </li>
          ))}
        </ul>
      )}

      <h5>Response body</h5>
      {bodyPreview === "" ? <p>Nessun body.</p> : <pre>{bodyPreview}</pre>}

      <h5>Dynamic rule eseguite</h5>
      {result.executedRules.length === 0 ? (
        <p>Nessuna (route statica).</p>
      ) : (
        <p>{result.executedRules.join(", ")}</p>
      )}
    </div>
  );
}

export function TestTab({ idPrefix, route, currentPath }: TestTabProps): JSX.Element {
  const paramNames = extractPathParamNames(route?.path ?? "");
  const [paramValues, setParamValues] = useState<Record<string, string>>({});
  const [queryPairs, setQueryPairs] = useState<HeaderPair[]>([]);
  const [headerPairs, setHeaderPairs] = useState<HeaderPair[]>([]);
  const [bodyText, setBodyText] = useState("");
  const [localError, setLocalError] = useState<string | null>(null);

  const { running, result, error, run } = useRouteTester();

  const panelProps = {
    role: "tabpanel" as const,
    id: `${idPrefix}-panel-test`,
    "aria-labelledby": `${idPrefix}-tab-test`,
  };

  if (!route) {
    return (
      <div {...panelProps}>
        <p>
          Salva la route per poterla testare: il Tester esegue una route esistente (identificata dal
          suo id) riusando la stessa pipeline del Mock Gateway.
        </p>
      </div>
    );
  }

  async function runTest(): Promise<void> {
    if (!route) return;
    setLocalError(null);

    let parsedBody: unknown;
    if (bodyText.trim() !== "") {
      try {
        parsedBody = JSON.parse(bodyText);
      } catch {
        setLocalError("Il body della richiesta deve essere un JSON valido (o vuoto).");
        return;
      }
    }

    await run(route.id, {
      params: paramValues,
      query: pairsToRecord(queryPairs),
      headers: pairsToStringRecord(headerPairs),
      ...(parsedBody !== undefined ? { body: parsedBody } : {}),
    });
  }

  /**
   * Questa scheda vive dentro il `<form>` del Route Editor: `Enter` in un
   * campo di testo invierebbe il form, cioè **salverebbe la route** mentre
   * l'utente crede di eseguire un test. Qui `Enter` esegue il test.
   */
  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>): void {
    if (event.key !== "Enter") return;
    const target = event.target as HTMLElement;
    if (target.tagName !== "INPUT") return;
    event.preventDefault();
    void runTest();
  }

  const pathChangedUnsaved = currentPath !== route.path;

  return (
    <div {...panelProps} onKeyDown={handleKeyDown}>
      <p>
        Esegue <strong>{route.method}</strong> <code>{route.path}</code> con la stessa pipeline del
        Mock Gateway, in-process (nessuna chiamata HTTP alla porta del Gateway).
      </p>
      <p>
        <small>
          Il Tester esegue la <strong>versione salvata</strong> della route: le modifiche non
          ancora salvate in questo editor non vengono considerate.
        </small>
      </p>
      {pathChangedUnsaved && (
        <p role="status">
          Il path nell&apos;editor (<code>{currentPath}</code>) è diverso da quello salvato (
          <code>{route.path}</code>): il test userà quello salvato finché non salvi.
        </p>
      )}

      {paramNames.length > 0 && (
        <fieldset>
          <legend>Path parameters</legend>
          {paramNames.map((name) => (
            <div key={name}>
              <label htmlFor={`${idPrefix}-test-param-${name}`}>{`:${name}`}</label>
              <input
                id={`${idPrefix}-test-param-${name}`}
                type="text"
                // `readPathParamValue`, non `paramValues[name]` diretto: un
                // path param chiamato `constructor` o `toString` (path valido,
                // vedi path-params.ts) altrimenti leggerebbe la proprietà
                // ereditata da `Object.prototype` invece di "nessun valore
                // ancora inserito" (bug rilevato da `codex exec review`).
                value={readPathParamValue(paramValues, name) ?? ""}
                onChange={(event) =>
                  setParamValues((current) => ({ ...current, [name]: event.target.value }))
                }
              />
            </div>
          ))}
        </fieldset>
      )}

      <KeyValueRows
        idPrefix={`${idPrefix}-test-query`}
        legend="Query parameters"
        emptyLabel="Nessun query parameter."
        addLabel="Aggiungi query parameter"
        keyPlaceholder="page"
        pairs={queryPairs}
        onChange={setQueryPairs}
      />

      <KeyValueRows
        idPrefix={`${idPrefix}-test-header`}
        legend="Request headers"
        emptyLabel="Nessun header."
        addLabel="Aggiungi header"
        keyPlaceholder="authorization"
        pairs={headerPairs}
        onChange={setHeaderPairs}
      />

      <div>
        <label htmlFor={`${idPrefix}-test-body`}>Request body (JSON, vuoto per nessun body)</label>
        <textarea
          id={`${idPrefix}-test-body`}
          rows={6}
          placeholder='{"username": "bianca"}'
          value={bodyText}
          onChange={(event) => setBodyText(event.target.value)}
        />
        {route.method === "GET" && bodyText.trim() !== "" && (
          <p role="status">
            Su una richiesta GET il body non viene inviato: la rule vedrà{" "}
            <code>request.body === null</code>.
          </p>
        )}
      </div>

      {/* `type="button"`: non deve mai inviare il form del Route Editor. */}
      <button type="button" onClick={() => void runTest()} disabled={running}>
        {running ? "Esecuzione in corso…" : "Esegui test"}
      </button>

      {localError && <p role="alert">{localError}</p>}
      {error && <p role="alert">{error}</p>}
      {result && <ResultView result={result} />}
    </div>
  );
}
