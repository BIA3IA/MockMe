/**
 * Concorrenza ottimistica sugli update di Mock Route (Milestone 5, FR-21;
 * docs/product-spec.md, flow "Modifica concorrente").
 *
 * Differenza deliberata rispetto alle altre suite: qui le richieste passano
 * per un **server HTTP reale** (`@hono/node-server` su porta effimera) e per
 * `fetch` globale, non per `app.request(...)`. Serve a esercitare l'atomicità
 * vera a livello di Postgres con richieste realmente concorrenti (`Promise.all`
 * di fetch indipendenti, connessioni distinte dal pool), non solo la logica
 * applicativa in isolamento: l'invariante da provare — "due update partiti
 * dalla stessa `version` non possono vincere entrambi" — è una proprietà del
 * DB, non del codice.
 *
 * Richiede un Postgres reale, raggiungibile e migrato (stesso pattern di
 * test/mock-routes.test.ts): la suite si auto-esclude (`describe.skipIf`) se
 * la connessione fallisce.
 */
import { serve, type ServerType } from "@hono/node-server";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { managementRoutes } from "../src/control-plane/management.js";
import { SESSION_COOKIE_NAME } from "../src/control-plane/session.js";
import { db } from "../src/db/client.js";
import { mockRoutes, sessions, users } from "../src/db/schema.js";
import { createUser } from "../src/db/users.js";

const TEST_EMAIL = `m5-optimistic-test-${Date.now()}@example.test`;
const TEST_PASSWORD = "correct horse battery staple";

let dbAvailable = false;
try {
  await db.select().from(users).limit(1);
  dbAvailable = true;
} catch {
  dbAvailable = false;
}

interface MockRouteBody {
  mockRoute: {
    id: string;
    name: string | null;
    enabled: boolean;
    statusCode: number;
    version: number;
  };
}

interface ApiErrorBody {
  error: { code: string; message: string; details?: { currentVersion?: number } };
}

