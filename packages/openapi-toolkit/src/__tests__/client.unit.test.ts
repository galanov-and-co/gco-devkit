/**
 * Unit tests for createClient runtime.
 *
 * Tests use a minimal fetch mock so no real HTTP calls are made.
 *
 * `customInstance<T>(url, options?)` is called by Orval fetch client as:
 *   customInstance(url, { method: 'GET', ... })
 *
 * Every fetch call goes through a Request object (interceptors may be empty,
 * but the implementation always constructs a Request for consistency).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError, createClient } from '../client.js';
import type { Interceptor } from '../client.js';

const RETURN = { httpErrors: 'return' } as const;

// ---------------------------------------------------------------------------
// Fetch mock helpers
// ---------------------------------------------------------------------------

function makeJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

/** Extract the URL string from a fetch call (always a Request in new impl). */
function callUrl(call: unknown[]): string {
  const arg = call[0];
  if (arg instanceof Request) return arg.url;
  if (typeof arg === 'string') return arg;
  return String(arg);
}

/** Extract method from a fetch call. */
function callMethod(call: unknown[]): string {
  const arg = call[0];
  if (arg instanceof Request) return arg.method;
  const init = call[1] as RequestInit | undefined;
  return (init?.method ?? 'GET').toString();
}

/** Extract headers from a fetch call as a plain record. */
function callHeaders(call: unknown[]): Record<string, string> {
  const arg = call[0];
  if (arg instanceof Request) {
    return Object.fromEntries(arg.headers.entries());
  }
  const init = call[1] as RequestInit | undefined;
  if (!init?.headers) return {};
  if (init.headers instanceof Headers) {
    return Object.fromEntries(init.headers.entries());
  }
  return init.headers as Record<string, string>;
}

/** Read the body text from a fetch call. */
async function callBodyText(call: unknown[]): Promise<string> {
  const arg = call[0];
  if (arg instanceof Request) return arg.text();
  const init = call[1] as RequestInit | undefined;
  if (!init?.body) return '';
  if (typeof init.body === 'string') return init.body;
  if (init.body instanceof Blob) return init.body.text();
  return '';
}

/** Extract the signal from a fetch call. */
function callSignal(call: unknown[]): AbortSignal | null | undefined {
  const arg = call[0];
  if (arg instanceof Request) return arg.signal;
  const init = call[1] as RequestInit | undefined;
  return init?.signal;
}

// ---------------------------------------------------------------------------
// Setup / Teardown
// ---------------------------------------------------------------------------

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  // Use mockImplementation (not mockResolvedValue) so each call gets a fresh
  // Response instance — Response bodies can only be consumed once.
  fetchMock = vi.fn().mockImplementation(() => Promise.resolve(makeJsonResponse({ ok: true })));
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

// ---------------------------------------------------------------------------
// Factory behaviour
// ---------------------------------------------------------------------------

describe('createClient — factory', () => {
  it('returns customInstance and configure', () => {
    const client = createClient('/api', RETURN);
    expect(typeof client.customInstance).toBe('function');
    expect(typeof client.configure).toBe('function');
  });

  it('each call returns a separate isolated instance', () => {
    const a = createClient('/a', RETURN);
    const b = createClient('/b', RETURN);
    expect(a).not.toBe(b);
  });

  it('configure on instance A does not affect instance B', async () => {
    const a = createClient('/a', RETURN);
    const b = createClient('/b', RETURN);

    a.configure({ baseUrl: '/changed' });

    await a.customInstance('/health', { method: 'GET' });
    await b.customInstance('/health', { method: 'GET' });

    const urlA = callUrl(fetchMock.mock.calls[0] as unknown[]);
    const urlB = callUrl(fetchMock.mock.calls[1] as unknown[]);
    expect(urlA).toContain('/changed');
    expect(urlB).toContain('/b');
  });
});

// ---------------------------------------------------------------------------
// Base URL usage
// ---------------------------------------------------------------------------

