import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { forkRunner, runnerFlags } from "../dist/process.js";

/**
 * Cosa potrebbe fare chi uscisse dall'isolate ma non da Node: il codice gira
 * con le stesse opzioni del runner, fuori da isolated-vm.
 */
async function insideRunner(source: string) {
  const { stdout } = await promisify(execFile)(
    process.execPath,
    [
      ...runnerFlags(),
      "--input-type=module",
      "-e",
      `try { ${source}; console.log("allowed") } catch (error) { console.log(error.code) }`,
    ],
    { env: {} },
  );
  return stdout.trim();
}

const server = JSON.stringify(fileURLToPath(new URL("../../../package.json", import.meta.url)));

describe("permessi del processo runner", () => {
  it.each([
    ["leggere i file del server", `(await import("node:fs")).readFileSync(${server})`],
    ["leggere /etc/passwd", `(await import("node:fs")).readFileSync("/etc/passwd")`],
    ["scrivere", `(await import("node:fs")).writeFileSync("/tmp/mockme-escape", "x")`],
    ["avviare processi", `(await import("node:child_process")).execFileSync("id")`],
    ["avviare worker", `new (await import("node:worker_threads")).Worker("1", { eval: true })`],
    [
      "aprire connessioni",
      `await new Promise(async (ok, no) => (await import("node:net")).connect(9, "127.0.0.1").on("connect", ok).on("error", no))`,
    ],
  ])("non può %s", async (_name, source) => {
    expect(await insideRunner(source)).toBe("ERR_ACCESS_DENIED");
  });

  it("può caricare isolated-vm", async () => {
    // `-e` risolve i pacchetti dalla cartella corrente, quella del pacchetto.
    expect(await insideRunner(`await import("isolated-vm")`)).toBe("allowed");
  });

  it("parte con l'ambiente vuoto", async () => {
    const child = forkRunner();
    try {
      await new Promise((resolve) => child.once("message", resolve));
      const { readFile } = await import("node:fs/promises");
      const environment = await readFile(`/proc/${child.pid}/environ`, "utf8");
      const names = environment
        .split("\0")
        .filter(Boolean)
        .map((line) => line.split("=")[0]);
      // Le aggiunge `fork` per il canale con il processo padre.
      expect(names.filter((name) => !name?.startsWith("NODE_CHANNEL_"))).toEqual([]);
    } finally {
      child.kill("SIGKILL");
    }
  });
});
