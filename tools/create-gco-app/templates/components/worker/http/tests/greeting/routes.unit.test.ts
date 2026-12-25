import { makeAppBindings } from '@tests/helpers/test-env';
import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';

import type { AppBindings } from '@/env';
import { ApiError } from '@/errors';
import { greetingRoutes } from '@/greeting';

/** The greeting routes mounted as the Worker mounts them, with every error they throw kept for the test. */
function appWith(): { request: (path: string) => Promise<Response>; errors: Error[] } {
  const errors: Error[] = [];
  const app = new Hono<AppBindings>();
  app.onError((error, c) => {
    errors.push(error);
    return c.text('error', 500);
  });
  app.route('/v1/greeting', greetingRoutes);
  return {
    errors,
    request: async (path) => app.request(path, {}, makeAppBindings()),
  };
}

describe('greeting routes', () => {
  it('answers with the name it was given, as data', async () => {
    const { request } = appWith();
    const res = await request('/v1/greeting?name=Ada');

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toStrictEqual({ name: 'Ada' });
  });

  it.each(['/v1/greeting', '/v1/greeting?name=', '/v1/greeting?name=%20%20'])(
    'throws invalid_request for %s, a request without a name',
    async (path) => {
      const { request, errors } = appWith();
      const res = await request(path);

      expect(res.status).toBe(500);
      expect(errors).toHaveLength(1);
      expect(errors[0]).toBeInstanceOf(ApiError);
      expect((errors[0] as ApiError).code).toBe('invalid_request');
      expect(errors[0]?.message).toBe('The name query parameter is required');
    },
  );
});
