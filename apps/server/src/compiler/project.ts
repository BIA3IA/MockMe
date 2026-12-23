import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

/**
 * Il progetto come albero virtuale di file. È la stessa forma che vedranno
 * Monaco e la CLI: percorsi relativi, sempre con `/`.
 */
export interface ProjectSource {
  /** `state.ts`, `lib/**` e `routes/<route>/<variante>.ts`. */
  files: Readonly<Record<string, string>>;
  routes: readonly RouteSource[];
}

export interface RouteSource {
  /** Nome della cartella in `routes/`. */
  folder: string;
  /** Path con parametri, per esempio `/users/:id`. */
  path: string;
}

/** Un errore che si può mostrare nell'editor. Riga e colonna partono da 1. */
export interface Problem {
  file: string;
  line: number;
  column: number;
  message: string;
  /** Per esempio `TS2339`. Assente negli errori che non vengono da TypeScript. */
  code?: string;
}

export const SDK_FILE = "node_modules/mockme/index.d.ts";
const GLOBALS_FILE = "globals.d.ts";

/** Niente punti nei nomi: esclude `..`, i `.d.ts` e i file generati `$types.ts`. */
const FILE_PATH = /^(state|lib(\/[\w-]+)+|routes\/[\w-]+\/[\w-]+)\.ts$/;
const FOLDER = /^[\w-]+$/;
const PARAM = /^[A-Za-z_]\w*$/;

const sdkEntry = createRequire(import.meta.url).resolve("@mockme/sdk");
const SDK_TYPES = readFileSync(sdkEntry.replace(/\.js$/, ".d.ts"), "utf8");
export const SDK_CODE = readFileSync(sdkEntry, "utf8");

/** L'unico globale che la sandbox aggiunge al linguaggio. */
const GLOBALS = `declare const console: Record<
  "log" | "info" | "warn" | "error" | "debug",
  (...values: unknown[]) => void
>;
`;

/** I file del progetto più quelli generati: tutto ciò che TypeScript può vedere. */
export function virtualTree(project: ProjectSource): Map<string, string> {
  const tree = new Map([
    [SDK_FILE, SDK_TYPES],
    [GLOBALS_FILE, GLOBALS],
  ]);
  for (const [path, content] of Object.entries(project.files)) {
    if (!FILE_PATH.test(path)) throw new Error(`Invalid file path: ${path}`);
    tree.set(path, content);
  }
  for (const { folder, path } of project.routes) {
    if (!FOLDER.test(folder)) throw new Error(`Invalid route folder: ${folder}`);
    tree.set(`routes/${folder}/$types.ts`, routeTypes(path, tree.has("state.ts")));
  }
  return tree;
}

/** I parametri di un path: `/users/:id` ha `id`. Lancia se un nome non è valido. */
export function pathParams(path: string): string[] {
  const names = path
    .split("/")
    .filter((segment) => segment.startsWith(":"))
    .map((segment) => segment.slice(1));
  const valid = names.every((name) => PARAM.test(name) && name !== "__proto__");
  if (!path.startsWith("/") || !valid || new Set(names).size < names.length) {
    throw new Error(`Invalid route path: ${path}`);
  }
  return names;
}

function routeTypes(path: string, hasState: boolean): string {
  const params = pathParams(path).map((name) => `${JSON.stringify(name)}: string`);
  return [
    'import { mock as untyped, type Mock } from "mockme";',
    ...(hasState ? ['import type state from "../../state";'] : []),
    `type Params = { ${params.join("; ")} };`,
    `type State = ${hasState ? "typeof state" : "Record<string, unknown>"};`,
    "export const mock = untyped as unknown as Mock<Params, State>;",
    "",
  ].join("\n");
}
