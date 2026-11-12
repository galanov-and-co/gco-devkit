/**
 * The deploy door client: `GET /ready` and `POST /deploy` through one environment's deploy door, each call
 * classified by what it has received: "cannot reach" against "deploy failed".
 *
 * - `unreachable`: nothing from the deployer before its first `{"attempt": <id>}` line. A DNS, TCP or TLS
 *   error; no response headers within 30 s; an HTTP 502, 503, 504 or 530 (Cloudflare's edge or the tunnel:
 *   a stopped Traefik or deployer gives 502 or 503 through cloudflared, a host down gives 530); a 200 stream
 *   that ends before its attempt line. Only this outcome is retried: 3 attempts, 10 s then 30 s apart.
 * - `failed`: a 4xx (the deployer's JSON refusal, or Access's own 401 or 403: CI's credential is wrong,
 *   which is never the host's absence); any other 5xx (the deployer's host fault, `tenant.unreadable`); a
 *   redirect (Access sending an unauthenticated caller to its login); a result line `failed`; a stream that
 *   ends, or goes silent, after the attempt line without a result. Never retried: once an attempt id has
 *   arrived the deploy runs on on the host, and the client going away ends nothing.
 * - `succeeded`: a result line `succeeded`.
 *
 * An answer its status decides is also read for who refused it (`refusedBy`): the deployer, whose JSON
 * `{"refused","reason"}` is printed; Access, by its `cf-access-*` headers or a redirect; or neither (another
 * layer, or a router's own 404 or 405, the deployer's among them), named by status and media type alone. Only
 * the deployer's own words are printed: Access's JSON refusal carries the caller's address, device and account
 * IDs, and the step prints `detail` into the caller's CI log, so no other body's text reaches it.
 *
 * Every line of the stream is printed as it arrives, verbatim, in order, so the job's log holds the deploy's
 * whole timeline (the attempt, `job`, `progress` and result lines).
 *
 * Node builtins only, so the action runs it with no install. Every timer goes through `globalThis.setTimeout`
 * at call time, so a test's fake timers drive the header timeout, the idle timeout and the retry waits.
 *
 * Every request carries its own User-Agent: the zone the doors live in refuses a client's default one.
 */

import http from 'node:http';
import https from 'node:https';

export type Outcome = 'succeeded' | 'failed' | 'unreachable';

/** Who refused an answer its status decided: the deployer's JSON refusal, Access, or neither (`other`). */
export type RefusedBy = 'deployer' | 'access' | 'other';

/** One call's classification. */
export interface Classified {
  readonly outcome: Outcome;
  /** The attempt id, once the deployer has sent its attempt line. */
  readonly attempt?: number | string;
  /** The HTTP status, when headers arrived. */
  readonly status?: number;
  /** Who refused it, for an answer its status decided (not a 200). */
  readonly refusedBy?: RefusedBy;
  /** Why, in one line: the deployer's refusal code and reason, a result reason, or the transport error. */
  readonly detail: string;
}

export interface DoorOptions {
  /** The door's origin: `https://<door hostname>` in CI, a local fake's `http://127.0.0.1:<port>` in tests. */
  readonly origin: URL;
  readonly accessClientId: string;
  readonly accessClientSecret: string;
  readonly userAgent: string;
  /** Each stream line, verbatim, and each of the client's own log lines. */
  readonly print: (line: string) => void;
  readonly headerTimeoutMs?: number;
  readonly idleTimeoutMs?: number;
  /** The waits between attempts; one more attempt than waits. */
  readonly retryDelaysMs?: readonly number[];
}

/** The request `POST /deploy` takes (gco-platform `deployer/README.md`, "The request"). */
export interface DeployRequest {
  readonly tenant: string;
  readonly tag: string;
  readonly images: readonly string[];
}

export const HEADER_TIMEOUT_MS = 30_000;
/**
 * The deployer writes a progress line every 15 s from the attempt line on, so a stream silent this long has
 * been cut somewhere the socket did not report (Cloudflare closes an idle proxied response at 125 s).
 */
export const IDLE_TIMEOUT_MS = 150_000;
export const RETRY_DELAYS_MS: readonly number[] = [10_000, 30_000];

/** Statuses that mean the request never reached a deployer that could answer. */
export const UNREACHABLE_STATUSES: ReadonlySet<number> = new Set([502, 503, 504, 530]);

/** At most this much of an error body is read. */
const ERROR_BODY_LIMIT = 4096;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    globalThis.setTimeout(resolve, ms);
  });
}

/** A refusal read: who refused, and one line naming it. */
export interface Refusal {
  readonly by: RefusedBy;
  readonly detail: string;
}

/**
 * One line naming a refusal. The deployer's `{"refused","reason"}` is named by its code and reason; any other
 * answer by its status and who gave it (Access, by its `cf-access-*` headers or a redirect) or its media type,
 * never by its body, which may carry the caller's address and IDs.
 */
