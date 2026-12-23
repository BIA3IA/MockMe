import { setTimeout as sleep } from "node:timers/promises";
import type { HandlerReply, HandlerRequest, HandlerRuntime } from "@mockme/runner";
import { type Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { getCookie } from "hono/cookie";
import { type Bundle, findErrorLocation } from "../compiler/index.ts";
import { GatewayError } from "./errors.ts";
import { COMMON_SESSION, Sessions } from "./sessions.ts";

export const MAX_BODY_BYTES = 1024 * 1024;

export interface GatewayRoute {
  method: string;
  /** Path con parametri, per esempio `/users/:id`. */
  path: string;
  handler: Bundle;
}

export interface GatewayProject {
  slug: string;
  /** JSON. */
  initialState: string;
  routes: GatewayRoute[];
}

/** `/{slug}` o `/{slug}~{sessione}`, poi il path della route. */
const MOCK_URL = /^\/([^/~]+)(?:~([^/]*))?(\/.*)?$/;
const SESSION = /^[\w-]{1,64}$/;

/**
 * Risponde alle richieste dei mock. È la versione minima del milestone 1: CORS,
 * varianti, scenari e cronologia arrivano con i prossimi.
 */
export function createGateway(projects: readonly GatewayProject[], runtime: HandlerRuntime): Hono {
  const bySlug = new Map(
    projects.map((project) => [
      project.slug,
      { ...project, sessions: new Sessions(project.initialState) },
    ]),
  );
  const app = new Hono();

  app.onError((error, c) => {
    if (error instanceof GatewayError) return error.toResponse();
    // Un client che se ne va a metà di un body non è un errore del server.
    if (!c.req.raw.signal.aborted) console.error(error);
    return new GatewayError("INTERNAL", "Unexpected error").toResponse();
  });

  const limit = bodyLimit({
    maxSize: MAX_BODY_BYTES,
    onError: () => {
      throw new GatewayError("BODY_TOO_LARGE", `The body is larger than ${MAX_BODY_BYTES} bytes`);
    },
  });

  app.all("*", limit, async (c) => {
    const url = new URL(c.req.url);
    const [, slug = "", session = COMMON_SESSION, path = "/"] = MOCK_URL.exec(url.pathname) ?? [];
    const project = bySlug.get(slug);
    if (!project) throw new GatewayError("PROJECT_NOT_FOUND", `No project named "${slug}"`);
    if (!SESSION.test(session)) {
      throw new GatewayError(
        "INVALID_SESSION",
        "A session name has 1 to 64 letters, digits, hyphens or underscores",
      );
    }
    const match = findRoute(project.routes, c.req.method, path);
    if (!match) throw new GatewayError("ROUTE_NOT_FOUND", `No route for ${c.req.method} ${path}`);

    const { route, params } = match;
    const body = await readBody(c);
    const request: HandlerRequest = {
      method: c.req.method,
      path,
      params,
      query: readQuery(url.searchParams),
      headers: c.req.header(),
      cookies: getCookie(c),
      session,
      ...(body === undefined ? {} : { body }),
    };
    const { reply } = await project.sessions.use(session, async (state) => {
      const result = await runtime.runHandler(route.handler.code, request, state);
      if (result.ok) return result;
      const { code, message, stack } = result.error;
      throw new GatewayError(code, message, stack && findErrorLocation(stack, route.handler.map));
    });
    // Fuori dalla coda: chi aspetta una risposta lenta non blocca gli altri.
    const { signal } = c.req.raw;
    if (reply.delay > 0) {
      await sleep(reply.delay, undefined, { signal }).catch((error) => {
        if (!signal.aborted) throw error;
      });
    }
    return toResponse(reply);
  });

  return app;
}

function findRoute(routes: readonly GatewayRoute[], method: string, path: string) {
  const parts = path.split("/");
  for (const route of routes) {
    const pattern = route.path.split("/");
    if (route.method !== method || pattern.length !== parts.length) continue;
    const params: Record<string, string> = {};
    const matches = pattern.every((expected, i) => {
      const actual = parts[i] ?? "";
      if (!expected.startsWith(":")) return expected === decode(actual);
      params[expected.slice(1)] = decode(actual);
      return actual !== "";
    });
    if (matches) return { route, params };
  }
  return undefined;
}

function decode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

async function readBody(c: Context): Promise<unknown> {
  const text = await c.req.text();
  if (text === "") return undefined;
  const type = c.req.header("content-type")?.split(";")[0]?.trim().toLowerCase() ?? "";
  if (type === "application/json" || type.endsWith("+json")) {
    try {
      return JSON.parse(text);
    } catch {
      throw new GatewayError("INVALID_BODY", "The body is not valid JSON");
    }
  }
  if (type === "application/x-www-form-urlencoded") return readQuery(new URLSearchParams(text));
  return text;
}

/** Un nome ripetuto diventa un elenco. */
function readQuery(params: URLSearchParams): Record<string, string | string[]> {
  return Object.fromEntries(
    [...new Set(params.keys())].map((name) => {
      const values = params.getAll(name);
      return [name, values.length > 1 ? values : (values[0] ?? "")];
    }),
  );
}

function toResponse({ status, headers, body }: HandlerReply): Response {
  return new Response(body ?? null, { status, headers });
}