describe.skipIf(!dbAvailable)(
  "concorrenza ottimistica su PATCH /api/mock-routes/:id (server HTTP reale + Postgres reale)",
  () => {
    let server: ServerType | null = null;
    let baseUrl = "";
    let createdUserId: string | null = null;
    let sessionCookie = "";
    const createdRouteIds: string[] = [];
    const uniqueSuffix = Date.now();

    beforeAll(async () => {
      // Stesso montaggio della produzione (src/index.ts): Management API
      // sotto il prefisso /api.
      const app = new Hono();
      app.route("/api", managementRoutes);

      baseUrl = await new Promise<string>((resolve) => {
        server = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" }, (info) => {
          resolve(`http://127.0.0.1:${info.port}`);
        });
      });

      const user = await createUser({
        email: TEST_EMAIL,
        password: TEST_PASSWORD,
        displayName: "Utente di test M5",
      });
      createdUserId = user.id;

      const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: TEST_EMAIL, password: TEST_PASSWORD }),
      });
      const setCookie = loginRes.headers.get("set-cookie");
      const match = setCookie ? new RegExp(`${SESSION_COOKIE_NAME}=[^;]+`).exec(setCookie) : null;
      if (!match) {
        throw new Error("Login fallito nel setup del test: impossibile ottenere una sessione.");
      }
      sessionCookie = match[0];
    });

    afterAll(async () => {
      for (const id of createdRouteIds) {
        await db.delete(mockRoutes).where(eq(mockRoutes.id, id));
      }
      if (createdUserId) {
        await db.delete(sessions).where(eq(sessions.userId, createdUserId));
        await db.delete(users).where(eq(users.id, createdUserId));
      }
      if (server) {
        await new Promise<void>((resolve, reject) => {
          server!.close((error) => (error ? reject(error) : resolve()));
        });
      }
    });

    function authedFetch(path: string, init?: RequestInit): Promise<Response> {
      return fetch(`${baseUrl}${path}`, {
        ...init,
        headers: {
          ...(init?.headers as Record<string, string> | undefined),
          cookie: sessionCookie,
        },
      });
    }

    function patchRoute(id: string, body: unknown): Promise<Response> {
      return authedFetch(`/api/mock-routes/${id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    }

    async function createRoute(label: string): Promise<MockRouteBody["mockRoute"]> {
      const res = await authedFetch("/api/mock-routes", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          method: "GET",
          path: `/m5-${label}-${uniqueSuffix}`,
          name: `M5 ${label}`,
          statusCode: 200,
        }),
      });
      expect(res.status).toBe(201);
      const body = (await res.json()) as MockRouteBody;
      createdRouteIds.push(body.mockRoute.id);
      expect(body.mockRoute.version).toBe(0);
      return body.mockRoute;
    }

    async function readRoute(id: string): Promise<MockRouteBody["mockRoute"]> {
      const res = await authedFetch(`/api/mock-routes/${id}`);
      expect(res.status).toBe(200);
      return ((await res.json()) as MockRouteBody).mockRoute;
    }

    it("accepts an update carrying the current version and increments it by exactly 1", async () => {
      const route = await createRoute("happy");

      const res = await patchRoute(route.id, {
        expectedVersion: route.version,
        name: "aggiornata una volta",
      });
      expect(res.status).toBe(200);
      const body = (await res.json()) as MockRouteBody;
      expect(body.mockRoute.name).toBe("aggiornata una volta");
      expect(body.mockRoute.version).toBe(route.version + 1);

      // Un secondo update in sequenza, con la versione appena restituita,
      // deve riuscire a sua volta: il controllo non è "una volta sola".
      const secondRes = await patchRoute(route.id, {
        expectedVersion: body.mockRoute.version,
        name: "aggiornata due volte",
      });
      expect(secondRes.status).toBe(200);
      const secondBody = (await secondRes.json()) as MockRouteBody;
      expect(secondBody.mockRoute.version).toBe(route.version + 2);
      expect((await readRoute(route.id)).name).toBe("aggiornata due volte");
    });

    it("rejects two truly concurrent updates from the same base version: one wins, the other gets 409 STALE_VERSION", async () => {
      const route = await createRoute("concurrent");

      // Due richieste HTTP reali, in volo insieme, entrambe basate su
      // `version = 0`: è lo scenario esatto del flow "Modifica concorrente".
      const [resA, resB] = await Promise.all([
        patchRoute(route.id, { expectedVersion: route.version, name: "scritta da A" }),
        patchRoute(route.id, { expectedVersion: route.version, name: "scritta da B" }),
      ]);

      const statuses = [resA.status, resB.status].sort((a, b) => a - b);
      expect(statuses).toEqual([200, 409]);

      const winnerRes = resA.status === 200 ? resA : resB;
      const loserRes = resA.status === 200 ? resB : resA;

      const winnerBody = (await winnerRes.json()) as MockRouteBody;
      expect(winnerBody.mockRoute.version).toBe(route.version + 1);

      const loserBody = (await loserRes.json()) as ApiErrorBody;
      expect(loserBody.error.code).toBe("STALE_VERSION");
      // `currentVersion` deve indicare dove ripartire: la versione scritta dal
      // vincitore, non quella (ormai stale) di partenza.
      expect(loserBody.error.details?.currentVersion).toBe(route.version + 1);

      // Nessuna sovrascrittura invisibile: sul DB resta esattamente lo stato
      // del vincitore, e la versione è avanzata di 1 sola unità.
      const persisted = await readRoute(route.id);
      expect(persisted.name).toBe(winnerBody.mockRoute.name);
      expect(persisted.version).toBe(route.version + 1);
    });

    it("lets exactly one of five concurrent updates win, repeatedly (no flaky double-write window)", async () => {
      const route = await createRoute("stampede");
      let currentVersion = route.version;

      for (let round = 0; round < 3; round += 1) {
        const baseVersion = currentVersion;
        const responses = await Promise.all(
          Array.from({ length: 5 }, (_, index) =>
            patchRoute(route.id, {
              expectedVersion: baseVersion,
              name: `round ${round} attempt ${index}`,
            }),
          ),
        );

        const ok = responses.filter((res) => res.status === 200);
        const conflicts = responses.filter((res) => res.status === 409);
        expect(ok).toHaveLength(1);
        expect(conflicts).toHaveLength(4);

        for (const res of conflicts) {
          const body = (await res.json()) as ApiErrorBody;
          expect(body.error.code).toBe("STALE_VERSION");
          expect(body.error.details?.currentVersion).toBe(baseVersion + 1);
        }

        const winner = (await ok[0].json()) as MockRouteBody;
        expect(winner.mockRoute.version).toBe(baseVersion + 1);

        const persisted = await readRoute(route.id);
        expect(persisted.version).toBe(baseVersion + 1);
        expect(persisted.name).toBe(winner.mockRoute.name);
        currentVersion = persisted.version;
      }
    });

    it("rejects a sequentially stale update and accepts the retry after reloading the current version", async () => {
      const route = await createRoute("retry");

      const firstRes = await patchRoute(route.id, {
        expectedVersion: route.version,
        statusCode: 201,
      });
      expect(firstRes.status).toBe(200);

      // Secondo client, ancora fermo alla versione iniziale.
      const staleRes = await patchRoute(route.id, {
        expectedVersion: route.version,
        statusCode: 202,
      });
      expect(staleRes.status).toBe(409);
      const staleBody = (await staleRes.json()) as ApiErrorBody;
      expect(staleBody.error.code).toBe("STALE_VERSION");
      expect(staleBody.error.details?.currentVersion).toBe(route.version + 1);

      // La scrittura rifiutata non deve aver lasciato traccia.
      const afterConflict = await readRoute(route.id);
      expect(afterConflict.statusCode).toBe(201);
      expect(afterConflict.version).toBe(route.version + 1);

      // Ricaricato lo stato corrente, il retry passa (flow di recupero della UI).
      const retryRes = await patchRoute(route.id, {
        expectedVersion: afterConflict.version,
        statusCode: 202,
      });
      expect(retryRes.status).toBe(200);
      expect((await readRoute(route.id)).statusCode).toBe(202);
    });

    it("rejects an update whose expectedVersion is ahead of the persisted one, without writing", async () => {
      const route = await createRoute("ahead");

      const res = await patchRoute(route.id, {
        expectedVersion: route.version + 7,
        name: "non deve essere scritta",
      });
      expect(res.status).toBe(409);
      const body = (await res.json()) as ApiErrorBody;
      expect(body.error.code).toBe("STALE_VERSION");
      expect(body.error.details?.currentVersion).toBe(route.version);

      const persisted = await readRoute(route.id);
      expect(persisted.name).toBe(route.name);
      expect(persisted.version).toBe(route.version);
    });

    it("answers 404 (not 409) for an update targeting a route that does not exist", async () => {
      const res = await patchRoute("00000000-0000-4000-8000-000000000000", {
        expectedVersion: 0,
        name: "inesistente",
      });
      expect(res.status).toBe(404);
      const body = (await res.json()) as ApiErrorBody;
      expect(body.error.code).toBe("MOCK_ROUTE_NOT_FOUND");
    });

    it("answers 400 VALIDATION_ERROR when expectedVersion is missing, so no client can bypass the check", async () => {
      const route = await createRoute("missing-version");

      const res = await patchRoute(route.id, { name: "senza expectedVersion" });
      expect(res.status).toBe(400);
      const body = (await res.json()) as ApiErrorBody;
      expect(body.error.code).toBe("VALIDATION_ERROR");

      // La route non deve essere stata toccata.
      const persisted = await readRoute(route.id);
      expect(persisted.name).toBe(route.name);
      expect(persisted.version).toBe(route.version);
    });
  },
);