export function describeRefusal(
  status: number,
  body: string,
  headers: Readonly<Record<string, string | string[] | undefined>> = {},
): Refusal {
  const code = String(status);
  try {
    const parsed: unknown = JSON.parse(body);
    if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const record = parsed as Record<string, unknown>;
      const refused = typeof record['refused'] === 'string' ? record['refused'] : undefined;
      const reason = typeof record['reason'] === 'string' ? record['reason'] : undefined;
      if (refused !== undefined || reason !== undefined) {
        return { by: 'deployer', detail: `HTTP ${code} ${refused ?? '(no code)'}: ${reason ?? '(no reason)'}` };
      }
    }
  } catch {
    // Not JSON: a page or text, named below by its status and headers alone.
  }
  if (status >= 300 && status < 400) {
    return { by: 'access', detail: `HTTP ${code} (a redirect: Access refused the service token)` };
  }
  if (Object.keys(headers).some((name) => name.toLowerCase().startsWith('cf-access-'))) {
    return { by: 'access', detail: `HTTP ${code} refused by Access` };
  }
  const contentType = headers['content-type'];
  const media = (Array.isArray(contentType) ? contentType[0] : contentType)?.split(';')[0]?.trim() ?? '';
  if (body.trim() === '') return { by: 'other', detail: `HTTP ${code} with no body` };
  return { by: 'other', detail: `HTTP ${code} (a ${media === '' ? 'body with no media type' : `${media} body`}, not a deployer refusal)` };
}

/** The outcome a status alone decides, before any body is read; undefined for a 200. */
export function classifyStatus(status: number): Outcome | undefined {
  if (status === 200) return undefined;
  if (UNREACHABLE_STATUSES.has(status)) return 'unreachable';
  return 'failed';
}

interface Exchange {
  readonly method: 'GET' | 'POST';
  readonly path: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body?: string;
  /** Read a 200's body as the deploy stream; otherwise a 200 is the whole answer. */
  readonly stream: boolean;
}

function exchange(options: DoorOptions, ex: Exchange): Promise<Classified> {
  const headerTimeoutMs = options.headerTimeoutMs ?? HEADER_TIMEOUT_MS;
  const idleTimeoutMs = options.idleTimeoutMs ?? IDLE_TIMEOUT_MS;
  const url = new URL(ex.path, options.origin);
  const transport = url.protocol === 'https:' ? https : http;

  return new Promise<Classified>((resolve) => {
    let settled = false;
    // Set once headers arrive: from then on the response's own close path decides, since a reset after the
    // attempt line must read as what the stream had shown, never as unreachable.
    let responded = false;
    const settle = (result: Classified): void => {
      if (settled) return;
      settled = true;
      resolve(result);
    };

    const request = transport.request(url, {
      method: ex.method,
      // A fresh connection per call: a pooled socket the far side already closed would read as this
      // call's failure.
      agent: false,
      headers: {
        'User-Agent': options.userAgent,
        'CF-Access-Client-Id': options.accessClientId,
        'CF-Access-Client-Secret': options.accessClientSecret,
        ...ex.headers,
        ...(ex.body === undefined ? {} : { 'Content-Length': String(Buffer.byteLength(ex.body)) }),
      },
    });

    const headerTimer = globalThis.setTimeout(() => {
      settle({ outcome: 'unreachable', detail: `no response headers within ${String(headerTimeoutMs / 1000)} s` });
      request.destroy();
    }, headerTimeoutMs);

    request.on('error', (error: NodeJS.ErrnoException) => {
      if (responded) return;
      globalThis.clearTimeout(headerTimer);
      settle({ outcome: 'unreachable', detail: error.code ?? error.message });
    });

    request.on('response', (response) => {
      responded = true;
      globalThis.clearTimeout(headerTimer);
      const status = response.statusCode ?? 0;
      const decided = classifyStatus(status);
      response.setEncoding('utf8');

      if (decided !== undefined || !ex.stream) {
        let body = '';
        response.on('data', (chunk: string) => {
          if (body.length < ERROR_BODY_LIMIT) body += chunk.slice(0, ERROR_BODY_LIMIT - body.length);
        });
        const finish = (): void => {
          if (decided === undefined) {
            settle({ outcome: 'succeeded', status, detail: `HTTP ${String(status)}` });
          } else {
            const refusal = describeRefusal(status, body, response.headers);
            settle({ outcome: decided, status, refusedBy: refusal.by, detail: refusal.detail });
          }
        };
        response.on('end', finish);
        // A cut error body still decides by its status.
        response.on('close', finish);
        response.on('error', () => undefined);
        return;
      }

      let attempt: number | string | undefined;
      let result: Classified | undefined;
      let buffer = '';
      let protocolError: string | undefined;
      let idled = false;

      let idleTimer = globalThis.setTimeout(onIdle, idleTimeoutMs);
      function onIdle(): void {
        idled = true;
        response.destroy();
      }

      const takeLine = (line: string): void => {
        if (line.trim() === '') return;
        options.print(line);
        if (protocolError !== undefined || result !== undefined) return;
        let parsed: Record<string, unknown> | undefined;
        try {
          const value: unknown = JSON.parse(line);
          if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
            parsed = value as Record<string, unknown>;
          }
        } catch {
          parsed = undefined;
        }
        if (attempt === undefined) {
          const id = parsed?.['attempt'];
          if (typeof id === 'number' || typeof id === 'string') {
            attempt = id;
          } else {
            protocolError = 'the stream did not open with an attempt line';
          }
          return;
        }
        if (parsed !== undefined && 'result' in parsed) {
          const value = parsed['result'];
          const reason = typeof parsed['reason'] === 'string' ? parsed['reason'] : null;
          if (value === 'succeeded') {
            result = { outcome: 'succeeded', status, attempt, detail: 'result succeeded' };
          } else {
            result = {
              outcome: 'failed',
              status,
              attempt,
              detail: `result ${String(value)}${reason === null ? '' : `: ${reason}`}`,
            };
          }
        }
      };

      response.on('data', (chunk: string) => {
        globalThis.clearTimeout(idleTimer);
        idleTimer = globalThis.setTimeout(onIdle, idleTimeoutMs);
        buffer += chunk;
        let newline = buffer.indexOf('\n');
        while (newline !== -1) {
          takeLine(buffer.slice(0, newline).replace(/\r$/, ''));
          buffer = buffer.slice(newline + 1);
          newline = buffer.indexOf('\n');
        }
      });

      const finish = (): void => {
        globalThis.clearTimeout(idleTimer);
        if (buffer !== '') {
          takeLine(buffer);
          buffer = '';
        }
        if (result !== undefined) {
          settle(result);
        } else if (protocolError !== undefined) {
          settle({ outcome: 'failed', status, ...(attempt === undefined ? {} : { attempt }), detail: protocolError });
        } else if (attempt === undefined) {
          // Nothing was admitted, so nothing runs on the host: safe to try again.
          settle({
            outcome: 'unreachable',
            status,
            detail: idled
              ? `the stream was silent for ${String(idleTimeoutMs / 1000)} s before the attempt line`
              : 'the stream ended before the attempt line',
          });
        } else {
          settle({
            outcome: 'failed',
            status,
            attempt,
            detail: idled
              ? `the stream was silent for ${String(idleTimeoutMs / 1000)} s after attempt ${String(attempt)}`
              : `the stream ended after attempt ${String(attempt)} without a result`,
          });
        }
      };
      response.on('end', finish);
      response.on('close', finish);
      response.on('error', () => undefined);
    });

    request.end(ex.body);
  });
}

