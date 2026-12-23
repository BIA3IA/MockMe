import { posix } from "node:path";
import { type BuildFailure, build, type Plugin } from "esbuild";
import { type Problem, SDK_CODE } from "./project.ts";

export interface Bundle {
  /** Un modulo ES senza import. */
  code: string;
  /** Source map in JSON, per ritrovare la riga originale di un errore. */
  map: string;
}

export type BundleResult = { ok: true; bundle: Bundle } | { ok: false; problems: Problem[] };

export const PROJECT_NAMESPACE = "project";

/** Unisce un file del progetto e tutto ciò che importa in un solo modulo. */
export async function bundle(
  entry: string,
  tree: ReadonlyMap<string, string>,
): Promise<BundleResult> {
  try {
    const { outputFiles } = await build({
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
    });
    const read = (suffix: string) =>
      outputFiles.find((file) => file.path.endsWith(suffix))?.text ?? "";
    return { ok: true, bundle: { code: read(".js"), map: read(".js.map") } };
  } catch (error) {
    const { errors } = error as BuildFailure;
    if (!Array.isArray(errors)) throw error;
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

/** Ogni import passa di qui, quindi esbuild non legge mai il disco. */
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
