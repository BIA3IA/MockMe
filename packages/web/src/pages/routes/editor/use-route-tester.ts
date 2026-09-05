/**
 * Chiamata al Tester integrato (Milestone 9, FR-20):
 * `POST /api/mock-routes/:id/test`.
 *
 * Stesso stile di data fetching del resto dell'app (`useState`/`useCallback`,
 * nessuna cache client sofisticata — vedi use-mock-routes.ts/use-dynamic-rules.ts):
 * un test è un'azione esplicita dell'utente, non ha nulla da cachare.
 *
 * Distinzione importante nella forma dell'esito, che riflette quella dell'API:
 * una rule fallita **non** è un errore di questo hook — arriva come `result`
 * con `outcome: "ruleError"` e viene renderizzata come esito del test. `error`
 * qui è solo per ciò che impedisce di eseguire il test (route non trovata,
 * input non valido, sessione scaduta, rete).
 *
 * **Guardia contro risposte superate** (rilevato da `codex exec review`,
 * Milestone 9): niente in `TestTab`/`RouteEditor` impedisce a `run` di essere
 * invocata una seconda volta mentre la prima chiamata è ancora in volo (il
 * bottone si disabilita solo dopo un re-render, e un `Enter` in un campo del
 * Tester non passa dal bottone). Senza una guardia qui, se la prima richiesta
 * risponde *dopo* la seconda (rete non garantisce l'ordine), il suo risultato
 * più vecchio sovrascriverebbe quello più recente. Un contatore di
 * generazione monotono scarta ogni risposta che non è più quella dell'ultima
 * `run` invocata.
 */
import { useCallback, useRef, useState } from "react";
import type { TestMockRouteRequest, TestMockRouteResult } from "@mockme/shared";

import { apiClient } from "../../../lib/api-client.js";

interface ApiErrorLike {
  error: { code: string; message: string; details?: unknown };
}

function isApiErrorLike(body: unknown): body is ApiErrorLike {
  return typeof body === "object" && body !== null && "error" in body;
}

export interface UseRouteTesterResult {
  running: boolean;
  result: TestMockRouteResult | null;
  error: string | null;
  run: (routeId: string, input: TestMockRouteRequest) => Promise<void>;
  reset: () => void;
}

export function useRouteTester(): UseRouteTesterResult {
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<TestMockRouteResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const latestRunId = useRef(0);

  const run = useCallback(async (routeId: string, input: TestMockRouteRequest) => {
    const runId = ++latestRunId.current;
    setRunning(true);
    setError(null);
    try {
      const res = await apiClient["mock-routes"][":id"].test.$post({
        param: { id: routeId },
        json: input,
      });
      const body: unknown = await res.json();
      // Una `run` più recente è già partita: questa risposta è superata, non
      // deve sovrascrivere né il risultato né lo stato `running` di quella.
      if (runId !== latestRunId.current) return;
      if (!res.ok) {
        // L'esito precedente viene scartato: mostrarlo accanto a un errore
        // nuovo suggerirebbe che sia il risultato di quest'ultima esecuzione.
        setResult(null);
        setError(
          isApiErrorLike(body) ? body.error.message : "Esecuzione del test non riuscita.",
        );
        return;
      }
      setResult((body as { result: TestMockRouteResult }).result);
    } catch {
      if (runId !== latestRunId.current) return;
      setResult(null);
      setError("Errore di rete durante l'esecuzione del test.");
    } finally {
      if (runId === latestRunId.current) setRunning(false);
    }
  }, []);

  const reset = useCallback(() => {
    setResult(null);
    setError(null);
  }, []);

  return { running, result, error, run, reset };
}
