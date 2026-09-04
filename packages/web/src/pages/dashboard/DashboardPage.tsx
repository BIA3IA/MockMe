import type { PublicUser } from "@mockme/shared";

import { apiClient } from "../../lib/api-client.js";
import { MockRoutesPanel } from "../routes/MockRoutesPanel.js";

export interface DashboardPageProps {
  user: PublicUser;
  onLoggedOut: () => void;
}

/**
 * Pagina protetta: a partire dal Milestone 3 ospita la lista/creazione di
 * Mock Route (`MockRoutesPanel`). Group/Tag, ricerca/filtri e l'editor
 * completo con tab arrivano nei milestone successivi (M4/M8), vedi
 * docs/roadmap.md.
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
      <button type="button" onClick={() => void handleLogout()}>
        Esci
      </button>
      <MockRoutesPanel />
    </main>
  );
}
