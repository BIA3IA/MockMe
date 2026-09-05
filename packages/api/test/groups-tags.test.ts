/**
 * Test di integrazione CRUD di Group e Tag (Milestone 4, docs/roadmap.md
 * "Verification"): ciclo di vita CRUD completo, cancellazione di un group
 * ancora referenziato da una mock route (409 GROUP_IN_USE, comportamento
 * scelto in packages/api/src/control-plane/groups.ts), cancellazione di un
 * tag ancora in uso (rimozione automatica delle associazioni, comportamento
 * scelto in packages/api/src/control-plane/tags.ts).
 *
 * Richiede un Postgres reale, raggiungibile e migrato (stesso pattern di
 * test/auth.test.ts, M2): la suite si auto-esclude (`describe.skipIf`) se la
 * connessione fallisce.
 */
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { managementRoutes } from "../src/control-plane/management.js";
import { SESSION_COOKIE_NAME } from "../src/control-plane/session.js";
import { db } from "../src/db/client.js";
import { mockRoutes, sessions, users } from "../src/db/schema.js";
import { createUser } from "../src/db/users.js";

const TEST_EMAIL = `m4-groups-tags-test-${Date.now()}@example.test`;
const TEST_PASSWORD = "correct horse battery staple";

let dbAvailable = false;
try {
  await db.select().from(users).limit(1);
  dbAvailable = true;
} catch {
  dbAvailable = false;
}

function extractSessionCookie(res: Response): string | null {
  const setCookie = res.headers.get("set-cookie");
  if (!setCookie) return null;
  const match = new RegExp(`${SESSION_COOKIE_NAME}=[^;]+`).exec(setCookie);
  return match?.[0] ?? null;
}

interface GroupBody {
  group: { id: string; name: string };
}
interface TagBody {
  tag: { id: string; name: string };
}

