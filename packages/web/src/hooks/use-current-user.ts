/**
 * Wrapper minimale di autenticazione lato client: verifica `GET /api/auth/me`
 * e permette a `App.tsx` di decidere se mostrare il login o la dashboard
 * (docs/roadmap.md, Milestone 2).
 */
import { useCallback, useEffect, useState } from "react";
import type { PublicUser } from "@mockme/shared";

import { apiClient } from "../lib/api-client.js";

export interface UseCurrentUserResult {
  user: PublicUser | null;
  loading: boolean;
  refresh: () => Promise<void>;
}

export function useCurrentUser(): UseCurrentUserResult {
  const [user, setUser] = useState<PublicUser | null>(null);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiClient.auth.me.$get();
      if (res.ok) {
        const data = await res.json();
        setUser(data.user);
      } else {
        setUser(null);
      }
    } catch {
      // Rete non disponibile / API non raggiungibile: tratta come non autenticato.
      setUser(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  return { user, loading, refresh };
}
