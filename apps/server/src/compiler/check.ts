import {
  API,
  type Diagnostic,
  DiagnosticCategory,
  flattenDiagnosticMessage,
  ModuleDetectionKind,
  ModuleKind,
  ModuleResolutionKind,
  ScriptTarget,
} from "typescript/async";
import { createFileSystemWithLib } from "typescript/fs";
import type { Problem } from "./project.ts";

const ROOT = "/project/";
const COMPILER_OPTIONS = {
  strict: true,
  noEmit: true,
  target: ScriptTarget.ES2024,
  lib: ["lib.es2024.d.ts"],
  module: ModuleKind.ESNext,
  moduleResolution: ModuleResolutionKind.Bundler,
  moduleDetection: ModuleDetectionKind.Force,
  // esbuild traduce un file alla volta: segnala qui ciò che non saprebbe fare.
  isolatedModules: true,
  allowImportingTsExtensions: true,
  skipLibCheck: true,
  types: [],
};

export class CheckTimeoutError extends Error {
  readonly code = "CHECK_TIMEOUT";
  constructor(limitMs: number) {
    super(`The type check took longer than ${limitMs} ms`);
  }
}

/**
 * Controlla i tipi con il processo nativo di TypeScript, che resta avviato.
 *
 * TypeScript vede solo l'albero virtuale e le proprie librerie standard, mai il
 * disco. Un tipo può però far lavorare il controllo per minuti: oltre il limite
 * si chiude la connessione, il processo termina e il prossimo controllo ne avvia
 * un altro.
 */
export class TypeChecker {
  readonly #limitMs: number;
  #api: API | undefined;
  /** I controlli vanno uno alla volta: una scadenza non deve fermarne altri. */
  #last: Promise<unknown> = Promise.resolve();

  constructor(options: { limitMs?: number } = {}) {
    this.#limitMs = options.limitMs ?? 10_000;
  }

  check(tree: ReadonlyMap<string, string>): Promise<Problem[]> {
    const result = this.#last.then(() => this.#checkNow(tree));
    this.#last = result.catch(() => {});
    return result;
  }

  async close() {
    const api = this.#api;
    this.#api = undefined;
    await api?.close();
  }

  async #checkNow(tree: ReadonlyMap<string, string>): Promise<Problem[]> {
    this.#api ??= new API({ cwd: "/" });
    const work = diagnose(this.#api, tree);
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new CheckTimeoutError(this.#limitMs)), this.#limitMs);
    });
    try {
      return await Promise.race([work, timeout]);
    } catch (error) {
      // Dopo qualunque errore lo stato del processo è incerto: se ne usa un altro.
      work.catch(() => {});
      await this.close().catch(() => {});
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }
}

async function diagnose(api: API, tree: ReadonlyMap<string, string>): Promise<Problem[]> {
  const files = [...tree].map(([path, content]) => [ROOT + path, content] as const);
  await using snapshot = await api.createSnapshot({
    fileSystem: createFileSystemWithLib(files),
    createPrograms: [{ rootFiles: files.map(([path]) => path), compilerOptions: COMPILER_OPTIONS }],
  });
  const [program] = snapshot.operation.createdPrograms;
  const found = await Promise.all([
    program.getGlobalDiagnostics(),
    program.getProgramDiagnostics(),
    program.getSyntacticDiagnostics(),
    program.getSemanticDiagnostics(),
  ]);
  return found
    .flat()
    .filter((diagnostic) => diagnostic.category === DiagnosticCategory.Error)
    .map((diagnostic) => toProblem(diagnostic, tree));
}

function toProblem(diagnostic: Diagnostic, tree: ReadonlyMap<string, string>): Problem {
  const file = diagnostic.fileName?.replace(ROOT, "") ?? "";
  const before = (tree.get(file) ?? "").slice(0, diagnostic.pos).split("\n");
  return {
    file,
    line: before.length,
    column: (before.at(-1)?.length ?? 0) + 1,
    message: flattenDiagnosticMessage(diagnostic, "\n"),
    code: `TS${diagnostic.code}`,
  };
}
