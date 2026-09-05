import type { PublicUser } from "@mockme/shared";

import { apiClient } from "../../lib/api-client.js";
import { OrganizationPanel } from "../organization/OrganizationPanel.js";
import { MockRoutesPanel } from "../routes/MockRoutesPanel.js";
import { DynamicRulesPanel } from "../rules/DynamicRulesPanel.js";

export interface DashboardPageProps {
  user: PublicUser;
  onLoggedOut: () => void;
}

/**
 * Pagina protetta: ospita la gestione di Group/Tag (`OrganizationPanel`,
 * Milestone 4) e la lista/creazione/modifica di Mock Route con ricerca e
 * filtri combinabili (`MockRoutesPanel`). L'editor completo con tab arriva
 * nel Milestone 8, vedi docs/roadmap.md.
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
      <OrganizationPanel />
      <MockRoutesPanel />
      <DynamicRulesPanel />
    </main>
  );
}
