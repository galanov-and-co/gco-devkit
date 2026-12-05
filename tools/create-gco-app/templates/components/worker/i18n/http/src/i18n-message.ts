import type { Context } from 'hono';

import type { AppBindings } from './env.js';
import type { ErrorCode } from './errors.js';
import { requestT } from './i18n/request.js';

/**
 * The user-facing message of an error response, in the request's language: `error.<code>` in the product's
 * catalogs, read with this request's `t` (`requestT`), which names the language in `Content-Language`.
 */
export async function localizedMessage(c: Context<AppBindings>, code: ErrorCode): Promise<string> {
  const t = await requestT(c);
  return t(`error.${code}`);
}
