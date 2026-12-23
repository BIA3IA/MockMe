/** Punto di ingresso del processo runner. Lo avvia solo `process.ts`. */
import { PROTOCOL_VERSION, type RunMessage, type RunnerMessage } from "./protocol.ts";
import { runInSandbox } from "./sandbox.ts";

const send = (message: RunnerMessage) => process.send?.(message);

process.on("message", async (message: RunMessage) => {
  if (message.v !== PROTOCOL_VERSION) throw new Error(`Unknown protocol version ${message.v}`);
  const result = await runInSandbox(message.job, message.limits);
  send({ v: PROTOCOL_VERSION, type: "result", id: message.id, result });
});
// Se il server muore non restano runner orfani.
process.on("disconnect", () => process.exit());

send({ v: PROTOCOL_VERSION, type: "ready" });