/** Runs `call` until it is not `unreachable` or the attempts are spent, waiting between them. */
async function withRetries(
  options: DoorOptions,
  label: string,
  call: () => Promise<Classified>,
): Promise<Classified> {
  const delays = options.retryDelaysMs ?? RETRY_DELAYS_MS;
  const attempts = delays.length + 1;
  for (let n = 1; ; n += 1) {
    const result = await call();
    if (result.outcome !== 'unreachable') return result;
    if (n >= attempts) {
      options.print(`deploy: ${label}: unreachable (${result.detail}); attempt ${String(n)} of ${String(attempts)}, giving up`);
      return result;
    }
    const wait = delays[n - 1] ?? 0;
    options.print(
      `deploy: ${label}: unreachable (${result.detail}); attempt ${String(n)} of ${String(attempts)}, ` +
        `next in ${String(wait / 1000)} s`,
    );
    await sleep(wait);
  }
}

/** `GET /ready`, retried while unreachable: `succeeded` when the deployer and its database answer. */
export function ready(options: DoorOptions): Promise<Classified> {
  return withRetries(options, 'GET /ready', () =>
    exchange(options, { method: 'GET', path: '/ready', headers: { Accept: 'application/json' }, stream: false }),
  );
}

/**
 * `POST /deploy`, retried while unreachable, which is only ever before an attempt id. `token` is asked for
 * GitHub's OIDC token afresh before each attempt.
 */
export function deploy(
  options: DoorOptions,
  request: DeployRequest,
  token: () => Promise<string>,
): Promise<Classified> {
  const body = JSON.stringify({ tenant: request.tenant, tag: request.tag, images: request.images });
  return withRetries(options, 'POST /deploy', async () => {
    const bearer = await token();
    return exchange(options, {
      method: 'POST',
      path: '/deploy',
      headers: {
        Authorization: `Bearer ${bearer}`,
        'Content-Type': 'application/json',
        Accept: 'application/x-ndjson',
      },
      body,
      stream: true,
    });
  });
}

/** `GET /ready`, then `POST /deploy` only when the deployer answered ready. */
export async function readyThenDeploy(
  options: DoorOptions,
  request: DeployRequest,
  token: () => Promise<string>,
): Promise<Classified> {
  const readiness = await ready(options);
  if (readiness.outcome !== 'succeeded') {
    return { ...readiness, detail: `GET /ready: ${readiness.detail}` };
  }
  return deploy(options, request, token);
}
