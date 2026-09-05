/**
 * Data fetching minimale per i Tag (Milestone 4), stesso pattern di
 * `use-groups.ts`.
 */
import { useCallback, useEffect, useState } from "react";
import type { CreateTagRequest, Tag, UpdateTagRequest } from "@mockme/shared";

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

export interface UseTagsResult {
  tags: Tag[];
  loading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
  createTag: (input: CreateTagRequest) => Promise<{ ok: true } | { ok: false; message: string }>;
  renameTag: (
    id: string,
    input: UpdateTagRequest,
  ) => Promise<{ ok: true } | { ok: false; message: string }>;
  deleteTag: (id: string) => Promise<{ ok: true } | { ok: false; message: string }>;
}

export function useTags(): UseTagsResult {
  const [tags, setTags] = useState<Tag[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiClient.tags.$get();
      if (!res.ok) {
        setError(await extractErrorMessage(res, "Impossibile caricare i tag."));
        return;
      }
      const body = await res.json();
      setTags(body.tags);
    } catch {
      setError("Errore di rete durante il caricamento dei tag.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const createTag = useCallback(
    async (input: CreateTagRequest) => {
      const res = await apiClient.tags.$post({ json: input });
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

  const renameTag = useCallback(
    async (id: string, input: UpdateTagRequest) => {
      const res = await apiClient.tags[":id"].$patch({ param: { id }, json: input });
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

  const deleteTag = useCallback(
    async (id: string) => {
      const res = await apiClient.tags[":id"].$delete({ param: { id } });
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

  return { tags, loading, error, refresh, createTag, renameTag, deleteTag };
}
