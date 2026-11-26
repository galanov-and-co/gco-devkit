import { toLocaleTag } from '@galanov-and-co/i18n';
import { env } from 'cloudflare:workers';
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { describe, expect, it } from 'vitest';

import type { AppBindings } from '@/env';
import { ApiError } from '@/errors';
import { catalogFor } from '@/i18n/catalog';
import { DEFAULT_LOCALE } from '@/i18n/locales';
import { handleError, handleNotFound } from '@/middleware/error-handler';

/** The bindings every request to the Worker carries. */
const BINDINGS = {
  ASSETS: env.ASSETS,
  I18N_MODE: 'production',
  I18N_REFUSE_UNKEPT_DATES: true,
} satisfies AppBindings['Bindings'];

/** A Hono app with the Worker's error handlers, whose requests carry `BINDINGS`. */
function appWith(): {
  app: Hono<AppBindings>;
  request: (path: string) => Promise<Response>;
} {
  const app = new Hono<AppBindings>();
  app.onError(handleError);
  app.notFound(handleNotFound);
  return {
    app,
    request: async (path) =>
      app.request(path, { headers: { 'Accept-Language': DEFAULT_LOCALE } }, BINDINGS),
  };
}

/** The default language's `t`, resolved through the same runtime. */
async function defaultT(): Promise<Awaited<ReturnType<typeof catalogFor>>> {
  return catalogFor(env, toLocaleTag(DEFAULT_LOCALE), {
    mode: 'production',
    refuseUnkeptDates: true,
  });
}

describe('handleError', () => {
  it("answers an ApiError with its code's status and envelope, the message in the request's language", async () => {
    const { app, request } = appWith();
    app.get('/fail', () => {
      throw new ApiError('forbidden', 'no access to this draft');
    });
    const res = await request('/fail');
    const t = await defaultT();

    expect(res.status).toBe(403);
    expect(res.headers.get('Content-Language')).toBe(DEFAULT_LOCALE);
    await expect(res.json()).resolves.toEqual({
      code: 'forbidden',
      error: 'no access to this draft',
      message: t('error.forbidden'),
    });
  });

  it('answers an HTTPException with the code for its status, keeping its headers but not its body headers', async () => {
    const { app, request } = appWith();
    app.get('/guarded', () => {
      const headers = new Headers({
        'Content-Type': 'text/plain',
        'Content-Language': 'xx',
        Vary: 'Origin, cookie',
        'WWW-Authenticate': 'Bearer realm="api"',
      });
      headers.append('Set-Cookie', 'a=1');
      headers.append('Set-Cookie', 'b=2');
      throw new HTTPException(401, {
        message: 'token expired',
        res: new Response('plain text', { status: 401, headers }),
      });
    });
    const res = await request('/guarded');
    const t = await defaultT();

    expect(res.status).toBe(401);
    expect(res.headers.get('Content-Type')).toMatch(/^application\/json/);
    expect(res.headers.get('Content-Language')).toBe(DEFAULT_LOCALE);
    expect(res.headers.get('Vary')).toBe('Accept-Language, Cookie, Origin');
    expect(res.headers.get('WWW-Authenticate')).toBe('Bearer realm="api"');
    expect(res.headers.getSetCookie()).toEqual(['a=1', 'b=2']);
    await expect(res.json()).resolves.toEqual({
      code: 'unauthorized',
      error: 'token expired',
      message: t('error.unauthorized'),
    });
  });

  it('names an HTTPException without a message by its status', async () => {
    const { app, request } = appWith();
    app.get('/limited', () => {
      throw new HTTPException(429);
    });
    const res = await request('/limited');

    expect(res.status).toBe(429);
    await expect(res.json()).resolves.toMatchObject({ code: 'rate_limited', error: 'HTTP 429' });
  });

  it('answers a 422 HTTPException with RequestValidationErrorResponse, its message the root issue', async () => {
    const { app, request } = appWith();
    app.get('/checked', () => {
      throw new HTTPException(422, {
        message: 'the body is not a draft',
        res: new Response('plain text', { status: 422, headers: { 'X-Trace': 'abc' } }),
      });
    });
    const res = await request('/checked');

    expect(res.status).toBe(422);
    expect(res.headers.get('X-Trace')).toBe('abc');
    await expect(res.json()).resolves.toStrictEqual({
      code: 'VALIDATION_FAILED',
      error: 'Validation error',
      detail: 'Request validation failed',
      fields: { _root: 'the body is not a draft' },
    });
  });

  it('rethrows any other error to the runtime', async () => {
    const { app, request } = appWith();
    // Stands in for the runtime: the error `handleError` rethrows reaches the middleware around the route.
    const rethrown: unknown[] = [];
    app.use('/broken', async (c, next) => {
      try {
        await next();
      } catch (error) {
        rethrown.push(error);
        c.res = c.text('rethrown', 500);
      }
    });
    const unexpected = new TypeError('unexpected');
    app.get('/broken', () => {
      throw unexpected;
    });
    const res = await request('/broken');

    expect(rethrown).toEqual([unexpected]);
    await expect(res.text()).resolves.toBe('rethrown');
  });
});

describe('handleNotFound', () => {
  it("answers an unmatched path with not_found, naming the method and path, in the request's language", async () => {
    const { request } = appWith();
    const res = await request('/no-such-route');
    const t = await defaultT();

    expect(res.status).toBe(404);
    expect(res.headers.get('Content-Language')).toBe(DEFAULT_LOCALE);
    await expect(res.json()).resolves.toEqual({
      code: 'not_found',
      error: 'No route for GET /no-such-route',
      message: t('error.not_found'),
    });
  });
});
