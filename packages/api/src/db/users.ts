/**
 * Helper riusati sia dallo script CLI `create-user` sia dai test di
 * integrazione dell'autenticazione.
 */
import type { InferSelectModel } from "drizzle-orm";
import argon2 from "argon2";
import type { PublicUser } from "@mockme/shared";

import { db } from "./client.js";
import { users } from "./schema.js";

export interface CreateUserInput {
  email: string;
  password: string;
  displayName: string;
}

export type UserRow = InferSelectModel<typeof users>;

export async function createUser(input: CreateUserInput): Promise<UserRow> {
  const passwordHash = await argon2.hash(input.password);
  const [user] = await db
    .insert(users)
    .values({ email: input.email, passwordHash, displayName: input.displayName })
    .returning();
  return user;
}

/** Non include mai `passwordHash`. */
export function toPublicUser(user: UserRow): PublicUser {
  return {
    id: user.id,
    email: user.email,
    displayName: user.displayName,
    createdAt: user.createdAt.toISOString(),
  };
}
