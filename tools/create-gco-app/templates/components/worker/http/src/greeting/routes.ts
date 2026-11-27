import { Hono } from 'hono';

import type { AppBindings } from '../env.js';
import { ApiError } from '../errors.js';

/** The name it was given, as data; without a name it answers `invalid_request`. */
export const greetingRoutes = new Hono<AppBindings>().get('/', (c) => {
  const name = c.req.query('name');
  if (name === undefined || name.trim() === '') {
    throw new ApiError('invalid_request', 'The name query parameter is required');
  }
  return c.json({ name });
});
