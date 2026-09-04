import { useState, type FormEvent } from "react";

import { apiClient } from "../../lib/api-client.js";

export interface LoginPageProps {
  onLoggedIn: () => void;
}

/** Pagina di login minimale: nessuna UI di self-signup (technical-spec, "Security and privacy"). */
export function LoginPage({ onLoggedIn }: LoginPageProps): JSX.Element {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const res = await apiClient.auth.login.$post({ json: { email, password } });
      if (!res.ok) {
        const body: unknown = await res.json().catch(() => null);
        const message =
          body && typeof body === "object" && "error" in body
            ? (body as { error: { message: string } }).error.message
            : "Accesso non riuscito.";
        setError(message);
        return;
      }
      onLoggedIn();
    } catch {
      setError("Errore di rete durante l'accesso.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main>
      <h1>MockMe — Accesso</h1>
      <form onSubmit={(event) => void handleSubmit(event)}>
        <div>
          <label htmlFor="email">Email</label>
          <input
            id="email"
            name="email"
            type="email"
            autoComplete="username"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            required
          />
        </div>
        <div>
          <label htmlFor="password">Password</label>
          <input
            id="password"
            name="password"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            required
          />
        </div>
        <button type="submit" disabled={submitting}>
          {submitting ? "Accesso in corso…" : "Accedi"}
        </button>
        {error && <p role="alert">{error}</p>}
      </form>
    </main>
  );
}