describe('createClient — base URL', () => {
  it('uses the default base URL set at construction', async () => {
    const { customInstance } = createClient('/api', RETURN);
    await customInstance('/health', { method: 'GET' });
    const url = callUrl(fetchMock.mock.calls[0] as unknown[]);
    expect(url).toBe('/api/health');
  });

  it('configure() updates the base URL for subsequent requests', async () => {
    const { customInstance, configure } = createClient('/old', RETURN);
    configure({ baseUrl: '/new' });
    await customInstance('/health', { method: 'GET' });
    const url = callUrl(fetchMock.mock.calls[0] as unknown[]);
    expect(url).toBe('/new/health');
  });

  it('trailing slash on base URL is normalised', async () => {
    const { customInstance } = createClient('/api/', RETURN);
    await customInstance('/health', { method: 'GET' });
    const url = callUrl(fetchMock.mock.calls[0] as unknown[]);
    expect(url).toBe('/api/health');
  });

  it('leading slash on url path is normalised', async () => {
    const { customInstance } = createClient('/api', RETURN);
    await customInstance('health', { method: 'GET' });
    const url = callUrl(fetchMock.mock.calls[0] as unknown[]);
    expect(url).toBe('/api/health');
  });
});

/** The whole message `configure({ origin })` refuses an origin with. */
const refusal = (origin: string): string =>
  'configure({ origin }) takes scheme://host[:port] over http or https, with no credentials, path, query, fragment ' +
  'or whitespace, or a form the URL parser rewrites, such as a default port, a non-ASCII host or a numeric ' +
  `shorthand: ${origin}`;

describe('createClient — origin', () => {
  async function requestedUrl(client: ReturnType<typeof createClient>): Promise<string> {
    fetchMock.mockClear();
    await client.customInstance('/health', { method: 'GET' });
    return callUrl(fetchMock.mock.calls[0] as unknown[]);
  }

  it('joins the origin to the client prefix', async () => {
    const client = createClient('/server', RETURN);
    client.configure({ origin: 'http://localhost:3000' });
    expect(await requestedUrl(client)).toBe('http://localhost:3000/server/health');
  });

  it('drops a trailing slash on the origin', async () => {
    const client = createClient('/edge/api', RETURN);
    client.configure({ origin: 'http://localhost:3000/' });
    expect(await requestedUrl(client)).toBe('http://localhost:3000/edge/api/health');
  });

  it('an origin set after a baseUrl wins', async () => {
    const client = createClient('/server', RETURN);
    client.configure({ baseUrl: 'https://other.test/x' });
    client.configure({ origin: 'https://app.test' });
    expect(await requestedUrl(client)).toBe('https://app.test/server/health');
  });

  it('a baseUrl set after an origin wins', async () => {
    const client = createClient('/server', RETURN);
    client.configure({ origin: 'https://app.test' });
    client.configure({ baseUrl: 'https://other.test/x' });
    expect(await requestedUrl(client)).toBe('https://other.test/x/health');
  });

  it('joins each instance to its own prefix', async () => {
    const server = createClient('/server', RETURN);
    const edge = createClient('/edge/api', RETURN);
    server.configure({ origin: 'https://app.test' });
    edge.configure({ origin: 'https://app.test' });
    expect(await requestedUrl(server)).toBe('https://app.test/server/health');
    expect(await requestedUrl(edge)).toBe('https://app.test/edge/api/health');
  });

  it('refuses baseUrl and origin in one call', () => {
    const { configure } = createClient('/server', RETURN);
    expect(() => configure({ baseUrl: '/x', origin: 'https://app.test' })).toThrow(
      'configure() takes baseUrl or origin, not both',
    );
  });

  it.each([
    ['userinfo', 'https://user@app.test'],
    ['userinfo with a password and port', 'https://user:pw@app.test:8443'],
    ['an empty query', 'https://app.test?'],
    ['an empty fragment', 'https://app.test#'],
    ['a dot segment', 'https://app.test/.'],
    ['a dot segment and slash', 'https://app.test/./'],
    ['a backslash path', 'https://app.test\\base'],
    ['a port that is not a number', 'https://app.test:abc'],
    ['trailing whitespace', 'https://app.test '],
    ['leading whitespace', ' https://app.test'],
    ['no host', 'https://'],
    ['no host, one slash', 'https:///'],
    ['no scheme', 'app.test'],
    ['a host and port with no scheme', 'localhost:3000'],
    ['a scheme-relative URL', '//app.test'],
    ['an encoded slash', 'https://app.test%2Fbase'],
    ['a path before an @', 'https://a/b@c'],
    ['a scheme other than http or https', 'ftp://app.test'],
    ['a default port, which the URL parser drops', 'https://app.test:443'],
    ['a path', 'https://app.test/base'],
    ['a query', 'https://app.test?x=1'],
    ['a fragment', 'https://app.test#x'],
    ['a path after a port', 'https://app.test:8443/base/'],
    ['a port with a leading zero', 'https://app.test:08443'],
    ['a port above 65535', 'https://app.test:65536'],
    ['a non-ASCII host', 'https://b\u00fccher.test'],
    ['a numeric shorthand host', 'https://127.1'],
  ])('refuses an origin with %s, and keeps the base URL it had', async (_case, origin) => {
    const client = createClient('/server', RETURN);
    expect(() => client.configure({ origin })).toThrow(new Error(refusal(origin)));
    expect(await requestedUrl(client)).toBe('/server/health');
  });

  it.each([
    ['an uppercase scheme and host', 'HTTPS://APP.TEST', 'https://app.test/server/health'],
    ['an IPv6 host with a port', 'http://[::1]:8080', 'http://[::1]:8080/server/health'],
    ['an IPv6 host', 'http://[::1]', 'http://[::1]/server/health'],
    ['http, for local development', 'http://localhost:3000', 'http://localhost:3000/server/health'],
  ])('accepts %s', async (_case, origin, expected) => {
    const client = createClient('/server', RETURN);
    client.configure({ origin });
    expect(await requestedUrl(client)).toBe(expected);
  });

  it('accepts an origin with a port and any number of trailing slashes', async () => {
    const client = createClient('/server', RETURN);
    client.configure({ origin: 'https://app.test:8443//' });
    expect(await requestedUrl(client)).toBe('https://app.test:8443/server/health');
  });
});

