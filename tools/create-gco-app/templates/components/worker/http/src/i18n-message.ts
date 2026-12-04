import type { Context } from 'hono';

import type { AppBindings } from './env.js';
import type { ErrorCode } from './errors.js';

/**
 * The user-facing message of an error response, in the request's language. This Worker carries no i18n, so its errors
 * carry `code` and the English `error` alone, and a client shows its own copy for the code. `create-gco-app add i18n`
 * replaces this file with one that reads the message from the product's catalogs.
 */
export const localizedMessage: (
  c: Context<AppBindings>,
  code: ErrorCode,
) => Promise<string | undefined> = () => Promise.resolve(undefined);
