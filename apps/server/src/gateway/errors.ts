import type { HandlerErrorCode } from "@mockme/runner";

const STATUS = {
  PROJECT_NOT_FOUND: 404,
  ROUTE_NOT_FOUND: 404,
  INVALID_SESSION: 400,
  INVALID_BODY: 400,
  BODY_TOO_LARGE: 413,
  HANDLER_ERROR: 500,
  INVALID_REPLY: 500,
  STATE_TOO_LARGE: 500,
  HANDLER_TIMEOUT: 500,
  HANDLER_MEMORY: 500,
  INTERNAL: 500,
  SESSION_LIMIT: 429,
  BUSY: 503,
} as const satisfies Record<HandlerErrorCode, number> & Record<string, number>;

export type GatewayErrorCode = keyof typeof STATUS;

/** Un errore di MockMe, non del mock: l'header lo distingue da un 500 simulato. */
export class GatewayError extends Error {
  readonly code: GatewayErrorCode;
  readonly details: unknown;

  constructor(code: GatewayErrorCode, message: string, details?: unknown) {
    super(message);
    this.code = code;
    this.details = details;
  }

  toResponse(): Response {
    const { code, message, details } = this;
    return Response.json(
      { error: { code, message, details } },
      { status: STATUS[code], headers: { "x-mockme-error": code } },
    );
  }
}
