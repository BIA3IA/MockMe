import ivm from "isolated-vm";
import { bootstrap } from "./bootstrap.ts";
import type { Job, Limits, RunnerResult } from "./protocol.ts";

/** Il nome che compare negli stack: serve a ritrovare la riga con la source map. */
const BUNDLE_NAME = "handler.js";
const BOOTSTRAP_SOURCE = `(${bootstrap.toString()})()`;
const CHECK_MS = 10;
/**
 * V8 controlla `memoryLimit` solo quando libera memoria: una singola allocazione
 * enorme lo supera di molto. Oltre questo margine interviene il runner.
 */
const MEMORY_MARGIN_MB = 64;

/**
 * Esegue un job in un isolate nuovo. Non lancia mai. Dopo `memory` il processo va
 * chiuso: V8 potrebbe ancora allocare, perché certe operazioni non si interrompono.
 */
export function runInSandbox(job: Job, limits: Limits): Promise<RunnerResult> {
  return new Promise((resolve) => {
    execute(job, limits, () => resolve({ type: "memory" })).then(resolve);
  });
}

async function execute(
  job: Job,
  limits: Limits,
  onMemoryExceeded: () => void,
): Promise<RunnerResult> {
  let timedOut = false;
  const isolate = new ivm.Isolate({
    memoryLimit: limits.memoryMb,
    // V8 non controlla più l'isolate: l'unica uscita sicura è chiudere il
    // processo. Il pool se ne accorge e ne avvia un altro.
    onCatastrophicError: () => process.kill(process.pid, "SIGKILL"),
    // Una promise abbandonata dall'handler non deve far fallire altre chiamate.
    onUnhandledRejection: () => {},
  });
  const stop = () => {
    timedOut = true;
    if (!isolate.isDisposed) isolate.dispose();
  };
  // `dispose` ferma anche cicli infiniti e attese, perché l'isolate gira su un
  // altro thread e questo event loop resta libero.
  const total = setTimeout(stop, limits.totalMs);
  // Un job alla volta: la memoria in più rispetto a ora è tutta sua.
  const maxRss = process.memoryUsage.rss() + (limits.memoryMb + MEMORY_MARGIN_MB) * 1024 * 1024;
  const checks = setInterval(() => {
    if (isolate.isDisposed) return;
    if (process.memoryUsage.rss() > maxRss) onMemoryExceeded();
    else if (isolate.cpuTime > BigInt(limits.cpuMs) * 1_000_000n) stop();
  }, CHECK_MS);

  try {
    const context = await isolate.createContext();
    const run = await context.eval(BOOTSTRAP_SOURCE, { reference: true });
    const module = await isolate.compileModule(job.code, { filename: BUNDLE_NAME });
    await module.instantiate(context, (specifier) => {
      throw new Error(`Import not allowed: ${specifier}`);
    });
    // Senza `promise` un errore al livello del modulo passerebbe in silenzio.
    await module.evaluate({ promise: true });
    const exported = await module.namespace.get("default", { reference: true });
    const output: unknown = await run.apply(
      undefined,
      [
        exported.derefInto(),
        job.kind === "handler" ? job.request : null,
        job.kind === "handler" ? job.state : null,
      ],
      { result: { promise: true, copy: true } },
    );
    if (typeof output !== "string") return { type: "error", message: "Invalid sandbox output" };
    // La memoria dell'isolate limita già la dimensione; i limiti esatti li
    // applica il server, che non si fida di quello che esce da qui.
    return { type: "output", output };
  } catch (error) {
    if (timedOut) return { type: "timeout" };
    // Nessun altro lo chiude durante il lavoro: è stato V8, per la memoria. Il
    // testo dell'errore non basta, perché può scriverlo anche l'handler.
    if (isolate.isDisposed) return { type: "memory" };
    const { message, stack } = error instanceof Error ? error : new Error(String(error));
    return { type: "error", message, ...(stack === undefined ? {} : { stack }) };
  } finally {
    clearTimeout(total);
    clearInterval(checks);
    if (!isolate.isDisposed) isolate.dispose();
  }
}
