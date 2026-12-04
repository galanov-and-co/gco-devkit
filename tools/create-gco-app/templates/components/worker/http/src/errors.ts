import type { ContentfulStatusCode } from 'hono/utils/http-status';

/**
 * Every code an `ErrorEnvelope` carries (portfolio/rules/i18n.md §6); a 422 carries `VALIDATION_FAILED`, below. A
 * client branches on `code` and never shows `error`. Each code has its user-facing message under `error.<code>` in
 * the product's `i18n/en.json`, which a Worker with i18n sends as `message`. Add a code when a client behaves
 * differently because of it, not one per failure mode.
 */
export const ERROR_CODES = [
  'not_found',
  'invalid_request',
  'unauthorized',
  'forbidden',
  'rate_limited',
  'internal',
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

export const ERROR_STATUS: Record<ErrorCode, ContentfulStatusCode> = {
  not_found: 404,
  invalid_request: 400,
  unauthorized: 401,
  forbidden: 403,
  rate_limited: 429,
  internal: 500,
};

/** The body of every error response. */
export interface ErrorEnvelope {
  /** Machine-readable; a client branches on it. */
  code: ErrorCode;
  /** English and developer-facing: logs and debugging only, never shown to a user. */
  error: string;
  /** The user-facing message, in the request's language: only from a Worker with i18n (`src/i18n-message.ts`). */
  message?: string;
}

/** An error a route throws to answer with `code`; `error` is the developer-facing English. */
export class ApiError extends Error {
  readonly code: ErrorCode;

  constructor(code: ErrorCode, error: string) {
    super(error);
    this.name = 'ApiError';
    this.code = code;
  }
}

/** The envelope for `code`, with `message` when there is one. */
export function errorEnvelope(code: ErrorCode, error: string, message?: string): ErrorEnvelope {
  return message === undefined ? { code, error } : { code, error, message };
}

/**
 * The one code a 422 carries: `RequestValidationErrorResponse`'s (portfolio/rules/packages/openapi.md §10). It is not
 * an `ErrorCode`, since each error schema enumerates only the codes it can carry: a 422 is always this, and an
 * `ErrorEnvelope` never is.
 */
export const VALIDATION_FAILED = 'VALIDATION_FAILED';

/**
 * The body of every 422, exactly `RequestValidationErrorResponse` (§10): no `message`, since the schema declares
 * none; a client shows its own copy for `VALIDATION_FAILED` and the fields.
 */
export interface ValidationErrorEnvelope {
  code: typeof VALIDATION_FAILED;
  /** §10's Workers string; developer-facing, like `ErrorEnvelope.error`. */
  error: 'Validation error';
  detail: string;
  /** The first issue per dot-joined field path, `_root` for the input itself; English and developer-facing. */
  fields: Record<string, string>;
}

export function validationErrorEnvelope(fields: Record<string, string>): ValidationErrorEnvelope {
  return {
    code: VALIDATION_FAILED,
    error: 'Validation error',
    detail: 'Request validation failed',
    fields,
  };
}

/**
 * The code for an `HTTPException`'s status, which Hono and its middleware throw: `unauthorized` for 401 (the client
 * asks the person to sign in), `forbidden` for 403 (signed in, no access), `rate_limited` for 429 (the client waits),
 * `not_found` for 404, `invalid_request` for any other 4xx (a malformed body, a method the route does not take),
 * `internal` otherwise. A 422 never comes here: `onError` answers it with `validationErrorEnvelope`.
 */
export function codeForStatus(status: number): ErrorCode {
  if (status === 401) return 'unauthorized';
  if (status === 403) return 'forbidden';
  if (status === 404) return 'not_found';
  if (status === 429) return 'rate_limited';
  if (status >= 400 && status < 500) return 'invalid_request';
  return 'internal';
}