// ---------------------------------------------------------------------------
// HTTP method and request body
// ---------------------------------------------------------------------------

describe('createClient — HTTP method and body', () => {
  it('uses the method from RequestInit', async () => {
    const { customInstance } = createClient('/api', RETURN);
    await customInstance('/echo', {
      method: 'POST',
      body: JSON.stringify({ msg: 'hi' }),
    });
    const method = callMethod(fetchMock.mock.calls[0] as unknown[]);
    expect(method).toBe('POST');
  });

  it('uppercases the method', async () => {
    const { customInstance } = createClient('/api', RETURN);
    await customInstance('/health', { method: 'get' });
    // Request constructor normalises the method for us
    const method = callMethod(fetchMock.mock.calls[0] as unknown[]);
    expect(method.toUpperCase()).toBe('GET');
  });

  it('passes body through to the fetch call', async () => {
    const { customInstance } = createClient('/api', RETURN);
    await customInstance('/echo', {
      method: 'POST',
      body: JSON.stringify({ x: 1 }),
    });
    const text = await callBodyText(fetchMock.mock.calls[0] as unknown[]);
    expect(JSON.parse(text)).toStrictEqual({ x: 1 });
  });

  it('sends no body for GET requests without body', async () => {
    const { customInstance } = createClient('/api', RETURN);
    await customInstance('/health', { method: 'GET' });
    const text = await callBodyText(fetchMock.mock.calls[0] as unknown[]);
    expect(text).toBe('');
  });

  it('merges extra headers from RequestInit', async () => {
    const { customInstance } = createClient('/api', RETURN);
    await customInstance('/health', {
      method: 'GET',
      headers: { 'X-Request-ID': 'abc' },
    });
    const headers = callHeaders(fetchMock.mock.calls[0] as unknown[]);
    expect(headers['x-request-id'] ?? headers['X-Request-ID']).toBe('abc');
  });
});

// ---------------------------------------------------------------------------
// Interceptors
// ---------------------------------------------------------------------------

