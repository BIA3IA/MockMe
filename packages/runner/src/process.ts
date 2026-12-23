import { type ChildProcess, fork } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const CHILD = fileURLToPath(new URL("./child.js", import.meta.url));

/**
 * Dove Node trova un pacchetto partendo da `from`: la cartella che incontra per
 * prima e quella vera. Con pnpm la prima è un link e servono entrambe.
 */
function packageFolders(name: string, from: string): string[] {
  const candidates = createRequire(from).resolve.paths(name) ?? [];
  const folder = candidates.map((path) => join(path, name)).find((path) => existsSync(path));
  if (folder === undefined) throw new Error(`Package not found: ${name}`);
  return [...new Set([folder, realpathSync(folder)])];
}

/**
 * Le opzioni che tolgono al runner tutto quello che non gli serve: rete,
 * scrittura, processi figli, worker e lettura fuori dal proprio codice.
 */
export function runnerFlags(): string[] {
  const sandbox = packageFolders("isolated-vm", CHILD);
  const loader = packageFolders("node-gyp-build", join(sandbox.at(-1) as string, "package.json"));
  const readable = [
    dirname(CHILD),
    join(dirname(dirname(CHILD)), "package.json"),
    ...sandbox,
    ...loader,
    // node-gyp-build la cerca per distinguere musl da glibc.
    "/etc/alpine-release",
  ];
  return [
    "--permission",
    "--allow-addons",
    // L'avviso su --allow-addons: l'unico modulo nativo leggibile è isolated-vm.
    "--disable-warning=PERM0001",
    ...readable.map((path) => `--allow-fs-read=${path}`),
    // Richiesto da isolated-vm.
    "--no-node-snapshot",
  ];
}

export function forkRunner(): ChildProcess {
  return fork(CHILD, [], {
    // Ambiente vuoto: nessun segreto del server arriva al runner.
    env: {},
    cwd: dirname(CHILD),
    execArgv: runnerFlags(),
    stdio: ["ignore", "ignore", "inherit", "ipc"],
  });
}
