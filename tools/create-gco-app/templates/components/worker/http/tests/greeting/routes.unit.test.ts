import { toLocaleTag } from '@galanov-and-co/i18n';
import { env } from 'cloudflare:workers';
import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';

import type { AppBindings } from '@/env';
import { ApiError } from '@/errors';
import { greetingRoutes } from '@/greeting';
import { catalogFor } from '@/i18n/catalog';
import { DEFAULT_LOCALE } from '@/i18n/locales';

/** The bindings every request to the Worker carries. */
const BINDINGS = {
  ASSETS: env.ASSETS,
  I18N_MODE: 'production',
  I18N_REFUSE_UNKEPT_DATES: true,
} satisfies AppBindings['Bindings'];

/** The greeting routes mounted as the Worker mounts them, with every error they throw kept for the test. */
function appWith(): { request: (path: string) => Promise<Response>; errors: Error[] } {
  const errors: Error[] = [];
  const app = new Hono<AppBindings>();
  app.onError((error, c) => {
    errors.push(error);
    return c.text('error', 500);
  });
  app.route('/greeting', greetingRoutes);
  return {
    errors,
    request: async (path) =>
      app.request(path, { headers: { 'Accept-Language': DEFAULT_LOCALE } }, BINDINGS),
  };
}

describe('greeting routes', () => {
  it("greets the name in the request's language", async () => {
    const { request } = appWith();
    const res = await request('/greeting?name=Ada');
    const t = await catalogFor(env, toLocaleTag(DEFAULT_LOCALE), {
      mode: 'production',
      refuseUnkeptDates: true,
    });

    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Language')).toBe(DEFAULT_LOCALE);
    await expect(res.text()).resolves.toBe(t('api.greeting', { name: 'Ada' }));
  });

  it.each(['/greeting', '/greeting?name=', '/greeting?name=%20%20'])(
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
