import { Hono } from 'hono';

import type { AppBindings } from '../env.js';
import { ApiError } from '../errors.js';
import { requestT } from '../i18n/request.js';

/**
 * A message in the request's language (the stored choice, then `Accept-Language`), from the catalogs
 * `gco-i18n sync` builds into `public/_i18n/`; without a name it answers `invalid_request`.
 */
export const greetingRoutes = new Hono<AppBindings>().get('/', async (c) => {
  const name = c.req.query('name');
  if (name === undefined || name.trim() === '') {
    throw new ApiError('invalid_request', 'The name query parameter is required');
  }
  const t = await requestT(c);
  return c.text(t('api.greeting', { name }));
});
