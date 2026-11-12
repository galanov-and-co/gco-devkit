/**
 * UNIT — the deploy door client (`.github/actions/deploy/src/door.ts`), EXECUTED against a local fake door
 * (hub host plan Phase 41, 41.2).
 *
 * The fake answers each shape a real door gives: connection refused, no headers, Cloudflare's 502, 503, 504
 * and 530, Access's 401 and 403 (its refusal and the deployer's ready answer are `harness/deploy-door-fake.ts`'s,
 * which `devkit-deploy-door.contract.test.ts` checks against a real door), the deployer's JSON refusals (4xx, and its 500 host fault), a stream cut
 * before and after its attempt line, each result line, and a stream holding `job` and `progress` lines
 * between the attempt and the result. Timers are faked (`setTimeout` alone), so the 30 s header timeout and
 * the 10 s and 30 s retry waits are stepped exactly; the sockets are real.
 *
 * The red cases each block exists for: a 403 counted as unreachable; a retry after an attempt id; a `job`
 * line or its time dropped, or the output held until the result line (Phase 51's readings found nothing in the
 * job's log); a request without the client's own User-Agent (the doors' zone refuses a client's default one).
 */

import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  deploy,
  HEADER_TIMEOUT_MS,
  IDLE_TIMEOUT_MS,
  ready,
  readyThenDeploy,
  type Classified,
  type DeployRequest,
  type DoorOptions,
} from '../../../../.github/actions/deploy/src/door.ts';
import { answerAccessRefusal, answerReady } from '../harness/deploy-door-fake.js';

const UA = 'gco-devkit-deploy/test';
const REQUEST: DeployRequest = {
  tenant: 'app-stub',
  tag: 'go-web-v1.2.3',
  images: [`ghcr.io/galanov-and-co/gco-app-stub/go-web@sha256:${'a'.repeat(64)}`],
};

interface Seen {
  readonly method: string;
  readonly url: string;
  readonly headers: IncomingMessage['headers'];
  readonly body: string;
}

type Handler = (req: Seen, res: ServerResponse, n: number) => void;

let server: Server | undefined;
let seen: Seen[] = [];
let printed: string[] = [];

/** Lets real socket I/O run while `setTimeout` is faked. */
async function until(condition: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 5000; i += 1) {
    if (condition()) return;
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  throw new Error(`timed out waiting for ${what}`);
}

async function fakeDoor(handler: Handler): Promise<URL> {
  seen = [];
  server = createServer((req, res) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (chunk: string) => (body += chunk));
    req.on('end', () => {
      const entry = { method: req.method ?? '', url: req.url ?? '', headers: req.headers, body };
      seen.push(entry);
      handler(entry, res, seen.length);
    });
  });
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
  return new URL(`http://127.0.0.1:${String((server.address() as AddressInfo).port)}`);
}

/** An origin no one listens on. */
async function closedOrigin(): Promise<URL> {
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const port = (probe.address() as AddressInfo).port;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  return new URL(`http://127.0.0.1:${String(port)}`);
}

function options(origin: URL, extra: Partial<DoorOptions> = {}): DoorOptions {
  return {
    origin,
    accessClientId: 'id.access',
    accessClientSecret: 'access-secret',
    userAgent: UA,
    print: (line) => printed.push(line),
    ...extra,
  };
}

const once = { retryDelaysMs: [] as number[] };

/** Values a real Access refusal carries about its caller (synthetic here): none may reach a detail or a CI log. */
const CALLER_VALUES = ['198.51.100.7', '3f2504e0-4f89-41d3-9a0c-0305e82c3301', 'deadbeef'.repeat(4)] as const;
const LEAKY_ACCESS_BODY = {
  message: "Forbidden. You don't have permission to view this.",
  status_code: 403,
  ip_address: CALLER_VALUES[0],
  device_id: CALLER_VALUES[1],
  gateway_account_id: CALLER_VALUES[2],
};
const token = (): Promise<string> => Promise.resolve('oidc-token');

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

