/**
 * Test di integrazione del Milestone 7: gli esempi concreti del product-spec
 * sui placeholder, riprodotti **attraverso una richiesta HTTP reale al Mock
 * Gateway** (docs/roadmap.md, Milestone 7 "Verification" e "Completion
 * criteria"), non chiamando il resolver in isolamento (quello è coperto da
 * test/placeholder-resolver.test.ts).
 *
 * Il percorso esercitato è quello reale end-to-end: Dynamic Rule creata via
 * `POST /api/dynamic-rules` (compile-gate incluso) → Mock Route con
 * `responseBodyTemplate` contenente `{{name}}` creata via
 * `POST /api/mock-routes` → invalidazione della router-cache → richiesta sul
 * Gateway → esecuzione reale della rule dentro isolated-vm.
 *
 * Richiede un Postgres reale, raggiungibile e migrato: stesso pattern di
 * test/mock-routes.test.ts (`describe.skipIf`), così `pnpm -r test` resta
 * eseguibile anche senza DB.
 */
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { managementRoutes } from "../src/control-plane/management.js";
import { SESSION_COOKIE_NAME } from "../src/control-plane/session.js";
import { db } from "../src/db/client.js";
import { dynamicRules, mockRoutes, sessions, users } from "../src/db/schema.js";
import { createUser } from "../src/db/users.js";
import { gatewayRoutes } from "../src/runtime/gateway.js";

const TEST_EMAIL = `m7-placeholders-test-${Date.now()}@example.test`;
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

interface GatewayErrorBody {
  error: { code: string; message: string; details?: { ruleName?: string; ruleErrorCode?: string } };
}