describe('createClient — interceptors', () => {
  it('interceptor receives the Request and can modify headers', async () => {
    const { customInstance, configure } = createClient('http://localhost/api', RETURN);

    const authInterceptor: Interceptor = (req) => {
      const next = new Request(req, {
        headers: {
          ...Object.fromEntries(req.headers),
          Authorization: 'Bearer token',
        },
      });
      return next;
    };

    configure({ interceptors: [authInterceptor] });
    await customInstance('/health', { method: 'GET' });

    const call = fetchMock.mock.calls[0] as unknown[];
    const request = call[0] as Request;
    expect(request.headers.get('Authorization')).toBe('Bearer token');
  });

  it('interceptors run in order', async () => {
    const { customInstance, configure } = createClient('http://localhost/api', RETURN);
    const order: number[] = [];

    const first: Interceptor = (req) => {
      order.push(1);
      return req;
    };
    const second: Interceptor = (req) => {
      order.push(2);
      return req;
    };

    configure({ interceptors: [first, second] });
    await customInstance('/health', { method: 'GET' });

    expect(order).toStrictEqual([1, 2]);
  });

  it('configure() replaces existing interceptors', async () => {
    const { customInstance, configure } = createClient('http://localhost/api', RETURN);
    const calls: string[] = [];

    configure({
      interceptors: [
        (req) => {
          calls.push('old');
          return req;
        },
      ],
    });
    configure({
      interceptors: [
        (req) => {
          calls.push('new');
          return req;
        },
      ],
    });

    await customInstance('/health', { method: 'GET' });
    expect(calls).toStrictEqual(['new']);
  });

  it('configure() without interceptors does not reset existing interceptors', async () => {
    const { customInstance, configure } = createClient('http://localhost/api', RETURN);
    const calls: string[] = [];

    configure({
      interceptors: [
        (req) => {
          calls.push('kept');
          return req;
        },
      ],
    });
    configure({ baseUrl: 'http://localhost/api' }); // no interceptors field

    await customInstance('/health', { method: 'GET' });
    expect(calls).toStrictEqual(['kept']);
  });
});

// ---------------------------------------------------------------------------
// Error handling
// ---------------------------------------------------------------------------

describe('createClient — error handling', () => {
  interface Wrapper {
    data: unknown;
    status: number;
    headers: Headers;
  }

  it('returns a declared 401 with its parsed JSON body and headers', async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ code: 'UNAUTHORIZED', error: 'no session' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json', 'X-Request-Id': 'r1' },
      }),
    );
    const { customInstance } = createClient('/api', RETURN);
    const result = await customInstance<Wrapper>('/me');
    expect(result.status).toBe(401);
    expect(result.data).toStrictEqual({ code: 'UNAUTHORIZED', error: 'no session' });
    expect(result.headers.get('X-Request-Id')).toBe('r1');
  });

  it('returns a 422 with its fields', async () => {
    const body = { code: 'VALIDATION_FAILED', error: 'Validation error', fields: { name: 'bad' } };
    fetchMock.mockResolvedValue(makeJsonResponse(body, 422));
    const { customInstance } = createClient('/api', RETURN);
    const result = await customInstance<Wrapper>('/widgets', { method: 'POST' });
    expect(result.status).toBe(422);
    expect(result.data).toStrictEqual(body);
  });

  it('returns the wrapper on the interceptor path too', async () => {
    fetchMock.mockResolvedValue(makeJsonResponse({ code: 'FORBIDDEN' }, 403));
    const { customInstance, configure } = createClient('http://localhost/api', RETURN);
    configure({ interceptors: [(request) => request] });
    const result = await customInstance<Wrapper>('/me');
    expect(result.status).toBe(403);
    expect(result.data).toStrictEqual({ code: 'FORBIDDEN' });
  });

  it.each([
    ['a non-JSON body', '<html>bad gateway</html>', 502],
    ['an empty body', '', 500],
    ['no body', null, 404],
    ['a null-body status', null, 304],
    ['a JSON null body', 'null', 502],
  ])('returns undefined data for %s', async (_name, body, status) => {
    fetchMock.mockResolvedValue(new Response(body, { status }));
    const { customInstance } = createClient('/api', RETURN);
    const result = await customInstance<Wrapper>('/resource');
    expect(result.status).toBe(status);
    expect(result.data).toBeUndefined();
    expect(result.headers).toBeInstanceOf(Headers);
  });

  it('keeps rejecting on a network failure', async () => {
    const failure = new TypeError('Failed to fetch');
    fetchMock.mockRejectedValue(failure);
    const { customInstance } = createClient('/api', RETURN);
    await expect(customInstance('/resource')).rejects.toBe(failure);
  });

  it('rejects when an error body fails partway through reading', async () => {
    const failure = new TypeError('connection lost');
    const stream = new ReadableStream({
      start(controller) {
        controller.error(failure);
      },
    });
    fetchMock.mockResolvedValue(new Response(stream, { status: 500 }));
    const { customInstance } = createClient('/api', RETURN);
    await expect(customInstance('/resource')).rejects.toBe(failure);
  });

  it('returns response wrapper with data, status and headers on success', async () => {
    fetchMock.mockResolvedValue(makeJsonResponse({ value: 42 }));
    const { customInstance } = createClient('/api', RETURN);
    const result = await customInstance<{
      data: { value: number };
      status: number;
      headers: Headers;
    }>('/resource', { method: 'GET' });
    expect(result.data).toStrictEqual({ value: 42 });
    expect(result.status).toBe(200);
    expect(result.headers).toBeInstanceOf(Headers);
  });

  it('returns wrapper with undefined data for 204 responses', async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 204 }));
    const { customInstance } = createClient('/api', RETURN);
    const result = await customInstance<{
      data: undefined;
      status: number;
      headers: Headers;
    }>('/resource', { method: 'DELETE' });
    expect(result.data).toBeUndefined();
    expect(result.status).toBe(204);
  });
});

