/**
 * Schemi Zod per Dynamic Rule (Milestone 6) — unica fonte di verità per
 * validazione/DTO tra `api` e `web`. Vedi docs/product-spec.md, FR-08/FR-11,
 * e docs/technical-spec.md, "Interfaces and contracts".
 *
 * Attenzione al perimetro: qui si valida solo la **forma** della richiesta
 * (nome non vuoto, sorgente presente, `expectedVersion` sugli update). Che il
 * sorgente TypeScript *compili* non è una proprietà esprimibile con Zod: è il
 * compile-gate server-side (`validateRuleSource`) a deciderlo, e il suo
 * fallimento è un `422 RULE_COMPILE_ERROR`, non un `400 VALIDATION_ERROR`.
 */
import { z } from "zod";

import { expectedVersionSchema } from "./concurrency.js";

/**
 * Il nome è il testo che comparirà come `{{name}}` nel body di una risposta
 * (FR-09): limitarlo a identificatori semplici evita fin da subito nomi che
 * non potrebbero mai essere referenziati da un placeholder.
 */
export const dynamicRuleNameSchema = z
  .string()
  .trim()
  .min(1, "Il nome della rule è obbligatorio.")
  .max(100, "Il nome della rule non può superare i 100 caratteri.")
  .regex(
    /^[A-Za-z_][A-Za-z0-9_]*$/,
    "Il nome della rule può contenere solo lettere, numeri e underscore, e non può iniziare con un numero.",
  );

export const dynamicRuleSourceSchema = z
  .string()
  .min(1, "Il sorgente della rule è obbligatorio.")
  .max(50_000, "Il sorgente della rule non può superare i 50.000 caratteri.");

export const createDynamicRuleRequestSchema = z.object({
  name: dynamicRuleNameSchema,
  sourceTs: dynamicRuleSourceSchema,
});
export type CreateDynamicRuleRequest = z.infer<typeof createDynamicRuleRequestSchema>;

/**
 * Update parziale (nome e/o sorgente), con `expectedVersion` **obbligatoria**
 * esattamente come per le Mock Route (M5, FR-21): vedi ./concurrency.ts per il
 * perché di un campo non omettibile.
 */
export const updateDynamicRuleRequestSchema = z.object({
  name: dynamicRuleNameSchema.optional(),
  sourceTs: dynamicRuleSourceSchema.optional(),
  expectedVersion: expectedVersionSchema,
});
export type UpdateDynamicRuleRequest = z.infer<typeof updateDynamicRuleRequestSchema>;

export const dynamicRuleSchema = z.object({
  id: z.string().uuid(),
  environmentId: z.string().uuid(),
  name: z.string(),
  sourceTs: z.string(),
  version: z.number().int(),
  createdBy: z.string().uuid(),
  updatedBy: z.string().uuid(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type DynamicRule = z.infer<typeof dynamicRuleSchema>;

/** Codice errore del compile-gate (422), vedi docs/technical-spec.md. */
export const RULE_COMPILE_ERROR_CODE = "RULE_COMPILE_ERROR";
/** Codice errore di unicità `(environmentId, name)` (409). */
export const DUPLICATE_RULE_NAME_ERROR_CODE = "DUPLICATE_RULE_NAME";

/**
 * Una diagnostica di compilazione, in coordinate del **sorgente scritto
 * dall'utente** (riga/colonna 1-based): il wrapper generato attorno al codice
 * è un dettaglio implementativo e non deve mai trapelare nei numeri di riga
 * mostrati in editor.
 */
export const ruleDiagnosticSchema = z.object({
  message: z.string(),
  line: z.number().int().min(1),
  column: z.number().int().min(1),
  code: z.number().int(),
  category: z.enum(["error", "warning", "suggestion", "message"]),
});
export type RuleDiagnostic = z.infer<typeof ruleDiagnosticSchema>;

/** `details` di una risposta `422 RULE_COMPILE_ERROR`. */
export const ruleCompileErrorDetailsSchema = z.object({
  diagnostics: z.array(ruleDiagnosticSchema),
});
export type RuleCompileErrorDetails = z.infer<typeof ruleCompileErrorDetailsSchema>;

export const listDynamicRulesResponseSchema = z.object({
  dynamicRules: z.array(dynamicRuleSchema),
});
export type ListDynamicRulesResponse = z.infer<typeof listDynamicRulesResponseSchema>;

export const dynamicRuleResponseSchema = z.object({
  dynamicRule: dynamicRuleSchema,
});
export type DynamicRuleResponse = z.infer<typeof dynamicRuleResponseSchema>;
