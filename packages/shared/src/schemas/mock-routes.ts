/**
 * Schemi Zod per le Mock Route — unica fonte di verità per validazione/DTO
 * tra `api` (validator `@hono/zod-validator`) e `web` (form di
 * creazione/modifica). Vedi docs/technical-spec.md, sezione "Interfaces and
 * contracts", e docs/product-spec.md, FR-02..FR-07, FR-14..FR-17.
 *
 * A partire dal Milestone 4: `groupId` è validato per formato (esistenza
 * verificata lato API), `tagIds` associa Tag multipli (FR-14), e
 * `listMockRoutesQuerySchema` valida i filtri combinabili della dashboard
 * (FR-15). Dynamic Rules non fanno parte di questo milestone (arrivano in
 * M6/M7).
 */
import { z } from "zod";

import { expectedVersionSchema } from "./concurrency.js";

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

/** Elenco di Tag associati a una route (FR-14): assente/omesso su create → nessun tag. */
const tagIdsSchema = z.array(z.string().uuid()).optional();

export const createMockRouteRequestSchema = z.object({
  method: httpMethodSchema,
  path: mockRoutePathSchema,
  name: z.string().trim().min(1, "Il nome non può essere vuoto.").optional(),
  statusCode: statusCodeSchema.default(200),
  responseHeaders: responseHeadersSchema.default({}),
  responseBodyTemplate: responseBodyTemplateSchema.optional(),
  enabled: z.boolean().default(true),
  groupId: z.string().uuid().nullable().optional(),
  tagIds: tagIdsSchema,
});
export type CreateMockRouteRequest = z.infer<typeof createMockRouteRequestSchema>;

/**
 * Update parziale: ogni campo è indipendentemente opzionale (un campo assente
 * significa "non modificare", non "ripristina il default" — per questo non è
 * definito come `.partial()` di `createMockRouteRequestSchema`, che avrebbe
 * reso più ambigua l'interazione con i `.default(...)` dei singoli campi).
 *
 * `expectedVersion` (Milestone 5, FR-21) è l'unico campo **obbligatorio**: è
 * la `version` che il client crede corrente, usata dal DB come guardia
 * atomica dell'update (vedi ./concurrency.ts per la motivazione di non
 * renderlo opzionale né dotato di default).
 *
 * `tagIds` segue la stessa convenzione "assente = non modificare" degli
 * altri campi: un array esplicito (anche vuoto `[]`) sostituisce l'intero
 * set di associazioni, l'assenza del campo lascia le associazioni esistenti
 * invariate.
 */
export const updateMockRouteRequestSchema = z.object({
  expectedVersion: expectedVersionSchema,
  method: httpMethodSchema.optional(),
  path: mockRoutePathSchema.optional(),
  name: z.string().trim().min(1, "Il nome non può essere vuoto.").nullable().optional(),
  statusCode: statusCodeSchema.optional(),
  responseHeaders: responseHeadersSchema.optional(),
  responseBodyTemplate: responseBodyTemplateSchema.nullable().optional(),
  enabled: z.boolean().optional(),
  groupId: z.string().uuid().nullable().optional(),
  tagIds: tagIdsSchema,
});
export type UpdateMockRouteRequest = z.infer<typeof updateMockRouteRequestSchema>;

/**
 * Rappresentazione JSON di una Mock Route così come restituita dalla
 * Management API. `groupName` (denormalizzato, comodo per la dashboard) è
 * `null` sia quando `groupId` è `null` sia — difesa in profondità, non
 * dovrebbe accadere con l'FK in vigore — se il group referenziato non
 * esistesse più. `tagIds` riflette lo stato corrente di `mock_route_tags`.
 */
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
  groupName: z.string().nullable(),
  tagIds: z.array(z.string().uuid()),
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

/**
 * Filtri combinabili (AND) di `GET /api/mock-routes` (FR-15). Convenzioni:
 * - `tagId` è una lista di UUID di Tag separata da virgola in un unico
 *   parametro (es. `?tagId=uuid1,uuid2`), non un parametro ripetuto: più
 *   semplice da validare con Zod e da costruire lato client di un
 *   `URLSearchParams` singolo. Una route matcha se ha **almeno uno** dei tag
 *   indicati (OR sui tag, AND con gli altri filtri).
 * - `enabled` è la stringa `"true"`/`"false"` (i parametri di query sono
 *   sempre stringhe): il boolean risultante è nel tipo inferito qui sotto
 *   solo dopo il parsing lato API.
 * - `q` cerca case-insensitive in `path` e `name` (OR tra i due campi).
 */
export const listMockRoutesQuerySchema = z.object({
  method: httpMethodSchema.optional(),
  groupId: z.string().uuid("groupId non valido.").optional(),
  tagId: z
    .string()
    .optional()
    .transform((value) =>
      value === undefined
        ? undefined
        : value
            .split(",")
            .map((part) => part.trim())
            .filter((part) => part.length > 0),
    )
    .refine(
      (ids) => ids === undefined || ids.every((id) => z.string().uuid().safeParse(id).success),
      { message: "tagId deve essere un UUID o una lista di UUID separati da virgola." },
    ),
  enabled: z.enum(["true", "false"]).optional(),
  q: z.string().trim().min(1, "Il parametro di ricerca 'q' non può essere vuoto.").optional(),
});
export type ListMockRoutesQuery = z.infer<typeof listMockRoutesQuerySchema>;
