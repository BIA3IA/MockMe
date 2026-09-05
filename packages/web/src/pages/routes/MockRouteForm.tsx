/**
 * Form di creazione/modifica Mock Route: method, path, nome, status code,
 * header (testo JSON), body (textarea JSON), Group (select singolo,
 * opzionale, FR-14) e Tags (multi-select nativo, FR-14). Nessun editor
 * Monaco (arriva in M8).
 *
 * Validazione client-side con lo schema Zod condiviso
 * (`createMockRouteRequestSchema`, da `@mockme/shared`): stessa unica fonte
 * di verità usata dal server, non una duplicazione delle regole. Riusato
 * sia per la creazione sia per la modifica (`initialValue` presente): un
 * oggetto che soddisfa lo schema di create soddisfa strutturalmente anche
 * quello di update (stessi campi, tutti opzionali lì), quindi non serve una
 * validazione client separata per i due casi.
 */
import { useState, type ChangeEvent, type FormEvent } from "react";
import {
  createMockRouteRequestSchema,
  HTTP_METHODS,
  type CreateMockRouteRequest,
  type Group,
  type MockRoute,
  type Tag,
} from "@mockme/shared";

export interface MockRouteFormProps {
  groups: Group[];
  tags: Tag[];
  /** Presente in modalità modifica: precompila il form con la route esistente. */
  initialValue?: MockRoute;
  onSubmit: (
    input: CreateMockRouteRequest,
  ) => Promise<{ ok: true } | { ok: false; message: string }>;
  onCancel?: () => void;
}

const DEFAULT_HEADERS_TEXT = "{}";

