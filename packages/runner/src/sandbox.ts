import ivm from "isolated-vm";
import { bootstrap } from "./bootstrap.ts";
import type { Job, Limits, RunnerResult } from "./protocol.ts";

/** Il nome che compare negli stack: serve a ritrovare la riga con la source map. */
const BUNDLE_NAME = "handler.js";
const BOOTSTRAP_SOURCE = `(${bootstrap.toString()})()`;
const CPU_CHECK_MS = 10;

/** Esegue un job in un isolate nuovo. Non lancia mai. */
export async function runInSandbox(job: Job, limits: Limits): Promise<RunnerResult> {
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
  const cpu = setInterval(() => {
    if (!isolate.isDisposed && isolate.cpuTime > BigInt(limits.cpuMs) * 1_000_000n) stop();
  }, CPU_CHECK_MS);

  try {
    const context = await isolate.createContext();
    const run = await context.eval(BOOTSTRAP_SOURCE, { reference: true });
    const module = await isolate.compileModule(job.code, { filename: BUNDLE_NAME });
    await module.instantiate(context, (specifier) => {
      throw new Error(`Import not allowed: ${specifier}`);
    });
    await module.evaluate();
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
    const { message, stack } = error instanceof Error ? error : new Error(String(error));
    if (message.includes("memory limit")) return { type: "memory" };
    return { type: "error", message, ...(stack === undefined ? {} : { stack }) };
  } finally {
    clearTimeout(total);
    clearInterval(cpu);
    if (!isolate.isDisposed) isolate.dispose();
  }
}
