/**
 * Schemi Zod per le Mock Route (Milestone 3) — unica fonte di verità per
 * validazione/DTO tra `api` (validator `@hono/zod-validator`) e `web` (form
 * di creazione/modifica). Vedi docs/technical-spec.md, sezione "Interfaces
 * and contracts", e docs/product-spec.md, FR-02..FR-07.
 *
 * Group/Tag e Dynamic Rules non fanno parte di questo milestone (arrivano in
 * M4/M6/M7): `groupId` è accettato come campo opzionale/nullable perché la
 * colonna esiste già nello schema DB da M2, ma non viene gestito/validato
 * oltre questo (nessuna verifica di esistenza del gruppo).
 */
import { z } from "zod";

/**
 * Unica fonte di verità per i method HTTP supportati: aggiungere HEAD/OPTIONS
 * in futuro richiede toccare solo questo array (vedi docs/roadmap.md,
 * Milestone 3).
 */
export const HTTP_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;

export const httpMethodSchema = z.enum(HTTP_METHODS);
export type HttpMethod = z.infer<typeof httpMethodSchema>;

const mockRoutePathSchema = z
  .string()
  .min(1, "Il path è obbligatorio.")
  .refine((value) => value.startsWith("/"), 'Il path deve iniziare con "/".');

const statusCodeSchema = z
  .number()
  .int("Lo status code deve essere un intero.")
  .min(100, "Lo status code deve essere compreso tra 100 e 599.")
  .max(599, "Lo status code deve essere compreso tra 100 e 599.");

const responseHeadersSchema = z.record(z.string(), z.string());

/** Body arbitrario (JSON), opzionale: assente per risposte come `204` (FR-06). */
const responseBodyTemplateSchema = z.unknown();

export const createMockRouteRequestSchema = z.object({
  method: httpMethodSchema,
  path: mockRoutePathSchema,
  name: z.string().trim().min(1, "Il nome non può essere vuoto.").optional(),
  statusCode: statusCodeSchema.default(200),
  responseHeaders: responseHeadersSchema.default({}),
  responseBodyTemplate: responseBodyTemplateSchema.optional(),
  enabled: z.boolean().default(true),
  groupId: z.string().uuid().nullable().optional(),
});
export type CreateMockRouteRequest = z.infer<typeof createMockRouteRequestSchema>;

/**
 * Update parziale: ogni campo è indipendentemente opzionale (un campo assente
 * significa "non modificare", non "ripristina il default" — per questo non è
 * definito come `.partial()` di `createMockRouteRequestSchema`, che avrebbe
 * reso più ambigua l'interazione con i `.default(...)` dei singoli campi).
 * Nessun controllo di concorrenza ottimistica sulla `version` in questo
 * milestone (arriva in M5): il campo non è esposto qui.
 */
export const updateMockRouteRequestSchema = z.object({
  method: httpMethodSchema.optional(),
  path: mockRoutePathSchema.optional(),
  name: z.string().trim().min(1, "Il nome non può essere vuoto.").nullable().optional(),
  statusCode: statusCodeSchema.optional(),
  responseHeaders: responseHeadersSchema.optional(),
  responseBodyTemplate: responseBodyTemplateSchema.nullable().optional(),
  enabled: z.boolean().optional(),
  groupId: z.string().uuid().nullable().optional(),
});
export type UpdateMockRouteRequest = z.infer<typeof updateMockRouteRequestSchema>;

/** Rappresentazione JSON di una Mock Route così come restituita dalla Management API. */
export const mockRouteSchema = z.object({
  id: z.string().uuid(),
  environmentId: z.string().uuid(),
  method: httpMethodSchema,
  path: z.string(),
  name: z.string().nullable(),
  enabled: z.boolean(),
  statusCode: z.number().int(),
  responseHeaders: responseHeadersSchema,
  responseBodyTemplate: z.unknown().nullable(),
  groupId: z.string().uuid().nullable(),
  version: z.number().int(),
  createdBy: z.string().uuid(),
  updatedBy: z.string().uuid(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type MockRoute = z.infer<typeof mockRouteSchema>;

export const listMockRoutesResponseSchema = z.object({
  mockRoutes: z.array(mockRouteSchema),
});
export type ListMockRoutesResponse = z.infer<typeof listMockRoutesResponseSchema>;

export const mockRouteResponseSchema = z.object({
  mockRoute: mockRouteSchema,
});
export type MockRouteResponse = z.infer<typeof mockRouteResponseSchema>;
