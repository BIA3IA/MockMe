import type { PublicUser } from "@mockme/shared";

import { apiClient } from "../../lib/api-client.js";

export interface DashboardPageProps {
  user: PublicUser;
  onLoggedOut: () => void;
}

/**
 * Pagina protetta placeholder: nessuna funzionalità applicativa ancora
 * disponibile (CRUD di MockRoute/Group/Tag/DynamicRule arriva nei milestone
 * successivi, vedi docs/roadmap.md).
 */
export function DashboardPage({ user, onLoggedOut }: DashboardPageProps): JSX.Element {
  async function handleLogout(): Promise<void> {
    await apiClient.auth.logout.$post();
    onLoggedOut();
  }

  return (
    <main>
      <h1>MockMe — Dashboard</h1>
      <p>
        Bentornato, {user.displayName} ({user.email}).
      </p>
      <p>Nessuna funzionalità applicativa ancora disponibile (arriva nei milestone successivi).</p>
      <button type="button" onClick={() => void handleLogout()}>
        Esci
      </button>
    </main>
  );
}
