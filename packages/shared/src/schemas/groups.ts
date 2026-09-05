/**
 * Schemi Zod per Group (Milestone 4) — unica fonte di verità per
 * validazione/DTO tra `api` e `web`. Vedi docs/technical-spec.md, sezione
 * "Interfaces and contracts", e docs/product-spec.md, FR-14.
 *
 * I Group restano volutamente flat (nessuna gerarchia, FR-14): una route
 * appartiene a zero o un Group.
 */
import { z } from "zod";

const groupNameSchema = z.string().trim().min(1, "Il nome del group è obbligatorio.");

export const createGroupRequestSchema = z.object({
  name: groupNameSchema,
});
export type CreateGroupRequest = z.infer<typeof createGroupRequestSchema>;

export const updateGroupRequestSchema = z.object({
  name: groupNameSchema,
});
export type UpdateGroupRequest = z.infer<typeof updateGroupRequestSchema>;

export const groupSchema = z.object({
  id: z.string().uuid(),
  environmentId: z.string().uuid(),
  name: z.string(),
});
export type Group = z.infer<typeof groupSchema>;

export const listGroupsResponseSchema = z.object({
  groups: z.array(groupSchema),
});
export type ListGroupsResponse = z.infer<typeof listGroupsResponseSchema>;

export const groupResponseSchema = z.object({
  group: groupSchema,
});
export type GroupResponse = z.infer<typeof groupResponseSchema>;
