/**
 * Test di integrazione di Group/Tag applicati alle Mock Route e dei filtri
 * combinabili di `GET /api/mock-routes` (Milestone 4, docs/roadmap.md
 * "Verification", FR-14/FR-15): associazione/rimozione di tag su una route
 * via create/update, validazione di group/tag inesistenti, filtri
 * method+group+tag+enabled+testo (singolarmente e combinati) che
 * restituiscono esattamente il sottoinsieme atteso.
 *
 * Richiede un Postgres reale, raggiungibile e migrato (stesso pattern di
 * test/mock-routes.test.ts, M3): la suite si auto-esclude (`describe.skipIf`)
 * se la connessione fallisce.
 */
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { managementRoutes } from "../src/control-plane/management.js";
import { SESSION_COOKIE_NAME } from "../src/control-plane/session.js";
import { db } from "../src/db/client.js";
import { groups, mockRouteTags, mockRoutes, sessions, tags, users } from "../src/db/schema.js";
import { createUser } from "../src/db/users.js";

const TEST_EMAIL = `m4-mock-routes-org-test-${Date.now()}@example.test`;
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

interface MockRouteBody {
  mockRoute: {
    id: string;
    method: string;
    path: string;
    name: string | null;
    enabled: boolean;
    groupId: string | null;
    groupName: string | null;
    tagIds: string[];
    /** Necessaria per `expectedVersion` sugli update (M5, FR-21). */
    version: number;
  };
}

