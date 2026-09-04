/**
 * Form minimale di creazione Mock Route (Milestone 3): method, path, nome,
 * status code, header (testo JSON), body (textarea JSON). Nessun editor
 * Monaco (arriva in M8), nessuna selezione Group/Tag (arriva in M4).
 *
 * Validazione client-side con lo schema Zod condiviso
 * (`createMockRouteRequestSchema`, da `@mockme/shared`): stessa unica fonte
 * di verità usata dal server, non una duplicazione delle regole.
 */
import { useState, type FormEvent } from "react";
import {
  createMockRouteRequestSchema,
  HTTP_METHODS,
  type CreateMockRouteRequest,
} from "@mockme/shared";

export interface MockRouteFormProps {
  onSubmit: (
    input: CreateMockRouteRequest,
  ) => Promise<{ ok: true } | { ok: false; message: string }>;
}

const DEFAULT_HEADERS_TEXT = "{}";

export function MockRouteForm({ onSubmit }: MockRouteFormProps): JSX.Element {
  const [method, setMethod] = useState<(typeof HTTP_METHODS)[number]>("GET");
  const [path, setPath] = useState("");
  const [name, setName] = useState("");
  const [statusCode, setStatusCode] = useState("200");
  const [headersText, setHeadersText] = useState(DEFAULT_HEADERS_TEXT);
  const [bodyText, setBodyText] = useState("");
  const [enabled, setEnabled] = useState(true);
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
      resetForm();
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form onSubmit={(event) => void handleSubmit(event)}>
      <h2>Nuova Mock Route</h2>
      <div>
        <label htmlFor="mock-route-method">Method</label>
        <select
          id="mock-route-method"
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
        <label htmlFor="mock-route-path">Path</label>
        <input
          id="mock-route-path"
          type="text"
          placeholder="/users/:id"
          value={path}
          onChange={(event) => setPath(event.target.value)}
          required
        />
      </div>
      <div>
        <label htmlFor="mock-route-name">Nome (opzionale)</label>
        <input
          id="mock-route-name"
          type="text"
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
      </div>
      <div>
        <label htmlFor="mock-route-status">Status code</label>
        <input
          id="mock-route-status"
          type="number"
          min={100}
          max={599}
          value={statusCode}
          onChange={(event) => setStatusCode(event.target.value)}
          required
        />
      </div>
      <div>
        <label htmlFor="mock-route-headers">Response headers (JSON)</label>
        <textarea
          id="mock-route-headers"
          rows={3}
          value={headersText}
          onChange={(event) => setHeadersText(event.target.value)}
        />
      </div>
      <div>
        <label htmlFor="mock-route-body">Response body (JSON, vuoto per nessun body)</label>
        <textarea
          id="mock-route-body"
          rows={5}
          placeholder='{"status": "ok"}'
          value={bodyText}
          onChange={(event) => setBodyText(event.target.value)}
        />
      </div>
      <div>
        <label htmlFor="mock-route-enabled">
          <input
            id="mock-route-enabled"
            type="checkbox"
            checked={enabled}
            onChange={(event) => setEnabled(event.target.checked)}
          />
          Abilitata
        </label>
      </div>
      <button type="submit" disabled={submitting}>
        {submitting ? "Creazione in corso…" : "Crea Mock Route"}
      </button>
      {error && <p role="alert">{error}</p>}
    </form>
  );
}
