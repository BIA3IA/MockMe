/**
 * Data fetching minimale per le Dynamic Rule (Milestone 6), stesso pattern di
 * `use-mock-routes.ts` (M3) e `use-groups.ts` (M4): nessuna cache client
 * sofisticata, solo `useState`/`useCallback`.
 *
 * Particolarità rispetto agli altri hook: gli errori del compile-gate
 * (`422 RULE_COMPILE_ERROR`) portano con sé una diagnostica strutturata che la
 * UI deve poter mostrare riga per riga, quindi il risultato di
 * create/update non è un semplice messaggio ma un esito tipizzato.
 */
import { useCallback, useEffect, useState } from "react";
import {
  RULE_COMPILE_ERROR_CODE,
  STALE_VERSION_ERROR_CODE,
  type CreateDynamicRuleRequest,
  type DynamicRule,
  type RuleDiagnostic,
  type UpdateDynamicRuleRequest,
} from "@mockme/shared";

import { apiClient } from "../../lib/api-client.js";

interface ApiErrorLike {
  error: {
    code: string;
    message: string;
    details?: { diagnostics?: RuleDiagnostic[]; currentVersion?: number };
  };
}

function isApiErrorLike(body: unknown): body is ApiErrorLike {
  return typeof body === "object" && body !== null && "error" in body;
}

/** Esito di una mutazione: successo, errore di compilazione, conflitto, o altro. */
export type RuleMutationResult =
  | { ok: true }
  | { ok: false; kind: "compile"; diagnostics: RuleDiagnostic[]; message: string }
  | { ok: false; kind: "stale"; currentVersion: number | null; message: string }
  | { ok: false; kind: "other"; message: string };

async function toMutationFailure(res: Response, fallback: string): Promise<RuleMutationResult> {
  const body: unknown = await res.json().catch(() => null);
  if (!isApiErrorLike(body)) {
    return { ok: false, kind: "other", message: fallback };
  }
  if (body.error.code === RULE_COMPILE_ERROR_CODE) {
    return {
      ok: false,
      kind: "compile",
      diagnostics: body.error.details?.diagnostics ?? [],
      message: body.error.message,
    };
  }
  if (body.error.code === STALE_VERSION_ERROR_CODE) {
    return {
      ok: false,
      kind: "stale",
      currentVersion: body.error.details?.currentVersion ?? null,
      message: body.error.message,
    };
  }
  return { ok: false, kind: "other", message: body.error.message };
}

export interface UseDynamicRulesResult {
  dynamicRules: DynamicRule[];
  loading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
  createRule: (input: CreateDynamicRuleRequest) => Promise<RuleMutationResult>;
  updateRule: (id: string, input: UpdateDynamicRuleRequest) => Promise<RuleMutationResult>;
  deleteRule: (id: string) => Promise<RuleMutationResult>;
}

export function useDynamicRules(): UseDynamicRulesResult {
  const [dynamicRules, setDynamicRules] = useState<DynamicRule[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiClient["dynamic-rules"].$get();
      if (!res.ok) {
        const body: unknown = await res.json().catch(() => null);
        setError(
          isApiErrorLike(body) ? body.error.message : "Impossibile caricare le dynamic rule.",
        );
        return;
      }
      const body = await res.json();
      setDynamicRules(body.dynamicRules);
    } catch {
      setError("Errore di rete durante il caricamento delle dynamic rule.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const createRule = useCallback(
    async (input: CreateDynamicRuleRequest): Promise<RuleMutationResult> => {
      const res = await apiClient["dynamic-rules"].$post({ json: input });
      if (!res.ok) {
        return toMutationFailure(res, "Creazione della rule non riuscita.");
      }
      await refresh();
      return { ok: true };
    },
    [refresh],
  );

  const updateRule = useCallback(
    async (id: string, input: UpdateDynamicRuleRequest): Promise<RuleMutationResult> => {
      const res = await apiClient["dynamic-rules"][":id"].$patch({ param: { id }, json: input });
      if (!res.ok) {
        return toMutationFailure(res, "Aggiornamento della rule non riuscito.");
      }
      await refresh();
      return { ok: true };
    },
    [refresh],
  );

  const deleteRule = useCallback(
    async (id: string): Promise<RuleMutationResult> => {
      const res = await apiClient["dynamic-rules"][":id"].$delete({ param: { id } });
      if (!res.ok) {
        return toMutationFailure(res, "Eliminazione della rule non riuscita.");
      }
      await refresh();
      return { ok: true };
    },
    [refresh],
  );

  return { dynamicRules, loading, error, refresh, createRule, updateRule, deleteRule };
}