describe.skipIf(!dbAvailable)(
  "mock-routes: group/tag associations + combined filters (richiede Postgres reale)",
  () => {
    let createdUserId: string | null = null;
    let sessionCookie = "";
    const createdRouteIds: string[] = [];
    const createdGroupIds: string[] = [];
    const createdTagIds: string[] = [];
    const uniqueSuffix = Date.now();

    beforeAll(async () => {
      const user = await createUser({
        email: TEST_EMAIL,
        password: TEST_PASSWORD,
        displayName: "Utente di test M4 (mock-routes org)",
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
        await db.delete(mockRouteTags).where(eq(mockRouteTags.mockRouteId, id));
        await db.delete(mockRoutes).where(eq(mockRoutes.id, id));
      }
      for (const id of createdGroupIds) {
        await db.delete(groups).where(eq(groups.id, id));
      }
      for (const id of createdTagIds) {
        await db.delete(tags).where(eq(tags.id, id));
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

    it("rejects a create with a non-existent groupId with 400 INVALID_GROUP", async () => {
      const res = await authedRequest("/mock-routes", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          method: "GET",
          path: `/m4-test-invalid-group-${uniqueSuffix}`,
          statusCode: 200,
          groupId: "00000000-0000-0000-0000-000000000000",
        }),
      });
      expect(res.status).toBe(400);
      const body = (await res.json()) as { error: { code: string } };
      expect(body.error.code).toBe("INVALID_GROUP");
    });

    it("rejects a create with a non-existent tagId with 400 INVALID_TAGS", async () => {
      const res = await authedRequest("/mock-routes", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          method: "GET",
          path: `/m4-test-invalid-tag-${uniqueSuffix}`,
          statusCode: 200,
          tagIds: ["00000000-0000-0000-0000-000000000000"],
        }),
      });
      expect(res.status).toBe(400);
      const body = (await res.json()) as { error: { code: string } };
      expect(body.error.code).toBe("INVALID_TAGS");
    });

    it("associates tags on create, then adds/removes tags on update (set replacement)", async () => {
      const [tagA, tagB, tagC] = await Promise.all(
        ["A", "B", "C"].map(async (label) => {
          const res = await authedRequest("/tags", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ name: `Tag ${label} ${uniqueSuffix}` }),
          });
          const body = (await res.json()) as { tag: { id: string } };
          createdTagIds.push(body.tag.id);
          return body.tag.id;
        }),
      );

      const createRes = await authedRequest("/mock-routes", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          method: "GET",
          path: `/m4-test-tags-${uniqueSuffix}`,
          statusCode: 200,
          tagIds: [tagA, tagB],
        }),
      });
      expect(createRes.status).toBe(201);
      const createBody = (await createRes.json()) as MockRouteBody;
      const routeId = createBody.mockRoute.id;
      createdRouteIds.push(routeId);
      expect(new Set(createBody.mockRoute.tagIds)).toEqual(new Set([tagA, tagB]));

      // Replace the set: drop B, keep A, add C.
      // `expectedVersion` è obbligatorio dal M5: qui è sempre la `version`
      // restituita dalla risposta precedente (nessun conflitto atteso).
      const updateRes = await authedRequest(`/mock-routes/${routeId}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          expectedVersion: createBody.mockRoute.version,
          tagIds: [tagA, tagC],
        }),
      });
      expect(updateRes.status).toBe(200);
      const updateBody = (await updateRes.json()) as MockRouteBody;
      expect(new Set(updateBody.mockRoute.tagIds)).toEqual(new Set([tagA, tagC]));

      // Omitting tagIds on a subsequent update must not touch associations.
      const untouchedRes = await authedRequest(`/mock-routes/${routeId}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          expectedVersion: updateBody.mockRoute.version,
          name: "renamed, tags untouched",
        }),
      });
      const untouchedBody = (await untouchedRes.json()) as MockRouteBody;
      expect(new Set(untouchedBody.mockRoute.tagIds)).toEqual(new Set([tagA, tagC]));

      // Explicit empty array clears all associations.
      const clearedRes = await authedRequest(`/mock-routes/${routeId}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ expectedVersion: untouchedBody.mockRoute.version, tagIds: [] }),
      });
      const clearedBody = (await clearedRes.json()) as MockRouteBody;
      expect(clearedBody.mockRoute.tagIds).toEqual([]);
    });

    it("assigns a group and exposes groupName in the response", async () => {
      const groupRes = await authedRequest("/groups", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: `Group filters ${uniqueSuffix}` }),
      });
      const groupBody = (await groupRes.json()) as { group: { id: string; name: string } };
      createdGroupIds.push(groupBody.group.id);

      const createRes = await authedRequest("/mock-routes", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          method: "GET",
          path: `/m4-test-group-name-${uniqueSuffix}`,
          statusCode: 200,
          groupId: groupBody.group.id,
        }),
      });
      const createBody = (await createRes.json()) as MockRouteBody;
      createdRouteIds.push(createBody.mockRoute.id);
      expect(createBody.mockRoute.groupName).toBe(groupBody.group.name);
    });

    describe("combined filters", () => {
      const filterSuffix = `${uniqueSuffix}-filters`;
      let groupOneId = "";
      let groupTwoId = "";
      let tagXId = "";
      let tagYId = "";

      // Routes: a mix that lets each filter (and every combination exercised
      // below) pick out an exact, distinguishable subset.
      // R1: GET  /filters/.../alpha   group=1 tag=X enabled=true  name="Alpha"
      // R2: POST /filters/.../alpha   group=1 tag=Y enabled=true  name="Alpha POST"
      // R3: GET  /filters/.../beta    group=2 tag=X enabled=false name="Beta"
      // R4: GET  /filters/.../gamma   group=null tag=none enabled=true name="Gamma search target"
      const routeIds: Record<string, string> = {};

      beforeAll(async () => {
        const [groupOneRes, groupTwoRes, tagXRes, tagYRes] = await Promise.all([
          authedRequest("/groups", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ name: `Filter Group One ${filterSuffix}` }),
          }),
          authedRequest("/groups", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ name: `Filter Group Two ${filterSuffix}` }),
          }),
          authedRequest("/tags", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ name: `Filter Tag X ${filterSuffix}` }),
          }),
          authedRequest("/tags", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ name: `Filter Tag Y ${filterSuffix}` }),
          }),
        ]);
        groupOneId = ((await groupOneRes.json()) as { group: { id: string } }).group.id;
        groupTwoId = ((await groupTwoRes.json()) as { group: { id: string } }).group.id;
        tagXId = ((await tagXRes.json()) as { tag: { id: string } }).tag.id;
        tagYId = ((await tagYRes.json()) as { tag: { id: string } }).tag.id;
        createdGroupIds.push(groupOneId, groupTwoId);
        createdTagIds.push(tagXId, tagYId);

        const specs = [
          {
            key: "r1",
            method: "GET",
            path: `/filters-${filterSuffix}/alpha`,
            name: "Alpha",
            groupId: groupOneId,
            tagIds: [tagXId],
            enabled: true,
          },
          {
            key: "r2",
            method: "POST",
            path: `/filters-${filterSuffix}/alpha`,
            name: "Alpha POST",
            groupId: groupOneId,
            tagIds: [tagYId],
            enabled: true,
          },
          {
            key: "r3",
            method: "GET",
            path: `/filters-${filterSuffix}/beta`,
            name: "Beta",
            groupId: groupTwoId,
            tagIds: [tagXId],
            enabled: false,
          },
          {
            key: "r4",
            method: "GET",
            path: `/filters-${filterSuffix}/gamma`,
            name: "Gamma search target",
            groupId: null,
            tagIds: [],
            enabled: true,
          },
        ] as const;

        for (const spec of specs) {
          const res = await authedRequest("/mock-routes", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              method: spec.method,
              path: spec.path,
              name: spec.name,
              statusCode: 200,
              groupId: spec.groupId,
              tagIds: spec.tagIds,
              enabled: spec.enabled,
            }),
          });
          expect(res.status).toBe(201);
          const body = (await res.json()) as MockRouteBody;
          routeIds[spec.key] = body.mockRoute.id;
          createdRouteIds.push(body.mockRoute.id);
        }
      });

      async function fetchIds(query: string): Promise<Set<string>> {
        const res = await authedRequest(`/mock-routes?${query}`);
        expect(res.status).toBe(200);
        const body = (await res.json()) as { mockRoutes: { id: string }[] };
        // Restrict to the routes created by this describe block, so the
        // assertions are exact even if other tests in this file (or a
        // concurrent run) left routes around in the same environment.
        const relevantIds = new Set(Object.values(routeIds));
        return new Set(body.mockRoutes.map((r) => r.id).filter((id) => relevantIds.has(id)));
      }

      it("filters by method alone", async () => {
        expect(await fetchIds(`method=POST`)).toEqual(new Set([routeIds.r2]));
      });

      it("filters by groupId alone", async () => {
        expect(await fetchIds(`groupId=${groupOneId}`)).toEqual(
          new Set([routeIds.r1, routeIds.r2]),
        );
      });

      it("filters by a single tagId alone", async () => {
        expect(await fetchIds(`tagId=${tagXId}`)).toEqual(new Set([routeIds.r1, routeIds.r3]));
      });

      it("filters by multiple comma-separated tagIds with OR semantics", async () => {
        expect(await fetchIds(`tagId=${tagXId},${tagYId}`)).toEqual(
          new Set([routeIds.r1, routeIds.r2, routeIds.r3]),
        );
      });

      it("filters by enabled=false alone", async () => {
        expect(await fetchIds(`enabled=false`)).toEqual(new Set([routeIds.r3]));
      });

      it("filters by free-text search on name/path", async () => {
        expect(await fetchIds(`q=Gamma`)).toEqual(new Set([routeIds.r4]));
        expect(await fetchIds(`q=alpha`)).toEqual(new Set([routeIds.r1, routeIds.r2]));
      });

      it("combines method + group + tag + enabled + text with AND semantics", async () => {
        // Only r1 matches all five constraints at once.
        const query = [
          `method=GET`,
          `groupId=${groupOneId}`,
          `tagId=${tagXId}`,
          `enabled=true`,
          `q=Alpha`,
        ].join("&");
        expect(await fetchIds(query)).toEqual(new Set([routeIds.r1]));
      });

      it("returns an empty subset when a combination matches nothing", async () => {
        const query = [`groupId=${groupTwoId}`, `enabled=true`].join("&");
        expect(await fetchIds(query)).toEqual(new Set());
      });
    });
  },
);