describe.skipIf(!dbAvailable)("groups + tags CRUD (richiede Postgres reale)", () => {
  let createdUserId: string | null = null;
  let sessionCookie = "";
  const createdGroupIds: string[] = [];
  const createdTagIds: string[] = [];
  const createdRouteIds: string[] = [];
  const uniqueSuffix = Date.now();

  beforeAll(async () => {
    const user = await createUser({
      email: TEST_EMAIL,
      password: TEST_PASSWORD,
      displayName: "Utente di test M4",
    });
    createdUserId = user.id;

    const loginRes = await managementRoutes.request("/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: TEST_EMAIL, password: TEST_PASSWORD }),
    });
    const cookie = extractSessionCookie(loginRes);
    if (!cookie) {
      throw new Error("Login fallito nel setup del test: impossibile ottenere una sessione.");
    }
    sessionCookie = cookie;
  });

  afterAll(async () => {
    for (const id of createdRouteIds) {
      await db.delete(mockRoutes).where(eq(mockRoutes.id, id));
    }
    // I group/tag creati durante il test dovrebbero già essere stati
    // eliminati dai test stessi; questo è un cleanup difensivo in caso di
    // fallimento a metà.
    const { groups, tags } = await import("../src/db/schema.js");
    for (const id of createdGroupIds) {
      await db
        .delete(groups)
        .where(eq(groups.id, id))
        .catch(() => undefined);
    }
    for (const id of createdTagIds) {
      await db
        .delete(tags)
        .where(eq(tags.id, id))
        .catch(() => undefined);
    }
    if (createdUserId) {
      await db.delete(sessions).where(eq(sessions.userId, createdUserId));
      await db.delete(users).where(eq(users.id, createdUserId));
    }
  });

  function authedRequest(path: string, init?: RequestInit): Promise<Response> {
    return managementRoutes.request(path, {
      ...init,
      headers: { ...(init?.headers ?? {}), cookie: sessionCookie },
    });
  }

  it("rejects unauthenticated requests with 401", async () => {
    expect((await managementRoutes.request("/groups")).status).toBe(401);
    expect((await managementRoutes.request("/tags")).status).toBe(401);
  });

  it("creates, lists, renames and deletes a group", async () => {
    const createRes = await authedRequest("/groups", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: `Group M4 ${uniqueSuffix}` }),
    });
    expect(createRes.status).toBe(201);
    const createBody = (await createRes.json()) as GroupBody;
    const groupId = createBody.group.id;
    createdGroupIds.push(groupId);

    const listRes = await authedRequest("/groups");
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as { groups: GroupBody["group"][] };
    expect(listBody.groups.some((g) => g.id === groupId)).toBe(true);

    const renameRes = await authedRequest(`/groups/${groupId}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: `Group M4 renamed ${uniqueSuffix}` }),
    });
    expect(renameRes.status).toBe(200);
    const renameBody = (await renameRes.json()) as GroupBody;
    expect(renameBody.group.name).toBe(`Group M4 renamed ${uniqueSuffix}`);

    const deleteRes = await authedRequest(`/groups/${groupId}`, { method: "DELETE" });
    expect(deleteRes.status).toBe(204);
    createdGroupIds.splice(createdGroupIds.indexOf(groupId), 1);

    const getAfterDeleteRes = await authedRequest("/groups");
    const afterDeleteBody = (await getAfterDeleteRes.json()) as { groups: GroupBody["group"][] };
    expect(afterDeleteBody.groups.some((g) => g.id === groupId)).toBe(false);
  });

  it("creates, lists, renames and deletes a tag", async () => {
    const createRes = await authedRequest("/tags", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: `Tag M4 ${uniqueSuffix}` }),
    });
    expect(createRes.status).toBe(201);
    const createBody = (await createRes.json()) as TagBody;
    const tagId = createBody.tag.id;
    createdTagIds.push(tagId);

    const renameRes = await authedRequest(`/tags/${tagId}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: `Tag M4 renamed ${uniqueSuffix}` }),
    });
    expect(renameRes.status).toBe(200);
    const renameBody = (await renameRes.json()) as TagBody;
    expect(renameBody.tag.name).toBe(`Tag M4 renamed ${uniqueSuffix}`);

    const deleteRes = await authedRequest(`/tags/${tagId}`, { method: "DELETE" });
    expect(deleteRes.status).toBe(204);
    createdTagIds.splice(createdTagIds.indexOf(tagId), 1);
  });

  it("rejects an empty name with 400 VALIDATION_ERROR", async () => {
    const res = await authedRequest("/groups", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "   " }),
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: { code: string } };
    expect(body.error.code).toBe("VALIDATION_ERROR");
  });

  it("PATCH/DELETE on a non-existent group/tag id returns 404", async () => {
    const missingId = "00000000-0000-0000-0000-000000000000";
    const patchRes = await authedRequest(`/groups/${missingId}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "does not matter" }),
    });
    expect(patchRes.status).toBe(404);

    const deleteRes = await authedRequest(`/tags/${missingId}`, { method: "DELETE" });
    expect(deleteRes.status).toBe(404);
  });

  it("DELETE on a group still referenced by a mock route returns 409 GROUP_IN_USE, the group and the route are unaffected", async () => {
    const groupRes = await authedRequest("/groups", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: `Group in use ${uniqueSuffix}` }),
    });
    const groupBody = (await groupRes.json()) as GroupBody;
    const groupId = groupBody.group.id;
    createdGroupIds.push(groupId);

    const routeRes = await authedRequest("/mock-routes", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        method: "GET",
        path: `/m4-test-group-in-use-${uniqueSuffix}`,
        statusCode: 200,
        groupId,
      }),
    });
    expect(routeRes.status).toBe(201);
    const routeBody = (await routeRes.json()) as { mockRoute: { id: string; groupId: string } };
    createdRouteIds.push(routeBody.mockRoute.id);
    expect(routeBody.mockRoute.groupId).toBe(groupId);

    const deleteRes = await authedRequest(`/groups/${groupId}`, { method: "DELETE" });
    expect(deleteRes.status).toBe(409);
    const deleteBody = (await deleteRes.json()) as { error: { code: string } };
    expect(deleteBody.error.code).toBe("GROUP_IN_USE");

    // Il group e la route restano intatti dopo il tentativo fallito.
    const listRes = await authedRequest("/groups");
    const listBody = (await listRes.json()) as { groups: GroupBody["group"][] };
    expect(listBody.groups.some((g) => g.id === groupId)).toBe(true);

    const getRouteRes = await authedRequest(`/mock-routes/${routeBody.mockRoute.id}`);
    const getRouteBody = (await getRouteRes.json()) as { mockRoute: { groupId: string } };
    expect(getRouteBody.mockRoute.groupId).toBe(groupId);
  });

  it("DELETE on a tag still used by a mock route succeeds and removes only the association, leaving the route intact", async () => {
    const tagRes = await authedRequest("/tags", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: `Tag in use ${uniqueSuffix}` }),
    });
    const tagBody = (await tagRes.json()) as TagBody;
    const tagId = tagBody.tag.id;
    createdTagIds.push(tagId);

    const routeRes = await authedRequest("/mock-routes", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        method: "GET",
        path: `/m4-test-tag-in-use-${uniqueSuffix}`,
        statusCode: 200,
        tagIds: [tagId],
      }),
    });
    expect(routeRes.status).toBe(201);
    const routeBody = (await routeRes.json()) as {
      mockRoute: { id: string; tagIds: string[] };
    };
    createdRouteIds.push(routeBody.mockRoute.id);
    expect(routeBody.mockRoute.tagIds).toEqual([tagId]);

    const deleteRes = await authedRequest(`/tags/${tagId}`, { method: "DELETE" });
    expect(deleteRes.status).toBe(204);
    createdTagIds.splice(createdTagIds.indexOf(tagId), 1);

    const getRouteRes = await authedRequest(`/mock-routes/${routeBody.mockRoute.id}`);
    expect(getRouteRes.status).toBe(200);
    const getRouteBody = (await getRouteRes.json()) as { mockRoute: { tagIds: string[] } };
    expect(getRouteBody.mockRoute.tagIds).toEqual([]);
  });
});
