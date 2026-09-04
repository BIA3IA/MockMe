/**
 * Schemi Zod per l'autenticazione — unica fonte di verità per validazione/DTO
 * tra `api` (validator `@hono/zod-validator`) e `web` (form di login).
 * Vedi docs/technical-spec.md, sezione "Interfaces and contracts".
 */
import { z } from "zod";

export const loginRequestSchema = z.object({
  email: z.string().email("Email non valida."),
  password: z.string().min(1, "La password è obbligatoria."),
});
export type LoginRequest = z.infer<typeof loginRequestSchema>;

/** Utente pubblico: mai include `passwordHash`. */
export const publicUserSchema = z.object({
  id: z.string().uuid(),
  email: z.string().email(),
  displayName: z.string(),
  createdAt: z.string(),
});
export type PublicUser = z.infer<typeof publicUserSchema>;

export const loginResponseSchema = z.object({
  user: publicUserSchema,
});
export type LoginResponse = z.infer<typeof loginResponseSchema>;

export const meResponseSchema = z.object({
  user: publicUserSchema,
});
export type MeResponse = z.infer<typeof meResponseSchema>;

/** Forma errore standard (technical-spec, "Interfaces and contracts"). */
export const errorResponseSchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    details: z.unknown().optional(),
  }),
});
export type ErrorResponseBody = z.infer<typeof errorResponseSchema>;
