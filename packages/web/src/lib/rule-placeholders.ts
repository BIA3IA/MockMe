/**
 * Utility client-side per individuare i placeholder `{{name}}` in un
 * `responseBodyTemplate` arbitrario (JSON). Riusata da due superfici
 * (Milestone 8, docs/roadmap.md):
 * - il tab "Dynamic Rules" del Route Editor
 *   (`packages/web/src/pages/routes/editor/DynamicRulesTab.tsx`), per
 *   individuare quali rule il body della route corrente referenzia;
 * - la vista "quali route usano questa rule" in
 *   `packages/web/src/pages/rules/DynamicRulesPanel.tsx`.
 *
 * **Scelta deliberata (roadmap, Milestone 8, task 4)**: scan on-demand
 * lato client sulle route già caricate, nessun indice server-side. Il
 * volume atteso (centinaia di route, non milioni — docs/technical-spec.md,
 * "Performance / concurrency / scaling") rende questo sufficiente, ed è
 * esplicitamente l'opzione più semplice scelta nella roadmap.
 *
 * Il pattern `\{\{(\w+)\}\}` combacia con quello usato dal walker
 * server-side (`packages/api/src/runtime/placeholder-resolver.ts`), ma la
 * duplicazione qui è puramente lessicale: questo modulo non risolve né
 * esegue nulla, serve solo a decidere cosa mostrare in UI. La vera
 * risoluzione dei placeholder resta interamente lato Gateway (M7).
 */
const PLACEHOLDER_PATTERN = /\{\{(\w+)\}\}/g;

/** Nomi (senza duplicati) di tutti i placeholder referenziati in un template JSON. */
export function extractPlaceholderNames(template: unknown): string[] {
  const names = new Set<string>();

  function walk(node: unknown): void {
    if (typeof node === "string") {
      for (const match of node.matchAll(PLACEHOLDER_PATTERN)) {
        names.add(match[1]);
      }
      return;
    }
    if (Array.isArray(node)) {
      for (const item of node) walk(item);
      return;
    }
    if (node !== null && typeof node === "object") {
      for (const value of Object.values(node)) walk(value);
    }
  }

  walk(template);
  return Array.from(names);
}

/** `true` se il template referenzia il placeholder `{{ruleName}}` almeno una volta. */
export function templateReferencesRuleName(template: unknown, ruleName: string): boolean {
  return extractPlaceholderNames(template).includes(ruleName);
}
