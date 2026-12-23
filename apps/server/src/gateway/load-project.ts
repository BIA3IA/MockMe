import { globSync, readFileSync } from "node:fs";
import { join, sep } from "node:path";
import type { Compiler, ProjectSource } from "../compiler/index.ts";
import type { GatewayProject, GatewayRoute } from "./gateway.ts";

/** `project.json`: ciò che nel milestone 2 starà nel database. */
interface Manifest {
  slug: string;
  routes: { folder: string; method: string; path: string }[];
}

/** Legge un progetto da una cartella e lo compila. Lancia se c'è un errore. */
export async function loadProject(
  folder: string,
  compiler: Compiler,
  evaluateState: (code: string) => Promise<string>,
): Promise<GatewayProject> {
  const manifest: Manifest = JSON.parse(readFileSync(join(folder, "project.json"), "utf8"));
  const files = Object.fromEntries(
    globSync("**/*.ts", { cwd: folder }).map((path) => [
      path.replaceAll(sep, "/"),
      readFileSync(join(folder, path), "utf8"),
    ]),
  );
  const source: ProjectSource = { files, routes: manifest.routes };
  const entries = manifest.routes.map((route) => handlerFile(route.folder));
  const compiled = await compiler.compile(source, ["state.ts", ...entries]);
  if (!compiled.ok) {
    const lines = compiled.problems.map(
      ({ file, line, column, message }) => `${file}:${line}:${column} ${message}`,
    );
    throw new Error(`The project does not compile:\n${lines.join("\n")}`);
  }

  const bundleOf = (file: string) => {
    const bundle = compiled.bundles.get(file);
    if (!bundle) throw new Error(`Missing bundle: ${file}`);
    return bundle;
  };
  const routes = manifest.routes.map(
    ({ folder, method, path }): GatewayRoute => ({
      method,
      path,
      handler: bundleOf(handlerFile(folder)),
    }),
  );
  return {
    slug: manifest.slug,
    initialState: await evaluateState(bundleOf("state.ts").code),
    routes,
  };
}

const handlerFile = (folder: string) => `routes/${folder}/default.ts`;
