/**
 * Test di integrazione del CRUD Dynamic Rule (Milestone 6, docs/roadmap.md
 * "Verification"): ciclo di vita completo attraverso la Management API,
 * compile-gate applicato su create e update (`422 RULE_COMPILE_ERROR`),
 * unicità `(environmentId, name)` (`409 DUPLICATE_RULE_NAME`) e riuso della
 * concorrenza ottimistica di M5 (`409 STALE_VERSION`).
 *
 * Le proprietà di sicurezza del motore di esecuzione **non** sono testate qui
 * ma in `test/rule-executor-security.test.ts`, che non richiede database.
 *
 * Richiede un Postgres reale, raggiungibile e migrato (stesso pattern di
 * test/mock-routes.test.ts): la suite si auto-esclude (`describe.skipIf`) se la
 * connessione fallisce.
 */
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { managementRoutes } from "../src/control-plane/management.js";
import { SESSION_COOKIE_NAME } from "../src/control-plane/session.js";
import { db } from "../src/db/client.js";
import { dynamicRules, sessions, users } from "../src/db/schema.js";
import { createUser } from "../src/db/users.js";

const TEST_EMAIL = `m6-dynamic-rules-test-${Date.now()}@example.test`;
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

interface DynamicRuleBody {
  dynamicRule: {
    id: string;
    name: string;
    sourceTs: string;
    version: number;
    createdBy: string;
    updatedBy: string;
  };
}

interface ApiErrorBody {
  error: {
    code: string;
    message: string;
    details?: {
      currentVersion?: number;
      diagnostics?: { message: string; line: number; column: number; category: string }[];
    };
  };
}