describe.skipIf(!dbAvailable)(
  "placeholder resolution nel Mock Gateway (richiede Postgres reale)",
  () => {
    let createdUserId: string | null = null;
    let sessionCookie = "";
    const createdRouteIds: string[] = [];
    const createdRuleIds: string[] = [];

    // Suffisso univoco per esecuzione: path e nomi di rule non devono collidere
    // con l'indice unico parziale delle route né con l'unicità dei nomi di rule
    // se un run precedente si è interrotto prima della pulizia.
    const suffix = Date.now();

    beforeAll(async () => {
      const user = await createUser({
        email: TEST_EMAIL,
        password: TEST_PASSWORD,
        displayName: "Utente di test M7",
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
      for (const id of createdRuleIds) {
        await db.delete(dynamicRules).where(eq(dynamicRules.id, id));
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

    async function createRule(name: string, sourceTs: string): Promise<void> {
      const res = await authedRequest("/dynamic-rules", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name, sourceTs }),
      });
      expect(res.status).toBe(201);
      const body = (await res.json()) as { dynamicRule: { id: string } };
      createdRuleIds.push(body.dynamicRule.id);
    }

    async function createRoute(input: {
      method: string;
      path: string;
      statusCode?: number;
      responseHeaders?: Record<string, string>;
      responseBodyTemplate?: unknown;
    }): Promise<string> {
      const res = await authedRequest("/mock-routes", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ statusCode: 200, ...input }),
      });
      expect(res.status).toBe(201);
      const body = (await res.json()) as { mockRoute: { id: string } };
      createdRouteIds.push(body.mockRoute.id);
      return body.mockRoute.id;
    }

    it("whole-match da params.id: il tipo restituito dalla rule è preservato nel JSON servito", async () => {
      const ruleName = `m7UserId${suffix}`;
      await createRule(ruleName, "return Number(request.params.id);");
      const path = `/m7-users-${suffix}/:id`;

      await createRoute({
        method: "GET",
        path,
        responseBodyTemplate: { userId: `{{${ruleName}}}`, source: "params" },
      });

      const res = await gatewayRoutes.request(`/m7-users-${suffix}/42`);
      expect(res.status).toBe(200);

      // Assert anche sul testo grezzo: `42` **senza virgolette** è la prova che
      // il nodo è stato sostituito con il valore grezzo della rule e non con la
      // sua stringificazione. (L'ordine delle chiavi non è asseribile: il
      // template è persistito in una colonna `jsonb`, che normalizza l'ordine.)
      const raw = await res.text();
      expect(raw).toMatch(/"userId":42(,|})/);
      expect(JSON.parse(raw)).toEqual({ userId: 42, source: "params" });
    });

    it('interpolazione da request.body.username: "Hello {{username}}" (flow "Creare una route dinamica")', async () => {
      const ruleName = `m7Username${suffix}`;
      await createRule(
        ruleName,
        "const body = request.body as { username?: string } | null;\nreturn body?.username ?? 'ospite';",
      );
      const path = `/m7-login-${suffix}`;

      await createRoute({
        method: "POST",
        path,
        responseBodyTemplate: { message: `Hello {{${ruleName}}}` },
      });

      const res = await gatewayRoutes.request(path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ username: "Bianca" }),
      });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ message: "Hello Bianca" });

      // Stessa route, body diverso → risposta diversa (FR-09/FR-10: la risposta
      // dipende davvero dalla richiesta, non è precalcolata).
      const otherRes = await gatewayRoutes.request(path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ username: "Aurora" }),
      });
      expect(await otherRes.json()).toEqual({ message: "Hello Aurora" });

      // Body assente o non JSON: `body` è `null` nel contesto, la richiesta non
      // fallisce per questo motivo.
      const noBodyRes = await gatewayRoutes.request(path, {
        method: "POST",
        headers: { "content-type": "text/plain" },
        body: "non-json",
      });
      expect(noBodyRes.status).toBe(200);
      expect(await noBodyRes.json()).toEqual({ message: "Hello ospite" });
    });

    it("whole-match che restituisce un oggetto: JSON nidificato reale, non '[object Object]'", async () => {
      const ruleName = `m7CurrentUser${suffix}`;
      await createRule(ruleName, `return { id: 42, name: "Bianca" };`);
      const path = `/m7-me-${suffix}`;

      await createRoute({
        method: "GET",
        path,
        responseBodyTemplate: { user: `{{${ruleName}}}` },
      });

      const res = await gatewayRoutes.request(path);
      expect(res.status).toBe(200);

      const raw = await res.text();
      expect(raw).not.toContain("[object Object]");
      expect(JSON.parse(raw)).toEqual({ user: { id: 42, name: "Bianca" } });

      const parsed = JSON.parse(raw) as { user: unknown };
      expect(typeof parsed.user).toBe("object");
    });

    it("placeholder che referenzia una rule inesistente: errore controllato, nessun placeholder letterale", async () => {
      const path = `/m7-unknown-rule-${suffix}`;
      await createRoute({
        method: "GET",
        path,
        responseBodyTemplate: { value: `{{m7DoesNotExist${suffix}}}` },
      });

      const res = await gatewayRoutes.request(path);
      expect(res.status).toBe(500);

      const body = (await res.json()) as GatewayErrorBody & { value?: unknown };
      // Nessun body di mock viene servito: né risolto, né con il placeholder
      // lasciato letterale al suo posto.
      expect(body).not.toHaveProperty("value");
      expect(body.error.code).toBe("UNKNOWN_RULE");
      expect(body.error.details?.ruleName).toBe(`m7DoesNotExist${suffix}`);
      // Il nome della rule mancante compare nel messaggio d'errore: è
      // l'informazione che rende il problema correggibile.
      expect(body.error.message).toContain(`m7DoesNotExist${suffix}`);
    });

    it("rule che va in errore a runtime: errore controllato, processo integro, altre route ancora servite", async () => {
      const failingRuleName = `m7Boom${suffix}`;
      await createRule(failingRuleName, `throw new Error("esplosione controllata");`);
      const failingPath = `/m7-boom-${suffix}`;
      await createRoute({
        method: "GET",
        path: failingPath,
        responseBodyTemplate: { value: `{{${failingRuleName}}}` },
      });

      const healthyRuleName = `m7Healthy${suffix}`;
      await createRule(healthyRuleName, "return 1;");
      const healthyPath = `/m7-healthy-${suffix}`;
      await createRoute({
        method: "GET",
        path: healthyPath,
        responseBodyTemplate: { value: `{{${healthyRuleName}}}` },
      });

      const failingRes = await gatewayRoutes.request(failingPath);
      expect(failingRes.status).toBe(500);
      const failingBody = (await failingRes.json()) as GatewayErrorBody;
      expect(failingBody.error.code).toBe("RULE_EXECUTION_ERROR");
      expect(failingBody.error.details?.ruleName).toBe(failingRuleName);
      expect(failingBody.error.details?.ruleErrorCode).toBe("RULE_RUNTIME_ERROR");
      expect(failingBody.error.message).toContain("esplosione controllata");

      // Subito dopo il fallimento, nello stesso test: un'altra route dinamica
      // continua a essere servita normalmente (FR-12, nessuno stato condiviso
      // tra invocazioni).
      const healthyRes = await gatewayRoutes.request(healthyPath);
      expect(healthyRes.status).toBe(200);
      expect(await healthyRes.json()).toEqual({ value: 1 });

      // E la route che fallisce continua a fallire in modo identico, non in modo
      // progressivamente peggiore.
      const failingAgainRes = await gatewayRoutes.request(failingPath);
      expect(failingAgainRes.status).toBe(500);
    });

    it("una route completamente statica risponde esattamente come prima di M7", async () => {
      const path = `/m7-static-${suffix}`;
      const routeId = await createRoute({
        method: "GET",
        path,
        statusCode: 201,
        responseHeaders: { "x-mockme": "static" },
        responseBodyTemplate: { status: "ok", nested: { n: 1, list: [true, null] } },
      });

      // Il template così com'è persistito (l'ordine delle chiavi è quello
      // normalizzato da `jsonb`, non quello scritto qui sopra).
      const storedRes = await authedRequest(`/mock-routes/${routeId}`);
      const stored = (await storedRes.json()) as { mockRoute: { responseBodyTemplate: unknown } };

      const res = await gatewayRoutes.request(path);
      expect(res.status).toBe(201);
      expect(res.headers.get("x-mockme")).toBe("static");
      // Byte per byte il template salvato: nessuna ricostruzione, nessun
      // riordino, nessuna esecuzione di rule per una route senza placeholder.
      expect(await res.text()).toBe(JSON.stringify(stored.mockRoute.responseBodyTemplate));
    });

    it("più occorrenze della stessa rule vengono eseguite indipendentemente ad ogni richiesta", async () => {
      const ruleName = `m7Timestamp${suffix}`;
      await createRule(ruleName, "return timestamp;");
      const path = `/m7-timestamps-${suffix}`;
      await createRoute({
        method: "GET",
        path,
        responseBodyTemplate: { a: `{{${ruleName}}}`, b: `{{${ruleName}}}` },
      });

      const res = await gatewayRoutes.request(path);
      expect(res.status).toBe(200);
      const body = (await res.json()) as { a: string; b: string };
      // Stesso contesto → stesso valore, ma entrambe le occorrenze sono state
      // risolte davvero (nessun placeholder residuo, nessun `undefined`).
      expect(typeof body.a).toBe("string");
      expect(body.a).toBe(body.b);
      expect(Number.isNaN(Date.parse(body.a))).toBe(false);
    });

    it("aggiornare il sorgente di una rule si riflette immediatamente sul Gateway", async () => {
      const ruleName = `m7Versioned${suffix}`;
      const createRes = await authedRequest("/dynamic-rules", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: ruleName, sourceTs: `return "prima";` }),
      });
      expect(createRes.status).toBe(201);
      const created = (await createRes.json()) as {
        dynamicRule: { id: string; version: number };
      };
      createdRuleIds.push(created.dynamicRule.id);

      const path = `/m7-versioned-${suffix}`;
      await createRoute({ method: "GET", path, responseBodyTemplate: { v: `{{${ruleName}}}` } });

      expect(await (await gatewayRoutes.request(path)).json()).toEqual({ v: "prima" });

      const patchRes = await authedRequest(`/dynamic-rules/${created.dynamicRule.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          expectedVersion: created.dynamicRule.version,
          sourceTs: `return "dopo";`,
        }),
      });
      expect(patchRes.status).toBe(200);

      expect(await (await gatewayRoutes.request(path)).json()).toEqual({ v: "dopo" });

      // Cancellata la rule, il placeholder non torna letterale: diventa un
      // errore di configurazione esplicito.
      const deleteRes = await authedRequest(`/dynamic-rules/${created.dynamicRule.id}`, {
        method: "DELETE",
      });
      expect(deleteRes.status).toBe(204);

      const afterDeleteRes = await gatewayRoutes.request(path);
      expect(afterDeleteRes.status).toBe(500);
      const afterDeleteBody = (await afterDeleteRes.json()) as GatewayErrorBody;
      expect(afterDeleteBody.error.code).toBe("UNKNOWN_RULE");
    });
  },
);