// ---------------------------------------------------------------------------
// AbortSignal pass-through
// ---------------------------------------------------------------------------

describe('createClient — AbortSignal', () => {
  it('passes signal from RequestInit to the fetch call', async () => {
    const controller = new AbortController();
    const { customInstance } = createClient('/api', RETURN);

    await customInstance('/health', {
      method: 'GET',
      signal: controller.signal,
    });

    const call = fetchMock.mock.calls[0] as unknown[];
    const signal = callSignal(call);
    expect(signal).toBe(controller.signal);
  });
});

// ---------------------------------------------------------------------------
// httpErrors: 'reject' (react-query mode)
// ---------------------------------------------------------------------------

describe("createClient with httpErrors: 'reject'", () => {
  const REJECT = { httpErrors: 'reject' } as const;

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  async function rejection(response: Response): Promise<ApiError> {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response));
    const error: unknown = await createClient('/api', REJECT)
      .customInstance('/x')
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    return error as ApiError;
  }

  it('carries status, parsed data and headers, and keeps the message format', async () => {
    const error = await rejection(makeJsonResponse({ code: 'UNAUTHENTICATED' }, 401));
    expect(error).toMatchObject({ status: 401, data: { code: 'UNAUTHENTICATED' } });
    expect(error.headers.get('content-type')).toBe('application/json');
    expect(error.message).toBe('HTTP 401:  — {"code":"UNAUTHENTICATED"}');
  });

  it.each([
    ['non-JSON', () => new Response('<html>', { status: 502, statusText: 'Bad Gateway' })],
    ['empty', () => new Response('', { status: 502, statusText: 'Bad Gateway' })],
    ['JSON null', () => new Response('null', { status: 502, statusText: 'Bad Gateway' })],
    ['no', () => new Response(null, { status: 502, statusText: 'Bad Gateway' })],
    [
      'unreadable',
      () =>
        new Response(
          new ReadableStream({
            start: (controller) => {
              controller.error(new Error('reset'));
            },
          }),
          { status: 502, statusText: 'Bad Gateway' },
        ),
    ],
  ])('a %s body rejects with undefined data', async (_name, response) => {
    const error = await rejection(response());
    expect(error.status).toBe(502);
    expect(error.data).toBeUndefined();
    expect(error.message).toBe('HTTP 502: Bad Gateway');
  });

  it('still resolves a 2xx with the wrapper', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(makeJsonResponse({ id: 1 })));
    await expect(createClient('/api', REJECT).customInstance('/x')).resolves.toMatchObject({
      status: 200,
      data: { id: 1 },
    });
  });

  it('rejects a network failure with the original error', async () => {
    const failure = new TypeError('Failed to fetch');
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(failure));
    await expect(createClient('/api', REJECT).customInstance('/x')).rejects.toBe(failure);
  });
});
