import type { ChildProcess } from "node:child_process";
import { forkRunner } from "./process.ts";
import {
  DEFAULT_LIMITS,
  type HandlerRequest,
  type Job,
  type Limits,
  PROTOCOL_VERSION,
  type RunMessage,
  type RunnerMessage,
  type RunnerResult,
} from "./protocol.ts";
import {
  failure,
  type HandlerFailure,
  type HandlerResult,
  readHandlerResult,
  readStateResult,
  type StateResult,
} from "./result.ts";

/** Il contratto con il server. Permette di cambiare motore o macchina. */
export interface HandlerRuntime {
  /** `state` è JSON. Nel risultato c'è lo stato lasciato dall'handler. */
  runHandler(code: string, request: HandlerRequest, state: string): Promise<HandlerResult>;
  /** Esegue il bundle di `state.ts` e restituisce lo stato iniziale in JSON. */
  evaluateState(code: string): Promise<StateResult>;
  close(): Promise<void>;
}

export interface RunnerPoolOptions {
  /** Processi, ognuno con un handler alla volta. */
  size?: number;
  maxQueue?: number;
  /** Attesa massima in coda prima di `BUSY`. */
  queueMs?: number;
  /** Oltre questo tempo il processo non risponde più e viene ucciso. */
  watchdogMs?: number;
  /** Oltre questo tempo un processo che non si è ancora avviato viene ucciso. */
  startMs?: number;
  limits?: Partial<Limits>;
  /** Sostituibile nei test. */
  fork?: () => ChildProcess;
}

interface Task {
  job: Job;
  settle: (result: RunnerResult | HandlerFailure) => void;
  queueTimer?: NodeJS.Timeout;
}

interface Runner {
  child: ChildProcess;
  ready: boolean;
  /** Ha ricevuto almeno un lavoro. */
  used: boolean;
  current?: { id: number; task: Task; watchdog: NodeJS.Timeout };
}

const FIRST_RETRY_MS = 100;
const MAX_RETRY_MS = 10_000;

export class RunnerPool implements HandlerRuntime {
  readonly #runners = new Set<Runner>();
  readonly #queue: Task[] = [];
  readonly #retryTimers = new Set<NodeJS.Timeout>();
  readonly #limits: Limits;
  readonly #maxQueue: number;
  readonly #queueMs: number;
  readonly #watchdogMs: number;
  readonly #startMs: number;
  readonly #fork: () => ChildProcess;
  #nextId = 1;
  /** Processi morti di seguito senza aver lavorato, per non riprovare a raffica. */
  #uselessStarts = 0;
  #closed = false;

  constructor(options: RunnerPoolOptions = {}) {
    this.#limits = { ...DEFAULT_LIMITS, ...options.limits };
    this.#maxQueue = options.maxQueue ?? 50;
    this.#queueMs = options.queueMs ?? 1000;
    this.#watchdogMs = options.watchdogMs ?? 2000;
    this.#startMs = options.startMs ?? 10_000;
    this.#fork = options.fork ?? forkRunner;
    for (let i = 0; i < (options.size ?? 2); i++) this.#start();
  }

  async runHandler(code: string, request: HandlerRequest, state: string) {
    const job: Job = { kind: "handler", code, request: JSON.stringify(request), state };
    const result = await this.#run(job);
    return "ok" in result ? result : readHandlerResult(result);
  }

  async evaluateState(code: string) {
    const result = await this.#run({ kind: "state", code });
    return "ok" in result ? result : readStateResult(result);
  }

  async close() {
    this.#closed = true;
    for (const timer of this.#retryTimers) clearTimeout(timer);
    for (const task of this.#queue.splice(0)) this.#reject(task, "The server is stopping");
    await Promise.all(
      [...this.#runners].map(({ child }) => {
        const exited = new Promise((resolve) => {
          child.once("exit", resolve);
          child.once("error", resolve);
        });
        child.kill("SIGKILL");
        return exited;
      }),
    );
  }

  #run(job: Job): Promise<RunnerResult | HandlerFailure> {
    return new Promise((settle) => {
      const task: Task = { job, settle };
      if (this.#closed) return this.#reject(task, "The server is stopping");
      const idle = [...this.#runners].find((runner) => runner.ready && !runner.current);
      if (idle) return this.#assign(idle, task);
      if (this.#queue.length >= this.#maxQueue) return this.#reject(task, "Too many requests");
      task.queueTimer = setTimeout(() => {
        this.#queue.splice(this.#queue.indexOf(task), 1);
        this.#reject(task, "All runners are busy");
      }, this.#queueMs);
      this.#queue.push(task);
    });
  }

  #reject(task: Task, message: string) {
    clearTimeout(task.queueTimer);
    task.settle(failure("BUSY", message));
  }

  #assign(runner: Runner, task: Task) {
    clearTimeout(task.queueTimer);
    const id = this.#nextId++;
    const watchdog = setTimeout(() => {
      this.#finish(runner, { type: "timeout" });
      runner.child.kill("SIGKILL");
    }, this.#watchdogMs);
    runner.used = true;
    runner.current = { id, task, watchdog };
    const message: RunMessage = {
      v: PROTOCOL_VERSION,
      type: "run",
      id,
      job: task.job,
      limits: this.#limits,
    };
    // Se l'invio fallisce il processo sta morendo: risponde l'evento `exit`.
    runner.child.send(message, () => {});
  }

  /**
   * Consegna il risultato. Il runner non torna disponibile da solo: se è stato
   * ucciso non deve ricevere altro lavoro mentre muore.
   */
  #finish(runner: Runner, result: RunnerResult) {
    const { current } = runner;
    if (!current) return;
    clearTimeout(current.watchdog);
    delete runner.current;
    runner.ready = false;
    current.task.settle(result);
  }

  #free(runner: Runner) {
    runner.ready = true;
    const next = this.#queue.shift();
    if (next) this.#assign(runner, next);
  }

  #start() {
    const runner: Runner = { child: this.#fork(), ready: false, used: false };
    let started = false;
    let gone = false;
    const startTimer = setTimeout(() => runner.child.kill("SIGKILL"), this.#startMs);
    this.#runners.add(runner);

    runner.child.on("message", (message: RunnerMessage) => {
      if (message?.v !== PROTOCOL_VERSION) return;
      if (message.type === "ready" && !started) {
        started = true;
        clearTimeout(startTimer);
        this.#free(runner);
      } else if (message.type === "result" && message.id === runner.current?.id) {
        this.#uselessStarts = 0;
        this.#finish(runner, message.result);
        // Senza memoria l'isolate potrebbe allocare ancora: via tutto il processo.
        if (message.result.type === "memory") runner.child.kill("SIGKILL");
        else this.#free(runner);
      }
    });

    const onGone = () => {
      if (gone) return;
      gone = true;
      clearTimeout(startTimer);
      this.#runners.delete(runner);
      this.#finish(runner, { type: "error", message: "The runner process stopped" });
      if (this.#closed) return;
      // Chi ha ricevuto un lavoro riparte subito: ogni volta serve una richiesta
      // nuova, quindi non può ripetersi da solo.
      if (runner.used) return this.#start();
      const delay = Math.min(FIRST_RETRY_MS * 2 ** this.#uselessStarts++, MAX_RETRY_MS);
      const timer = setTimeout(() => {
        this.#retryTimers.delete(timer);
        this.#start();
      }, delay);
      this.#retryTimers.add(timer);
    };
    runner.child.on("exit", onGone);
    // `error` senza `exit` significa che il processo non è mai partito.
    runner.child.on("error", () => {
      if (runner.child.pid === undefined) onGone();
    });
  }
}
