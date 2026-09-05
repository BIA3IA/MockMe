import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach } from "vitest";

/**
 * Smontaggio automatico dopo ogni test (Milestone 8): finora ogni file di
 * test in `web` conteneva un solo `it()`, quindi l'assenza di cleanup tra
 * test non era mai stata osservabile. `vitest.config.ts` non abilita
 * `test.globals`, quindi il cleanup automatico di
 * `@testing-library/react` (che si aggancia a un `afterEach` globale) non
 * scatta da solo — va registrato esplicitamente qui, una sola volta per
 * l'intera suite, non file per file.
 */
afterEach(() => {
  cleanup();
});
