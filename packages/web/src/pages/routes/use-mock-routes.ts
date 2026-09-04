/**
 * Data fetching minimale per le Mock Route (Milestone 3): nessuna cache
 * client sofisticata (niente TanStack Query ancora), solo `useState`/
 * `useCallback` coerenti con `useCurrentUser` (M2). Ricerca/filtri arrivano
 * in M4.
 */
import { useCallback, useEffect, useState } from "react";
import type { CreateMockRouteRequest, MockRoute, UpdateMockRouteRequest } from "@mockme/shared";

import { apiClient } from "../../lib/api-client.js";

export interface ApiErrorLike {
  error: { code: string; message: string; details?: unknown };
}

function isApiErrorLike(body: unknown): body is ApiErrorLike {
  return typeof body === "object" && body !== null && "error" in body;
}

async function extractErrorMessage(res: Response, fallback: string): Promise<string> {
  const body: unknown = await res.json().catch(() => null);
  return isApiErrorLike(body) ? body.error.message : fallback;
}

export interface UseMockRoutesResult {
  mockRoutes: MockRoute[];
  loading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
  createMockRoute: (
    input: CreateMockRouteRequest,
  ) => Promise<{ ok: true } | { ok: false; message: string }>;
  updateMockRoute: (
    id: string,
    input: UpdateMockRouteRequest,
  ) => Promise<{ ok: true } | { ok: false; message: string }>;
  deleteMockRoute: (id: string) => Promise<{ ok: true } | { ok: false; message: string }>;
}

export function useMockRoutes(): UseMockRoutesResult {
  const [mockRoutes, setMockRoutes] = useState<MockRoute[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiClient["mock-routes"].$get();
      if (!res.ok) {
        setError(await extractErrorMessage(res, "Impossibile caricare le mock route."));
        return;
      }
      const body = await res.json();
      setMockRoutes(body.mockRoutes);
    } catch {
      setError("Errore di rete durante il caricamento delle mock route.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const createMockRoute = useCallback(
    async (input: CreateMockRouteRequest) => {
      const res = await apiClient["mock-routes"].$post({ json: input });
      if (!res.ok) {
        return {
          ok: false as const,
          message: await extractErrorMessage(res, "Creazione non riuscita."),
        };
      }
      await refresh();
      return { ok: true as const };
    },
    [refresh],
  );

  const updateMockRoute = useCallback(
    async (id: string, input: UpdateMockRouteRequest) => {
      const res = await apiClient["mock-routes"][":id"].$patch({ param: { id }, json: input });
      if (!res.ok) {
        return {
          ok: false as const,
          message: await extractErrorMessage(res, "Aggiornamento non riuscito."),
        };
      }
      await refresh();
      return { ok: true as const };
    },
    [refresh],
  );

  const deleteMockRoute = useCallback(
    async (id: string) => {
      const res = await apiClient["mock-routes"][":id"].$delete({ param: { id } });
      if (!res.ok) {
        return {
          ok: false as const,
          message: await extractErrorMessage(res, "Eliminazione non riuscita."),
        };
      }
      await refresh();
      return { ok: true as const };
    },
    [refresh],
  );

  return { mockRoutes, loading, error, refresh, createMockRoute, updateMockRoute, deleteMockRoute };
}
