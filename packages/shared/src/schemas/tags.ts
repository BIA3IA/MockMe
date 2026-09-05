/**
 * Schemi Zod per Tag (Milestone 4) — stesso pattern di `groups.ts`, unica
 * fonte di verità per validazione/DTO tra `api` e `web`. Vedi
 * docs/technical-spec.md, sezione "Interfaces and contracts", e
 * docs/product-spec.md, FR-14.
 *
 * A differenza del Group (organizzazione primaria, una sola per route), i
 * Tag sono pensati come trasversali: una route può averne zero o più (vedi
 * anche `packages/api/src/control-plane/tags.ts` per la scelta,
 * conseguente, di non bloccare la cancellazione di un tag ancora in uso).
 */
import { z } from "zod";

const tagNameSchema = z.string().trim().min(1, "Il nome del tag è obbligatorio.");

export const createTagRequestSchema = z.object({
  name: tagNameSchema,
});
export type CreateTagRequest = z.infer<typeof createTagRequestSchema>;

export const updateTagRequestSchema = z.object({
  name: tagNameSchema,
});
export type UpdateTagRequest = z.infer<typeof updateTagRequestSchema>;

export const tagSchema = z.object({
  id: z.string().uuid(),
  environmentId: z.string().uuid(),
  name: z.string(),
});
export type Tag = z.infer<typeof tagSchema>;

export const listTagsResponseSchema = z.object({
  tags: z.array(tagSchema),
});
export type ListTagsResponse = z.infer<typeof listTagsResponseSchema>;

export const tagResponseSchema = z.object({
  tag: tagSchema,
});
export type TagResponse = z.infer<typeof tagResponseSchema>;