describe.skipIf(!dbAvailable)("dynamic-rules CRUD (richiede Postgres reale)", () => {
  let createdUserId: string | null = null;
  let sessionCookie = "";
  const createdRuleIds: string[] = [];

  // Nomi univoci per esecuzione, per non collidere con l'indice unico
  // `(environment_id, name)` se un run precedente si è interrotto.
  const uniqueSuffix = Date.now();
  const ruleName = (label: string) => `m6_${label}_${uniqueSuffix}`;

  beforeAll(async () => {
    const user = await createUser({
      email: TEST_EMAIL,
      password: TEST_PASSWORD,
      displayName: "Utente di test M6",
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

  function createRule(name: string, sourceTs: string): Promise<Response> {
    return authedRequest("/dynamic-rules", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name, sourceTs }),
    });
  }

  async function createValidRule(label: string, sourceTs: string) {
    const res = await createRule(ruleName(label), sourceTs);
    expect(res.status).toBe(201);
    const body = (await res.json()) as DynamicRuleBody;
    createdRuleIds.push(body.dynamicRule.id);
    return body.dynamicRule;
  }

  it("rifiuta le richieste non autenticate con 401", async () => {
    const res = await managementRoutes.request("/dynamic-rules");
    expect(res.status).toBe(401);
  });

  it("crea, elenca, legge, aggiorna ed elimina una rule", async () => {
    const created = await createValidRule("lifecycle", "return context.request.params.id;");
    expect(created.version).toBe(0);
    expect(created.createdBy).toBe(createdUserId);

    const listRes = await authedRequest("/dynamic-rules");
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as { dynamicRules: { id: string }[] };
    expect(listBody.dynamicRules.some((rule) => rule.id === created.id)).toBe(true);

    const getRes = await authedRequest(`/dynamic-rules/${created.id}`);
    expect(getRes.status).toBe(200);
    expect(((await getRes.json()) as DynamicRuleBody).dynamicRule.sourceTs).toBe(
      "return context.request.params.id;",
    );

    const patchRes = await authedRequest(`/dynamic-rules/${created.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sourceTs: "return 'aggiornata';", expectedVersion: created.version }),
    });
    expect(patchRes.status).toBe(200);
    const patched = ((await patchRes.json()) as DynamicRuleBody).dynamicRule;
    expect(patched.sourceTs).toBe("return 'aggiornata';");
    expect(patched.version).toBe(created.version + 1);

    const deleteRes = await authedRequest(`/dynamic-rules/${created.id}`, { method: "DELETE" });
    expect(deleteRes.status).toBe(204);
    expect((await authedRequest(`/dynamic-rules/${created.id}`)).status).toBe(404);
  });

  it("FR-11: rifiuta con 422 RULE_COMPILE_ERROR un sorgente che non compila, senza persistere nulla", async () => {
    const name = ruleName("broken");
    const res = await createRule(name, "return (;");
    expect(res.status).toBe(422);

    const body = (await res.json()) as ApiErrorBody;
    expect(body.error.code).toBe("RULE_COMPILE_ERROR");
    expect(body.error.details?.diagnostics?.length).toBeGreaterThan(0);
    expect(body.error.details?.diagnostics?.[0].message).toBeTruthy();
    expect(body.error.details?.diagnostics?.[0].line).toBe(1);

    // Nessuna riga deve essere stata scritta: il compile-gate precede la
    // scrittura, non la corregge a posteriori.
    const rows = await db.select().from(dynamicRules).where(eq(dynamicRules.name, name));
    expect(rows).toHaveLength(0);
  });

  it("FR-11: rifiuta anche un errore di tipo, non solo di sintassi", async () => {
    const res = await createRule(ruleName("typeerr"), "return context.request.nonEsiste;");
    expect(res.status).toBe(422);
    const body = (await res.json()) as ApiErrorBody;
    expect(body.error.code).toBe("RULE_COMPILE_ERROR");
    expect(body.error.details?.diagnostics?.some((d) => /nonEsiste/.test(d.message))).toBe(true);
  });

  it("FR-11: un sorgente che manda in crash il compilatore produce 422, non 500", async () => {
    // Regressione: `validateRuleSource` faceva propagare il `RangeError` del
    // parser di TypeScript su un sorgente con annidamento estremo, e
    // l'endpoint rispondeva `500`. Un input malformato non deve poter
    // trasformare un errore di validazione in un guasto del server.
    const deeplyNested = `return ${"(".repeat(2000)}1${")".repeat(2000)};`;
    const res = await createRule(ruleName("deepnest"), deeplyNested);
    expect(res.status).toBe(422);
    expect(((await res.json()) as ApiErrorBody).error.code).toBe("RULE_COMPILE_ERROR");
  });

  it("FR-11: il compile-gate si applica anche alla PATCH e la rule resta invariata", async () => {
    const created = await createValidRule("patchgate", "return 1;");

    const res = await authedRequest(`/dynamic-rules/${created.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sourceTs: "return (;", expectedVersion: created.version }),
    });
    expect(res.status).toBe(422);
    expect(((await res.json()) as ApiErrorBody).error.code).toBe("RULE_COMPILE_ERROR");

    // Né il sorgente né la versione devono essere cambiati: un update
    // rifiutato non deve consumare una versione.
    const getRes = await authedRequest(`/dynamic-rules/${created.id}`);
    const current = ((await getRes.json()) as DynamicRuleBody).dynamicRule;
    expect(current.sourceTs).toBe("return 1;");
    expect(current.version).toBe(created.version);
  });

  it("FR-08: rifiuta un nome duplicato nello stesso environment con 409 DUPLICATE_RULE_NAME", async () => {
    const created = await createValidRule("dup", "return 1;");
    const res = await createRule(created.name, "return 2;");
    expect(res.status).toBe(409);
    expect(((await res.json()) as ApiErrorBody).error.code).toBe("DUPLICATE_RULE_NAME");
  });

  it("FR-08: nemmeno una PATCH può portare due rule allo stesso nome", async () => {
    const first = await createValidRule("rename_a", "return 1;");
    const second = await createValidRule("rename_b", "return 2;");

    const res = await authedRequest(`/dynamic-rules/${second.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: first.name, expectedVersion: second.version }),
    });
    expect(res.status).toBe(409);
    expect(((await res.json()) as ApiErrorBody).error.code).toBe("DUPLICATE_RULE_NAME");
  });

  it("FR-08: creazioni concorrenti con lo stesso nome producono esattamente un vincitore", async () => {
    // Seconda linea di difesa: l'indice unico `(environment_id, name)`. Il
    // controllo applicativo da solo lascerebbe una finestra tra la select e
    // l'insert in cui entrambe le richieste si credono libere di scrivere.
    const name = ruleName("race");
    const responses = await Promise.all(
      Array.from({ length: 5 }, () => createRule(name, "return 1;")),
    );
    const statuses = responses.map((res) => res.status);
    expect(statuses.filter((status) => status === 201)).toHaveLength(1);
    expect(statuses.filter((status) => status === 409)).toHaveLength(4);

    const rows = await db.select().from(dynamicRules).where(eq(dynamicRules.name, name));
    expect(rows).toHaveLength(1);
    createdRuleIds.push(rows[0].id);
  });

  it("FR-21: una PATCH su una versione stale viene rifiutata con 409 STALE_VERSION", async () => {
    const created = await createValidRule("stale", "return 1;");

    const firstPatch = await authedRequest(`/dynamic-rules/${created.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sourceTs: "return 2;", expectedVersion: created.version }),
    });
    expect(firstPatch.status).toBe(200);

    // Secondo client, ancora fermo alla versione precedente.
    const stalePatch = await authedRequest(`/dynamic-rules/${created.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sourceTs: "return 3;", expectedVersion: created.version }),
    });
    expect(stalePatch.status).toBe(409);
    const body = (await stalePatch.json()) as ApiErrorBody;
    expect(body.error.code).toBe("STALE_VERSION");
    expect(body.error.details?.currentVersion).toBe(created.version + 1);

    // La scrittura perdente non deve essere avvenuta.
    const getRes = await authedRequest(`/dynamic-rules/${created.id}`);
    expect(((await getRes.json()) as DynamicRuleBody).dynamicRule.sourceTs).toBe("return 2;");
  });

  it("FR-21: `expectedVersion` è obbligatoria", async () => {
    const created = await createValidRule("noversion", "return 1;");
    const res = await authedRequest(`/dynamic-rules/${created.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sourceTs: "return 2;" }),
    });
    expect(res.status).toBe(400);
    expect(((await res.json()) as ApiErrorBody).error.code).toBe("VALIDATION_ERROR");
  });

  it("valida il nome della rule (deve poter comparire come `{{name}}`)", async () => {
    for (const invalid of ["", "con spazio", "1inizia-con-numero", "trattino-non-valido"]) {
      const res = await createRule(invalid, "return 1;");
      expect(res.status, `nome "${invalid}" dovrebbe essere rifiutato`).toBe(400);
    }
  });

  it("risponde 404 su una rule inesistente", async () => {
    const missingId = "00000000-0000-4000-8000-000000000000";
    expect((await authedRequest(`/dynamic-rules/${missingId}`)).status).toBe(404);
    expect((await authedRequest(`/dynamic-rules/${missingId}`, { method: "DELETE" })).status).toBe(
      404,
    );
  });
});