function streamHead(res: ServerResponse): void {
  res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
  res.flushHeaders();
}

beforeEach(() => {
  printed = [];
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
});

afterEach(async () => {
  vi.useRealTimers();
  if (server) {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server!.close(() => resolve()));
    server = undefined;
  }
});

describe('door.ts — classification', () => {
  it('connection refused is unreachable', async () => {
    const result = await ready(options(await closedOrigin(), once));
    expect(result.outcome).toBe('unreachable');
    expect(result.detail).toBe('ECONNREFUSED');
  });

  it('no response headers within 30 s is unreachable, and 1 ms less is not yet', async () => {
    const origin = await fakeDoor(() => undefined);
    let result: Classified | undefined;
    void deploy(options(origin, once), REQUEST, token).then((r) => (result = r));
    await until(() => seen.length === 1, 'the request');
    await vi.advanceTimersByTimeAsync(HEADER_TIMEOUT_MS - 1);
    expect(result).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    await until(() => result !== undefined, 'the timeout');
    expect(result).toMatchObject({ outcome: 'unreachable', detail: 'no response headers within 30 s' });
    expect(HEADER_TIMEOUT_MS).toBe(30_000);
  });

  it.each([502, 503, 504, 530])('HTTP %i from the edge or the tunnel is unreachable, on both calls', async (status) => {
    const origin = await fakeDoor((_req, res) => {
      res.writeHead(status, { 'Content-Type': 'text/html' });
      res.end('<html>cloudflare</html>');
    });
    expect((await ready(options(origin, once))).outcome).toBe('unreachable');
    expect((await deploy(options(origin, once), REQUEST, token)).outcome).toBe('unreachable');
  });

  it.each([401, 403] as const)('Access refusing CI (HTTP %i) is failed, never unreachable', async (status) => {
    const origin = await fakeDoor((_req, res) => answerAccessRefusal(res, status));
    const result = await deploy(options(origin), REQUEST, token);
    expect(result).toMatchObject({ outcome: 'failed', status, refusedBy: 'access' });
    // Read as Access's, never as the deployer's: a deployer refusal's detail is `HTTP <status> <code>: <reason>`.
    expect(result.detail).toBe(`HTTP ${String(status)} refused by Access`);
    expect(result.detail).not.toContain('(no code)');
    expect(seen).toHaveLength(1);
  });

  it("Access's JSON refusal names no caller value from its body: no address, device ID or account ID", async () => {
    const origin = await fakeDoor((_req, res) => {
      res.writeHead(403, { 'Content-Type': 'application/json', 'cf-access-aud': 'aud', 'cf-access-domain': 'door' });
      res.end(JSON.stringify(LEAKY_ACCESS_BODY));
    });
    const result = await ready(options(origin));
    for (const value of CALLER_VALUES) expect(result.detail).not.toContain(value);
    expect(result).toMatchObject({ outcome: 'failed', status: 403, refusedBy: 'access' });
    expect(result.detail).toBe('HTTP 403 refused by Access');
  });

  it('a refusal neither the deployer\'s JSON nor Access\'s is named by its status and media type, never its text', async () => {
    const origin = await fakeDoor((_req, res) => {
      res.writeHead(502, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<html>bad gateway for ${CALLER_VALUES.join(' ')}</html>`);
    });
    const result = await ready(options(origin, once));
    expect(result).toMatchObject({ outcome: 'unreachable', status: 502, refusedBy: 'other' });
    expect(result.detail).toBe('HTTP 502 (a text/html body, not a deployer refusal)');
  });

  it("a deployer refusal that passed through Access, carrying its cf-access-* headers, is still the deployer's", async () => {
    const origin = await fakeDoor((_req, res) => {
      res.writeHead(403, { 'Content-Type': 'application/json', 'cf-access-aud': 'aud', 'cf-access-domain': 'door' });
      res.end(JSON.stringify({ refused: 'claims.ref', reason: 'ref is not main' }));
    });
    const result = await ready(options(origin));
    expect(result).toMatchObject({ outcome: 'failed', status: 403, refusedBy: 'deployer' });
    expect(result.detail).toBe('HTTP 403 claims.ref: ref is not main');
  });

  it("a redirect to Access's login is failed", async () => {
    const origin = await fakeDoor((_req, res) => {
      res.writeHead(302, { Location: 'https://example.cloudflareaccess.com/login' });
      res.end();
    });
    expect((await ready(options(origin))).outcome).toBe('failed');
    expect(seen).toHaveLength(1);
  });

  it.each([
    [401, 'oidc.missing', 'no bearer token'],
    [400, 'request.invalid', 'the request names no image'],
    [403, 'claims.workflow', 'job_workflow_ref is not gco-release-deploy-staging.yml at a tag'],
    [400, 'images.undeclared', 'an image is none the tenant declares'],
    [500, 'tenant.unreadable', "its tenant.json is refused"],
  ])('the deployer refusing (HTTP %i %s) is failed, with its code and reason', async (status, code, reason) => {
    const origin = await fakeDoor((_req, res) => json(res, status, { refused: code, reason }));
    const result = await deploy(options(origin), REQUEST, token);
    expect(result).toMatchObject({ outcome: 'failed', status });
    expect(result.detail).toBe(`HTTP ${String(status)} ${code}: ${reason}`);
    expect(result.refusedBy).toBe('deployer');
    expect(seen).toHaveLength(1);
  });

  it('a stream cut before its attempt line is unreachable', async () => {
    const origin = await fakeDoor((_req, res) => {
      streamHead(res);
      setImmediate(() => res.socket?.destroy());
    });
    const result = await deploy(options(origin, once), REQUEST, token);
    expect(result).toMatchObject({ outcome: 'unreachable', detail: 'the stream ended before the attempt line' });
    expect(result.attempt).toBeUndefined();
  });

  it('a stream cut after its attempt line is failed, naming the attempt', async () => {
    const origin = await fakeDoor((_req, res) => {
      streamHead(res);
      res.write('{"attempt": 41}\n');
      setImmediate(() => res.socket?.destroy());
    });
    const result = await deploy(options(origin), REQUEST, token);
    expect(result).toMatchObject({ outcome: 'failed', attempt: 41 });
    expect(result.detail).toBe('the stream ended after attempt 41 without a result');
  });

  it('a result line `succeeded` is succeeded', async () => {
    const origin = await fakeDoor((_req, res) => {
      streamHead(res);
      res.end('{"attempt": 7}\n{"result": "succeeded", "reason": null}\n');
    });
    expect(await deploy(options(origin), REQUEST, token)).toMatchObject({ outcome: 'succeeded', attempt: 7 });
  });

  it('a result line `failed` is failed, with its reason', async () => {
    const origin = await fakeDoor((_req, res) => {
      streamHead(res);
      res.end('{"attempt": 8}\n{"result": "failed", "reason": "deployer.migration_failed: exit 1"}\n');
    });
    const result = await deploy(options(origin), REQUEST, token);
    expect(result).toMatchObject({ outcome: 'failed', attempt: 8 });
    expect(result.detail).toBe('result failed: deployer.migration_failed: exit 1');
  });

  it('a stream with job and progress lines is classified by its result line alone', async () => {
    const lines = [
      '{"attempt": 9}',
      '{"job": "migrate: result failed earlier", "time": "2026-11-12T01:00:00Z"}',
      '{"progress": "job", "time": "2026-11-12T01:00:15Z"}',
      '{"job": "{\\"result\\": \\"failed\\"}", "time": "2026-11-12T01:00:16Z"}',
      '{"progress": "rollout", "time": "2026-11-12T01:00:30Z"}',
      '{"result": "succeeded", "reason": null}',
    ];
    const origin = await fakeDoor((_req, res) => {
      streamHead(res);
      res.end(`${lines.join('\n')}\n`);
    });
    expect(await deploy(options(origin), REQUEST, token)).toMatchObject({ outcome: 'succeeded', attempt: 9 });
  });

  it('a stream that does not open with an attempt line is failed, not retried', async () => {
    const origin = await fakeDoor((_req, res) => {
      streamHead(res);
      res.end('{"progress": "job"}\n');
    });
    expect((await deploy(options(origin), REQUEST, token)).outcome).toBe('failed');
    expect(seen).toHaveLength(1);
  });

  it('sends its own User-Agent, the Access token, the OIDC bearer and the request, on both calls', async () => {
    const origin = await fakeDoor((req, res) => {
      if (req.url === '/ready') {
        answerReady(res);
        return;
      }
      streamHead(res);
      res.end('{"attempt": 1}\n{"result": "succeeded", "reason": null}\n');
    });
    await readyThenDeploy(options(origin), REQUEST, token);
    expect(seen.map((s) => `${s.method} ${s.url}`)).toEqual(['GET /ready', 'POST /deploy']);
    for (const request of seen) {
      expect(request.headers['user-agent']).toBe(UA);
      expect(request.headers['cf-access-client-id']).toBe('id.access');
      expect(request.headers['cf-access-client-secret']).toBe('access-secret');
    }
    expect(seen[0]!.headers.authorization).toBeUndefined();
    expect(seen[1]!.headers.authorization).toBe('Bearer oidc-token');
    expect(seen[1]!.headers['content-type']).toBe('application/json');
    expect(JSON.parse(seen[1]!.body)).toEqual({ tenant: REQUEST.tenant, tag: REQUEST.tag, images: REQUEST.images });
  });
});

describe('door.ts — retries', () => {
  it('unreachable is tried 3 times, 10 s then 30 s apart, then given up', async () => {
    const origin = await fakeDoor((_req, res) => json(res, 503, {}));
    let result: Classified | undefined;
    void ready(options(origin)).then((r) => (result = r));

    await until(() => printed.some((l) => l.includes('next in 10 s')), 'the first wait');
    await vi.advanceTimersByTimeAsync(9_999);
    expect(seen).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    await until(() => printed.some((l) => l.includes('next in 30 s')), 'the second wait');
    expect(seen).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(29_999);
    expect(seen).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    await until(() => result !== undefined, 'the third attempt');
    expect(seen).toHaveLength(3);
    expect(result?.outcome).toBe('unreachable');
    await vi.advanceTimersByTimeAsync(120_000);
    expect(seen).toHaveLength(3);
  });

  it('an unreachable door that comes back is used', async () => {
    const origin = await fakeDoor((_req, res, n) => (n === 1 ? json(res, 502, {}) : answerReady(res)));
    let result: Classified | undefined;
    void ready(options(origin)).then((r) => (result = r));
    await until(() => printed.some((l) => l.includes('next in 10 s')), 'the wait');
    await vi.advanceTimersByTimeAsync(10_000);
    await until(() => result !== undefined, 'the second attempt');
    expect(result?.outcome).toBe('succeeded');
    expect(seen).toHaveLength(2);
  });

  it('no call is retried after an attempt id has arrived', async () => {
    const origin = await fakeDoor((_req, res) => {
      streamHead(res);
      res.write('{"attempt": 12}\n');
      setImmediate(() => res.socket?.destroy());
    });
    const result = await deploy(options(origin), REQUEST, token);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(result).toMatchObject({ outcome: 'failed', attempt: 12 });
    expect(seen).toHaveLength(1);
  });

  it('failed is never retried', async () => {
    const origin = await fakeDoor((_req, res) => json(res, 403, { refused: 'claims.ref', reason: 'ref' }));
    const result = await deploy(options(origin), REQUEST, token);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(result.outcome).toBe('failed');
    expect(seen).toHaveLength(1);
  });

  it('a POST retried before its attempt line asks for a fresh OIDC token each time', async () => {
    const origin = await fakeDoor((_req, res, n) => {
      if (n < 3) {
        json(res, 530, {});
        return;
      }
      streamHead(res);
      res.end('{"attempt": 3}\n{"result": "succeeded", "reason": null}\n');
    });
    let tokens = 0;
    let result: Classified | undefined;
    void deploy(options(origin), REQUEST, () => Promise.resolve(`t${String(++tokens)}`)).then((r) => (result = r));
    await until(() => seen.length === 1, 'the first POST');
    await vi.advanceTimersByTimeAsync(10_000);
    await until(() => seen.length === 2, 'the second POST');
    await vi.advanceTimersByTimeAsync(30_000);
    await until(() => result !== undefined, 'the third POST');
    expect(result?.outcome).toBe('succeeded');
    expect(seen.map((s) => s.headers.authorization)).toEqual(['Bearer t1', 'Bearer t2', 'Bearer t3']);
  });

  it('a door unreachable at GET /ready is reported before any POST /deploy', async () => {
    const origin = await fakeDoor((_req, res) => json(res, 502, {}));
    let result: Classified | undefined;
    void readyThenDeploy(options(origin), REQUEST, token).then((r) => (result = r));
    await until(() => seen.length === 1, 'the first GET');
    await vi.advanceTimersByTimeAsync(10_000);
    await until(() => seen.length === 2, 'the second GET');
    await vi.advanceTimersByTimeAsync(30_000);
    await until(() => result !== undefined, 'the third GET');
    expect(result?.outcome).toBe('unreachable');
    expect(result?.detail).toMatch(/^GET \/ready: /);
    expect(seen.map((s) => `${s.method} ${s.url}`)).toEqual(['GET /ready', 'GET /ready', 'GET /ready']);
  });

  it('a deployer refusing GET /ready (Access 403) sends no POST /deploy', async () => {
    const origin = await fakeDoor((_req, res) => json(res, 403, {}));
    const result = await readyThenDeploy(options(origin), REQUEST, token);
    expect(result.outcome).toBe('failed');
    expect(seen.map((s) => `${s.method} ${s.url}`)).toEqual(['GET /ready']);
  });
});

describe('door.ts — a connection reset once the response has started', () => {
  // A reset (ECONNRESET), not a clean close: the request's `error` event fires after the stream has begun,
  // and must not read as unreachable, retry the POST, or claim nothing reached the deployer.
  async function resetAfter(body: string, lastLine: string): Promise<Classified> {
    let response: ServerResponse | undefined;
    const origin = await fakeDoor((_req, res) => {
      streamHead(res);
      res.write(body);
      response = res;
    });
    let result: Classified | undefined;
    void deploy(options(origin), REQUEST, token).then((r) => (result = r));
    // The reset lands only once the client has read the line, as it would after a real deploy's line.
    await until(() => printed.includes(lastLine), `the client to print ${lastLine}`);
    response?.socket?.resetAndDestroy();
    // Drive any retry waits: a reset misread as unreachable would POST again.
    for (let i = 0; i < 10 && result === undefined; i += 1) {
      await vi.advanceTimersByTimeAsync(10_000);
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    await until(() => result !== undefined, 'the outcome');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(seen.filter((s) => s.method === 'POST')).toHaveLength(1);
    return result!;
  }

  it('after the attempt line is failed with the attempt id', async () => {
    const result = await resetAfter('{"attempt": 41}\n', '{"attempt": 41}');
    expect(result).toMatchObject({ outcome: 'failed', attempt: 41 });
    expect(result.detail).toBe('the stream ended after attempt 41 without a result');
  });

  it('after a `succeeded` result line is succeeded', async () => {
    const line = '{"result": "succeeded", "reason": null}';
    const result = await resetAfter(`{"attempt": 42}\n${line}\n`, line);
    expect(result).toMatchObject({ outcome: 'succeeded', attempt: 42 });
  });

  it('after a `failed` result line is failed with its code', async () => {
    const line = '{"result": "failed", "reason": "deployer.rollout_failed"}';
    const result = await resetAfter(`{"attempt": 43}\n${line}\n`, line);
    expect(result).toMatchObject({ outcome: 'failed', attempt: 43 });
    expect(result.detail).toBe('result failed: deployer.rollout_failed');
  });
});

describe('door.ts — the stream idle timeout', () => {
  it('silence after the attempt line is failed with the attempt id at 150 s, and not before', async () => {
    const origin = await fakeDoor((_req, res) => {
      streamHead(res);
      res.write('{"attempt": 44}\n');
    });
    let result: Classified | undefined;
    void deploy(options(origin), REQUEST, token).then((r) => (result = r));
    await until(() => printed.includes('{"attempt": 44}'), 'the attempt line');
    expect(IDLE_TIMEOUT_MS).toBe(150_000);
    await vi.advanceTimersByTimeAsync(IDLE_TIMEOUT_MS - 1);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(result).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    await until(() => result !== undefined, 'the idle timeout');
    expect(result).toMatchObject({ outcome: 'failed', attempt: 44 });
    expect(result?.detail).toBe('the stream was silent for 150 s after attempt 44');
    expect(seen.filter((s) => s.method === 'POST')).toHaveLength(1);
  });

  it('silence before the attempt line is unreachable', async () => {
    const origin = await fakeDoor((_req, res) => {
      streamHead(res);
    });
    let result: Classified | undefined;
    void deploy(options(origin, once), REQUEST, token).then((r) => (result = r));
    await until(() => seen.length === 1, 'the POST');
    // The idle timer starts when the client reads the headers, a little after the fake door sees the POST:
    // let that I/O land before the clock moves.
    for (let i = 0; i < 200; i += 1) await new Promise<void>((resolve) => setImmediate(resolve));
    await vi.advanceTimersByTimeAsync(IDLE_TIMEOUT_MS - 1);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(result).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    await until(() => result !== undefined, 'the idle timeout');
    expect(result).toMatchObject({ outcome: 'unreachable' });
    expect(result?.detail).toBe('the stream was silent for 150 s before the attempt line');
  });
});

describe('door.ts — prints every stream line in order', () => {
  it('prints each line as it arrives, verbatim, before the next is sent', async () => {
    const lines = [
      '{"attempt": 21}',
      '{"job": "goose: applying 20261107234041_app_stub__create_row.sql", "time": "2026-11-12T01:00:01Z"}',
      '{"progress": "job", "time": "2026-11-12T01:00:15Z"}',
      '{"job": "goose: successfully migrated database", "time": "2026-11-12T01:00:16Z"}',
      '{"progress": "rollout", "time": "2026-11-12T01:00:30Z"}',
      '{"result": "succeeded", "reason": null}',
    ];
    // The fake writes one line, then waits until the client has printed it before writing the next: a
    // client that holds its output until the result line never prints the first, and the fake never ends.
    let response: ServerResponse | undefined;
    const origin = await fakeDoor((_req, res) => {
      streamHead(res);
      response = res;
    });
    let result: Classified | undefined;
    void deploy(options(origin), REQUEST, token).then((r) => (result = r));
    await until(() => response !== undefined, 'the request');
    for (const [index, line] of lines.entries()) {
      response!.write(`${line}\n`);
      await until(() => printed.length === index + 1, `line ${String(index + 1)} printed as it arrived`);
    }
    response!.end();
    await until(() => result !== undefined, 'the end');
    expect(printed).toEqual(lines);
    expect(result?.outcome).toBe('succeeded');
  });

  it('prints a line split across chunks once, whole', async () => {
    const origin = await fakeDoor((_req, res) => {
      streamHead(res);
      res.write('{"attempt": 22}\n{"job": "half');
      setImmediate(() => res.end(' and half", "time": "2026-11-12T01:00:01Z"}\n{"result": "failed", "reason": null}'));
    });
    const result = await deploy(options(origin), REQUEST, token);
    expect(printed).toEqual([
      '{"attempt": 22}',
      '{"job": "half and half", "time": "2026-11-12T01:00:01Z"}',
      '{"result": "failed", "reason": null}',
    ]);
    expect(result.outcome).toBe('failed');
  });
});
