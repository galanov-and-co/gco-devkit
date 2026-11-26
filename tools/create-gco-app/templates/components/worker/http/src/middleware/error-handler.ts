import type { Context, ErrorHandler, NotFoundHandler } from 'hono';
import { HTTPException } from 'hono/http-exception';
import type { ContentfulStatusCode } from 'hono/utils/http-status';

import type { AppBindings } from '../env.js';
import {
  ApiError,
  ERROR_STATUS,
  codeForStatus,
  errorEnvelope,
  validationErrorEnvelope,
} from '../errors.js';
import type { ErrorCode } from '../errors.js';
import { localizedMessage } from '../i18n-message.js';
import { mergeVary } from './merge-vary.js';

/**
 * Copy an exception response's headers onto the envelope that replaces its body. The headers that describe the body
 * stay the envelope's own (`Content-Type`, `Content-Length`, and any negotiated `Content-Language`), `Vary` keeps
 * both sides' values, and every `Set-Cookie` is added: `Headers` yields each one as its own entry, so `set` would keep
 * only the last.
 */
function keepHeaders(target: Headers, source: Headers): void {
  for (const [name, value] of source) {
    if (/^content-(type|length|language)$/i.test(name)) continue;
    if (/^vary$/i.test(name)) target.set('Vary', mergeVary(target.get('Vary'), value));
    else if (/^set-cookie$/i.test(name)) target.append(name, value);
    else target.set(name, value);
  }
}

/** The JSON response carrying `code`'s envelope with `status`. */
async function envelopeResponse(
  c: Context<AppBindings>,
  code: ErrorCode,
  error: string,
  status: ContentfulStatusCode,
): Promise<Response> {
  return c.json(errorEnvelope(code, error, await localizedMessage(c, code)), status);
}

/**
 * The Worker's `onError`. An `ApiError` answers with its code's envelope, with its message in the request's language
 * where the Worker has one (`src/i18n-message.ts`); so does an `HTTPException`, with the code for its status, and keeps its status and headers (an auth challenge's
 * `WWW-Authenticate`), except that a 422 answers `RequestValidationErrorResponse`
 * (portfolio/rules/packages/openapi.md §10). Anything else unexpected is rethrown to the runtime (the hybrid error
 * model).
 */
export const handleError: ErrorHandler<AppBindings> = async (error, c) => {
  if (error instanceof HTTPException) {
    const developerMessage = error.message || `HTTP ${error.status}`;
    const response =
      error.status === 422
        ? c.json(validationErrorEnvelope({ _root: developerMessage }), 422)
        : await envelopeResponse(c, codeForStatus(error.status), developerMessage, error.status);
    keepHeaders(response.headers, error.getResponse().headers);
    return response;
  }
  if (error instanceof ApiError) {
    return envelopeResponse(c, error.code, error.message, ERROR_STATUS[error.code]);
  }

  throw error;
};

/** The Worker's `notFound`: `not_found`, with its message in the request's language where the Worker has one. */
export const handleNotFound: NotFoundHandler<AppBindings> = async (c) =>
  envelopeResponse(
    c,
    'not_found',
    `No route for ${c.req.method} ${c.req.path}`,
    ERROR_STATUS.not_found,
  );
