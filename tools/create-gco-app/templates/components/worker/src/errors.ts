import type { T } from '@galanov-and-co/i18n';
import type { ContentfulStatusCode } from 'hono/utils/http-status';

/**
 * Every error code this Worker answers with (portfolio/rules/i18n.md §6). A client branches on `code` and shows
 * `message`, never `error`. Each code has its user-facing message under `error.<code>` in the product's
 * `i18n/en.json`; `tests/errors.unit.test.ts` holds the two together. Add a code when a client behaves differently
 * because of it, not one per failure mode.
 */
export const ERROR_CODES = ['not_found', 'invalid_request', 'internal'] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

export const ERROR_STATUS: Record<ErrorCode, ContentfulStatusCode> = {
  not_found: 404,
  invalid_request: 400,
  internal: 500,
};

/** The body of every error response. */
export interface ErrorEnvelope {
  /** Machine-readable; a client branches on it. */
  code: ErrorCode;
  /** English and developer-facing: logs and debugging only, never shown to a user. */
  error: string;
  /** The user-facing message, in the request's language. */
  message: string;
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

export function errorEnvelope(t: T, code: ErrorCode, error: string): ErrorEnvelope {
  return { code, error, message: t(`error.${code}`) };
}

/** A request that failed its schema: `invalid_request`, with the first issue of each field (`_root`: the input). */
export interface ValidationErrorEnvelope extends ErrorEnvelope {
  /** The schema's issue per field path, English and developer-facing like `error`. */
  fields: Record<string, string>;
}

/**
 * The code for an `HTTPException`'s status, which Hono and its middleware throw (a malformed JSON body, a failed
 * auth check): `not_found` for 404, `invalid_request` for any other 4xx, `internal` otherwise.
 */
export function codeForStatus(status: number): ErrorCode {
  if (status === 404) return 'not_found';
  if (status >= 400 && status < 500) return 'invalid_request';
  return 'internal';
}
