import { makeAppBindings } from '@tests/helpers/test-env';
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { describe, expect, it } from 'vitest';

import type { AppBindings } from '@/env';
import { ApiError } from '@/errors';
import type { ErrorCode } from '@/errors';
import { localizedMessage } from '@/i18n-message';
import { handleError, handleNotFound } from '@/middleware/error-handler';
import { mergeVary } from '@/middleware/merge-vary';

/** The headers every test request carries. */
const HEADERS = { 'Accept-Language': 'en' };

/** A Hono app with the Worker's error handlers, whose requests carry the test bindings. */
function appWith(): {
  app: Hono<AppBindings>;
  request: (path: string) => Promise<Response>;
} {
  const app = new Hono<AppBindings>();
  app.onError(handleError);
  app.notFound(handleNotFound);
  return {
    app,
    request: async (path) => app.request(path, { headers: HEADERS }, makeAppBindings()),
  };
}

/**
 * What the localized-message hook (`src/i18n-message.ts`) gives the same request for `code`: the message, none in a
 * Worker without i18n, and the `Vary` and `Content-Language` it sets. The handlers' envelopes carry exactly that.
 */
async function hookFor(
  code: ErrorCode,
): Promise<{ message: { message?: string }; vary: string | null; language: string | null }> {
  const probe = new Hono<AppBindings>();
  probe.get('/', async (c) => {
    const message = await localizedMessage(c, code);
    return c.json(message === undefined ? {} : { message });
  });
  const res = await probe.request('/', { headers: HEADERS }, makeAppBindings());
  return {
    message: await res.json(),
    vary: res.headers.get('Vary'),
    language: res.headers.get('Content-Language'),
  };
}

describe('handleError', () => {
  it("answers an ApiError with its code's status and envelope, with the hook's message", async () => {
    const { app, request } = appWith();
    app.get('/fail', () => {
      throw new ApiError('forbidden', 'no access to this draft');
    });
    const res = await request('/fail');
    const hook = await hookFor('forbidden');

    expect(res.status).toBe(403);
    expect(res.headers.get('Content-Language')).toBe(hook.language);
    await expect(res.json()).resolves.toStrictEqual({
      code: 'forbidden',
      error: 'no access to this draft',
      ...hook.message,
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
    const hook = await hookFor('unauthorized');

    expect(res.status).toBe(401);
    expect(res.headers.get('Content-Type')).toMatch(/^application\/json/);
    expect(res.headers.get('Content-Language')).toBe(hook.language);
    expect(res.headers.get('Vary')).toBe(mergeVary(hook.vary, 'Origin, cookie'));
    expect(res.headers.get('WWW-Authenticate')).toBe('Bearer realm="api"');
    expect(res.headers.getSetCookie()).toEqual(['a=1', 'b=2']);
    await expect(res.json()).resolves.toStrictEqual({
      code: 'unauthorized',
      error: 'token expired',
      ...hook.message,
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
  it('answers an unmatched path with not_found, naming the method and path', async () => {
    const { request } = appWith();
    const res = await request('/no-such-route');
    const hook = await hookFor('not_found');

    expect(res.status).toBe(404);
    expect(res.headers.get('Content-Language')).toBe(hook.language);
    await expect(res.json()).resolves.toStrictEqual({
      code: 'not_found',
      error: 'No route for GET /no-such-route',
      ...hook.message,
    });
  });
});
