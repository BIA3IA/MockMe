import { defineConfig } from "vitest/config";

export default defineConfig({
  // I test avviano processi veri: su una macchina carica servono secondi.
  test: { testTimeout: 30_000, include: ["test/**/*.test.ts"] },
});
