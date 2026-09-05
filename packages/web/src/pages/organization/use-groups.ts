/**
 * Data fetching minimale per i Group (Milestone 4), stesso pattern di
 * `use-mock-routes.ts` (M3): nessuna cache client sofisticata, solo
 * `useState`/`useCallback`.
 */
import { useCallback, useEffect, useState } from "react";
import type { CreateGroupRequest, Group, UpdateGroupRequest } from "@mockme/shared";

import { apiClient } from "../../lib/api-client.js";

interface ApiErrorLike {
  error: { code: string; message: string; details?: unknown };
}

function isApiErrorLike(body: unknown): body is ApiErrorLike {
  return typeof body === "object" && body !== null && "error" in body;
}

async function extractErrorMessage(res: Response, fallback: string): Promise<string> {
  const body: unknown = await res.json().catch(() => null);
  return isApiErrorLike(body) ? body.error.message : fallback;
}

export interface UseGroupsResult {
  groups: Group[];
  loading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
  createGroup: (
    input: CreateGroupRequest,
  ) => Promise<{ ok: true } | { ok: false; message: string }>;
  renameGroup: (
    id: string,
    input: UpdateGroupRequest,
  ) => Promise<{ ok: true } | { ok: false; message: string }>;
  deleteGroup: (id: string) => Promise<{ ok: true } | { ok: false; message: string }>;
}

export function useGroups(): UseGroupsResult {
  const [groups, setGroups] = useState<Group[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiClient.groups.$get();
      if (!res.ok) {
        setError(await extractErrorMessage(res, "Impossibile caricare i group."));
        return;
      }
      const body = await res.json();
      setGroups(body.groups);
    } catch {
      setError("Errore di rete durante il caricamento dei group.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const createGroup = useCallback(
    async (input: CreateGroupRequest) => {
      const res = await apiClient.groups.$post({ json: input });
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

  const renameGroup = useCallback(
    async (id: string, input: UpdateGroupRequest) => {
      const res = await apiClient.groups[":id"].$patch({ param: { id }, json: input });
      if (!res.ok) {
        return {
          ok: false as const,
          message: await extractErrorMessage(res, "Rinomina non riuscita."),
        };
      }
      await refresh();
      return { ok: true as const };
    },
    [refresh],
  );

  const deleteGroup = useCallback(
    async (id: string) => {
      const res = await apiClient.groups[":id"].$delete({ param: { id } });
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

  return { groups, loading, error, refresh, createGroup, renameGroup, deleteGroup };
}
