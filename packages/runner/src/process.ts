import { type ChildProcess, fork } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const CHILD = fileURLToPath(new URL("./child.js", import.meta.url));

/**
 * Le opzioni che tolgono al runner tutto quello che non gli serve: rete,
 * scrittura, processi figli, worker e lettura fuori dal proprio codice.
 */
export function runnerFlags(): string[] {
  const ivmEntry = createRequire(import.meta.url).resolve("isolated-vm");
  const buildEntry = createRequire(ivmEntry).resolve("node-gyp-build");
  const packageRoot = dirname(dirname(CHILD));
  const readable = [
    dirname(CHILD),
    join(packageRoot, "package.json"),
    join(packageRoot, "node_modules", "isolated-vm"),
    dirname(ivmEntry),
    // Con pnpm è un link accanto a isolated-vm: servono sia il link sia la meta.
    join(dirname(dirname(ivmEntry)), "node-gyp-build"),
    dirname(buildEntry),
    // node-gyp-build la cerca per distinguere musl da glibc.
    "/etc/alpine-release",
  ];
  return [
    "--permission",
    "--allow-addons",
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