export function MockRouteForm({
  groups,
  tags,
  initialValue,
  onSubmit,
  onCancel,
}: MockRouteFormProps): JSX.Element {
  const [method, setMethod] = useState<(typeof HTTP_METHODS)[number]>(
    initialValue?.method ?? "GET",
  );
  const [path, setPath] = useState(initialValue?.path ?? "");
  const [name, setName] = useState(initialValue?.name ?? "");
  const [statusCode, setStatusCode] = useState(String(initialValue?.statusCode ?? 200));
  const [headersText, setHeadersText] = useState(
    initialValue ? JSON.stringify(initialValue.responseHeaders) : DEFAULT_HEADERS_TEXT,
  );
  const [bodyText, setBodyText] = useState(
    initialValue?.responseBodyTemplate !== undefined && initialValue?.responseBodyTemplate !== null
      ? JSON.stringify(initialValue.responseBodyTemplate)
      : "",
  );
  const [enabled, setEnabled] = useState(initialValue?.enabled ?? true);
  const [groupId, setGroupId] = useState(initialValue?.groupId ?? "");
  const [tagIds, setTagIds] = useState<string[]>(initialValue?.tagIds ?? []);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  function resetForm(): void {
    setMethod("GET");
    setPath("");
    setName("");
    setStatusCode("200");
    setHeadersText(DEFAULT_HEADERS_TEXT);
    setBodyText("");
    setEnabled(true);
    setGroupId("");
    setTagIds([]);
  }

  function handleTagsChange(event: ChangeEvent<HTMLSelectElement>): void {
    setTagIds(Array.from(event.target.selectedOptions, (option) => option.value));
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setError(null);

    let parsedHeaders: unknown;
    try {
      parsedHeaders = headersText.trim() === "" ? {} : JSON.parse(headersText);
    } catch {
      setError('Gli header devono essere un JSON valido, es. {"x-custom": "valore"}.');
      return;
    }

    let parsedBody: unknown;
    if (bodyText.trim() !== "") {
      try {
        parsedBody = JSON.parse(bodyText);
      } catch {
        setError(
          "Il body deve essere un JSON valido (lascia vuoto per nessun body, es. per un 204).",
        );
        return;
      }
    }

    const candidate = {
      method,
      path,
      name: name.trim() === "" ? undefined : name,
      statusCode: Number(statusCode),
      responseHeaders: parsedHeaders,
      responseBodyTemplate: parsedBody,
      enabled,
      groupId: groupId === "" ? null : groupId,
      tagIds,
    };

    const result = createMockRouteRequestSchema.safeParse(candidate);
    if (!result.success) {
      setError(result.error.issues[0]?.message ?? "Dati non validi.");
      return;
    }

    setSubmitting(true);
    try {
      const outcome = await onSubmit(result.data);
      if (!outcome.ok) {
        setError(outcome.message);
        return;
      }
      if (!initialValue) {
        resetForm();
      }
    } finally {
      setSubmitting(false);
    }
  }

  const idPrefix = initialValue ? `mock-route-edit-${initialValue.id}` : "mock-route-new";

  return (
    <form onSubmit={(event) => void handleSubmit(event)}>
      <h2>{initialValue ? "Modifica Mock Route" : "Nuova Mock Route"}</h2>
      <div>
        <label htmlFor={`${idPrefix}-method`}>Method</label>
        <select
          id={`${idPrefix}-method`}
          value={method}
          onChange={(event) => setMethod(event.target.value as (typeof HTTP_METHODS)[number])}
        >
          {HTTP_METHODS.map((m) => (
            <option key={m} value={m}>
              {m}
            </option>
          ))}
        </select>
      </div>
      <div>
        <label htmlFor={`${idPrefix}-path`}>Path</label>
        <input
          id={`${idPrefix}-path`}
          type="text"
          placeholder="/users/:id"
          value={path}
          onChange={(event) => setPath(event.target.value)}
          required
        />
      </div>
      <div>
        <label htmlFor={`${idPrefix}-name`}>Nome (opzionale)</label>
        <input
          id={`${idPrefix}-name`}
          type="text"
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
      </div>
      <div>
        <label htmlFor={`${idPrefix}-status`}>Status code</label>
        <input
          id={`${idPrefix}-status`}
          type="number"
          min={100}
          max={599}
          value={statusCode}
          onChange={(event) => setStatusCode(event.target.value)}
          required
        />
      </div>
      <div>
        <label htmlFor={`${idPrefix}-headers`}>Response headers (JSON)</label>
        <textarea
          id={`${idPrefix}-headers`}
          rows={3}
          value={headersText}
          onChange={(event) => setHeadersText(event.target.value)}
        />
      </div>
      <div>
        <label htmlFor={`${idPrefix}-body`}>Response body (JSON, vuoto per nessun body)</label>
        <textarea
          id={`${idPrefix}-body`}
          rows={5}
          placeholder='{"status": "ok"}'
          value={bodyText}
          onChange={(event) => setBodyText(event.target.value)}
        />
      </div>
      <div>
        <label htmlFor={`${idPrefix}-group`}>Group (opzionale)</label>
        <select
          id={`${idPrefix}-group`}
          value={groupId}
          onChange={(event) => setGroupId(event.target.value)}
        >
          <option value="">— Nessuno —</option>
          {groups.map((group) => (
            <option key={group.id} value={group.id}>
              {group.name}
            </option>
          ))}
        </select>
      </div>
      <div>
        <label htmlFor={`${idPrefix}-tags`}>Tags (opzionali, selezione multipla)</label>
        <select
          id={`${idPrefix}-tags`}
          multiple
          value={tagIds}
          onChange={handleTagsChange}
          size={Math.min(5, Math.max(3, tags.length))}
        >
          {tags.map((tag) => (
            <option key={tag.id} value={tag.id}>
              {tag.name}
            </option>
          ))}
        </select>
      </div>
      <div>
        <label htmlFor={`${idPrefix}-enabled`}>
          <input
            id={`${idPrefix}-enabled`}
            type="checkbox"
            checked={enabled}
            onChange={(event) => setEnabled(event.target.checked)}
          />
          Abilitata
        </label>
      </div>
      <button type="submit" disabled={submitting}>
        {submitting
          ? "Salvataggio in corso…"
          : initialValue
            ? "Salva modifiche"
            : "Crea Mock Route"}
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
