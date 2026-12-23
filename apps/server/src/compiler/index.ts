import { type Bundle, bundle } from "./bundle.ts";
import { TypeChecker } from "./check.ts";
import { type Problem, type ProjectSource, virtualTree } from "./project.ts";

export type CompileResult =
  { ok: true; bundles: Map<string, Bundle> } | { ok: false; problems: Problem[] };

/** Controlla un progetto intero e prepara un bundle per ogni file richiesto. */
export class Compiler {
  readonly #checker: TypeChecker;

  constructor(options: { checkLimitMs?: number } = {}) {
    const limitMs = options.checkLimitMs;
    this.#checker = new TypeChecker(limitMs === undefined ? {} : { limitMs });
  }

  async compile(project: ProjectSource, entries: readonly string[]): Promise<CompileResult> {
    const tree = virtualTree(project);
    const problems = await this.#checker.check(tree);
    if (problems.length > 0) return { ok: false, problems };

    const results = await Promise.all(
      entries.map(async (entry) => [entry, await bundle(entry, tree)] as const),
    );
    const bundles = new Map<string, Bundle>();
    for (const [entry, result] of results) {
      if (result.ok) bundles.set(entry, result.bundle);
      else problems.push(...result.problems);
    }
    return problems.length > 0 ? { ok: false, problems } : { ok: true, bundles };
  }

  close() {
    return this.#checker.close();
  }
}

export { CheckTimeoutError } from "./check.ts";
export { findErrorLocation, type SourceLocation } from "./source-map.ts";
export type { Bundle, Problem, ProjectSource };
