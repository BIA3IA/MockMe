/**
 * Tab "Response" del Route Editor (Milestone 8): status code, header
 * key/value (sostituisce la `<textarea>` di JSON grezzo del form minimale di
 * M3 con righe key/value, come richiesto dalla roadmap) e body come JSON
 * (rimasto una `<textarea>`, stessa logica di parsing/validazione di M3 —
 * FR-06: il body è opzionale, vuoto per risposte come `204`).
 */
export interface HeaderPair {
  /** Solo per la `key` React di una riga: non è persistito, è ricalcolato ad ogni add/remove. */
  id: string;
  key: string;
  value: string;
}

export interface ResponseTabProps {
  idPrefix: string;
  statusCode: string;
  onStatusCodeChange: (value: string) => void;
  headerPairs: HeaderPair[];
  onHeaderPairsChange: (pairs: HeaderPair[]) => void;
  bodyText: string;
  onBodyTextChange: (value: string) => void;
}

export function ResponseTab({
  idPrefix,
  statusCode,
  onStatusCodeChange,
  headerPairs,
  onHeaderPairsChange,
  bodyText,
  onBodyTextChange,
}: ResponseTabProps): JSX.Element {
  function updatePair(index: number, field: "key" | "value", value: string): void {
    onHeaderPairsChange(
      headerPairs.map((pair, i) => (i === index ? { ...pair, [field]: value } : pair)),
    );
  }

  function addPair(): void {
    onHeaderPairsChange([
      ...headerPairs,
      { id: `header-${Date.now()}-${headerPairs.length}`, key: "", value: "" },
    ]);
  }

  function removePair(index: number): void {
    onHeaderPairsChange(headerPairs.filter((_, i) => i !== index));
  }

  return (
    <div role="tabpanel" id={`${idPrefix}-panel-response`} aria-labelledby={`${idPrefix}-tab-response`}>
      <div>
        <label htmlFor={`${idPrefix}-status`}>Status code</label>
        {/*
          Nessun `min`/`max`/`required` HTML nativi: bloccherebbero il
          submit del form prima che lo schema Zod condiviso possa produrre
          il proprio messaggio di errore (stesso ragionamento di
          GeneralTab.tsx per il campo Path). `type="number"` resta solo per
          l'affordance dei controlli spin del browser.
        */}
        <input
          id={`${idPrefix}-status`}
          type="number"
          value={statusCode}
          onChange={(event) => onStatusCodeChange(event.target.value)}
        />
      </div>

      <fieldset>
        <legend>Response headers</legend>
        {headerPairs.length === 0 && <p>Nessun header configurato.</p>}
        {headerPairs.map((pair, index) => (
          <div key={pair.id}>
            <label htmlFor={`${idPrefix}-header-key-${index}`}>Nome header</label>
            <input
              id={`${idPrefix}-header-key-${index}`}
              type="text"
              placeholder="x-custom-header"
              value={pair.key}
              onChange={(event) => updatePair(index, "key", event.target.value)}
            />
            <label htmlFor={`${idPrefix}-header-value-${index}`}>Valore</label>
            <input
              id={`${idPrefix}-header-value-${index}`}
              type="text"
              value={pair.value}
              onChange={(event) => updatePair(index, "value", event.target.value)}
            />
            <button type="button" onClick={() => removePair(index)}>
              Rimuovi
            </button>
          </div>
        ))}
        <button type="button" onClick={addPair}>
          Aggiungi header
        </button>
      </fieldset>

      <div>
        <label htmlFor={`${idPrefix}-body`}>Response body (JSON, vuoto per nessun body)</label>
        <textarea
          id={`${idPrefix}-body`}
          rows={8}
          placeholder='{"status": "ok", "user": "{{currentUser}}"}'
          value={bodyText}
          onChange={(event) => onBodyTextChange(event.target.value)}
        />
        <p>
          <small>
            Usa <code>{"{{nomeRule}}"}</code> per riferire una Dynamic Rule (tab successivo):
            l&apos;intero valore viene sostituito preservando il tipo se la stringa è esattamente
            un placeholder, altrimenti viene interpolato come testo.
          </small>
        </p>
      </div>
    </div>
  );
}
