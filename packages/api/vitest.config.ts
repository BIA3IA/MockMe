import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    setupFiles: ["./test/setup-env.ts"],
    poolOptions: {
      forks: {
        // `isolated-vm` richiede esplicitamente `--no-node-snapshot` su Node
        // 20 e successivi (vedi il README della libreria, sezione
        // REQUIREMENTS, e i comandi `dev`/`start` in package.json). I test
        // girano in processi figli generati da Vitest, che non ereditano i
        // flag del processo principale: senza questa riga la suite di
        // sicurezza eserciterebbe la sandbox in una configurazione diversa —
        // e non supportata — rispetto alla produzione.
        execArgv: ["--no-node-snapshot"],
      },
    },
  },
});
