import { serve } from "@hono/node-server";
import { RunnerPool } from "@mockme/runner";
import { Compiler } from "./compiler/index.ts";
import { createGateway } from "./gateway/gateway.ts";
import { loadProject } from "./gateway/load-project.ts";

/** Nel milestone 1 il progetto è una cartella. Dal prossimo starà nel database. */
const folder = process.argv[2];
if (folder === undefined) {
  console.error("Usage: node dist/main.js <project folder>");
  process.exit(1);
}

const runners = Number(process.env.RUNNER_COUNT || 2);
if (!Number.isInteger(runners) || runners < 1) {
  console.error("RUNNER_COUNT must be an integer greater than 0");
  process.exit(1);
}

const compiler = new Compiler();
const runtime = new RunnerPool({ size: runners });
const project = await loadProject(folder, compiler, async (code) => {
  const result = await runtime.evaluateState(code);
  if (!result.ok) throw new Error(`state.ts: ${result.error.message}`);
  return result.state;
});
const gateway = createGateway([project], runtime);
const server = serve({ fetch: gateway.fetch, port: 4001 }, ({ port }) => {
  console.log(`Gateway: http://localhost:${port}/${project.slug}`);
});

const stop = () => {
  // Le richieste in corso hanno 10 s per finire.
  setTimeout(() => process.exit(1), 10_000).unref();
  server.close(async () => {
    await Promise.all([compiler.close(), runtime.close()]);
    process.exit(0);
  });
};
process.once("SIGTERM", stop);
process.once("SIGINT", stop);
