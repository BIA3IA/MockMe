/**
 * Shell dell'app (Milestone 2): verifica la sessione corrente (`GET /api/auth/me`
 * tramite `useCurrentUser`) e mostra il login o la dashboard di conseguenza —
 * nessun router ancora necessario con una sola pagina protetta.
 */
import { useCurrentUser } from "./hooks/use-current-user.js";
import { DashboardPage } from "./pages/dashboard/DashboardPage.js";
import { LoginPage } from "./pages/login/LoginPage.js";

export function App(): JSX.Element {
  const { user, loading, refresh } = useCurrentUser();

  if (loading) {
    return (
      <main>
        <p>Caricamento…</p>
      </main>
    );
  }

  if (!user) {
    return <LoginPage onLoggedIn={() => void refresh()} />;
  }

  return <DashboardPage user={user} onLoggedOut={() => void refresh()} />;
}
