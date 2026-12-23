import { posix } from "node:path";
import { type BuildFailure, build, type Plugin, stop } from "esbuild";
import { type Problem, SDK_CODE } from "./project.ts";

export interface Bundle {
  /** Un modulo ES senza import. */
  code: string;
  /** Source map in JSON, per ritrovare la riga originale di un errore. */
  map: string;
}

export type BundleResult = { ok: true; bundle: Bundle } | { ok: false; problems: Problem[] };

export const PROJECT_NAMESPACE = "project";

const BUNDLE_LIMIT_MS = 10_000;
/** esbuild ha un solo processo per tutti: chi lo ferma non deve fermare altri. */
let last: Promise<unknown> = Promise.resolve();

/**
 * Una build alla volta, con un tempo massimo. Se il processo di esbuild muore o
 * si blocca, la libreria continuerebbe a usarlo: `stop` ne fa avviare un altro.
 */
function safely<T>(run: () => Promise<T>): Promise<T> {
  const result = last.then(async () => {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(`Bundling took longer than ${BUNDLE_LIMIT_MS} ms`)),
        BUNDLE_LIMIT_MS,
      );
    });
    try {
      return await Promise.race([run(), timeout]);
    } catch (error) {
      if (!isBuildFailure(error)) await stop();
      throw error;
    } finally {
      clearTimeout(timer);
    }
  });
  last = result.catch(() => {});
  return result;
}

const isBuildFailure = (error: unknown): error is BuildFailure =>
  Array.isArray((error as Partial<BuildFailure>).errors);

/** Unisce un file del progetto e tutto ciò che importa in un solo modulo. */
export async function bundle(
  entry: string,
  tree: ReadonlyMap<string, string>,
): Promise<BundleResult> {
  try {
    const { outputFiles } = await safely(() =>
      build({
        entryPoints: [entry],
        bundle: true,
        write: false,
        outfile: "handler.js",
        format: "esm",
        platform: "neutral",
        target: "es2024",
        sourcemap: "external",
        sourcesContent: false,
        // Il modulo deve essere pronto appena valutato: la sandbox non lo aspetta.
        supported: { "top-level-await": false },
        // Senza, esbuild cercherebbe un tsconfig.json sul disco.
        tsconfigRaw: { compilerOptions: { target: "es2024", useDefineForClassFields: true } },
        logLevel: "silent",
        plugins: [virtualFiles(tree)],
      }),
    );
    const read = (suffix: string) =>
      outputFiles.find((file) => file.path.endsWith(suffix))?.text ?? "";
    return { ok: true, bundle: { code: read(".js"), map: read(".js.map") } };
  } catch (error) {
    if (!isBuildFailure(error)) {
      const reason = error instanceof Error ? error.message : String(error);
      const message = `This file could not be bundled: ${reason}`;
      return { ok: false, problems: [{ file: entry, line: 1, column: 1, message }] };
    }
    const { errors } = error;
    return {
      ok: false,
      problems: errors.map(({ text, location }) => ({
        file: location?.file.replace(`${PROJECT_NAMESPACE}:`, "") ?? entry,
        line: location?.line ?? 1,
        column: (location?.column ?? 0) + 1,
        message: text,
      })),
    };
  }
}

/**
 * Gli import statici passano di qui. Quello che esbuild cercherebbe da solo sul
 * disco è già rifiutato da `forbidden.ts`; il rifiuto di `file` è la seconda difesa.
 */
function virtualFiles(tree: ReadonlyMap<string, string>): Plugin {
  return {
    name: "mockme-virtual-files",
    setup({ onResolve, onLoad }) {
      onResolve({ filter: /.*/ }, ({ path, importer, kind }) => {
        if (path === "mockme") return { path, namespace: "sdk" };
        const found =
          kind === "entry-point"
            ? path
            : path.startsWith(".")
              ? findModule(posix.join(posix.dirname(importer), path), tree)
              : undefined;
        if (found !== undefined && tree.has(found)) {
          return { path: found, namespace: PROJECT_NAMESPACE };
        }
        return { errors: [{ text: `Cannot import "${path}": it is not part of the project` }] };
      });
      onLoad({ filter: /.*/, namespace: "file" }, () => ({
        errors: [{ text: "Files outside the project cannot be read" }],
      }));
      onLoad({ filter: /.*/, namespace: "sdk" }, () => ({ contents: SDK_CODE, loader: "js" }));
      onLoad({ filter: /.*/, namespace: PROJECT_NAMESPACE }, ({ path }) => ({
        contents: tree.get(path) ?? "",
        loader: "ts",
      }));
    },
  };
}

/** Le stesse forme che accetta TypeScript con `moduleResolution: bundler`. */
function findModule(path: string, tree: ReadonlyMap<string, string>): string | undefined {
  const candidates = [path, `${path}.ts`, path.replace(/\.js$/, ".ts"), `${path}/index.ts`];
  return candidates.find((candidate) => tree.has(candidate));
}
