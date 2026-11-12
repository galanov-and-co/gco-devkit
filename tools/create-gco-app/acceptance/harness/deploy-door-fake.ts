/**
 * The local fake deploy door's two answers a real door is checked against (hub host plan Phase 41, 41.2):
 * the deployer's `GET /ready` when it is ready, and Access's refusal of a request with no service token.
 *
 * `devkit-deploy-door.unit.test.ts` answers with these, and `devkit-deploy-door.contract.test.ts` puts the same
 * request to a real door and to `answerFakeDoor` and compares the two answers' shapes (`shapeDifferences`), so
 * the fake the unit tests trust is the one the contract reads.
 *
 * A shape is what a client can tell apart, and holds no value a real answer carries about its caller: the
 * status, the media type, the names of Access's `cf-access-*` headers (never their values), the redirect's
 * host, and the body: a JSON object's keys with their types (the value only for `VALUE_KEYS`), an HTML page's
 * title, or a text body's first line.
 */

import type { IncomingMessage, ServerResponse } from 'node:http';

import type { Classified } from '../../../../.github/actions/deploy/src/door.ts';

/** The deployer's ready answer (gco-platform `deployer/internal/server/server.go`, `ready`). */
export const READY_BODY = '{"status":"ready"}\n';

/** The title of Access's own refusal page, answered to a request that does not accept JSON. */
export const ACCESS_REFUSAL_TITLE = 'Error ・ Cloudflare Access';

/** The header prefix of Access's own answers (`cf-access-aud`, `cf-access-domain`). */
export const ACCESS_HEADER_PREFIX = 'cf-access-';

/** The host suffix of Access's team login, where it redirects a browser it refuses. */
export const ACCESS_LOGIN_SUFFIX = '.cloudflareaccess.com';

/** JSON keys whose value is part of the shape: the deployer's `status` and refusal code, Access's status. */
export const VALUE_KEYS: ReadonlySet<string> = new Set(['status', 'refused', 'status_code']);

/** The keys `door.ts` reads a refusal as the deployer's by: in a real answer the fake lacks, a difference. */
export const DEPLOYER_KEYS: readonly string[] = ['refused', 'reason'];

export function answerReady(res: ServerResponse): void {
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(READY_BODY);
}

/**
 * Access refusing a request it holds no valid service token for: 403 by default, as a real door answers one
 * with no token; 401 for the unit tests' other Access status. Access answers JSON to a request accepting it
 * (the door client's `GET /ready` does), and its HTML page otherwise. The `cf-access-*` headers are what tell
 * Access's refusal from another layer's 403. Every value here is a placeholder; a real refusal also carries
 * keys about its caller (its address, a WARP device), which the fake leaves out and the contract ignores.
 */
export function answerAccessRefusal(
  res: ServerResponse,
  status: 401 | 403 = 403,
  accept = 'application/json',
  host = 'fake-door',
): void {
  const headers = { 'cf-access-aud': 'fake-aud', 'cf-access-domain': host };
  if (accept.includes('application/json')) {
    res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
    res.end(
      JSON.stringify({
        message: "Forbidden. You don't have permission to view this. Please contact your system administrator.",
        status_code: status,
        aud: 'fake-aud',
        ray_id: 'fake-ray',
      }),
    );
    return;
  }
  res.writeHead(status, { 'Content-Type': 'text/html', ...headers });
  res.end(`<!doctype html><html><head><title>${ACCESS_REFUSAL_TITLE}</title></head><body>Forbidden</body></html>`);
}

/** The fake door's answer to `GET /ready`: Access's refusal without a token, the deployer's ready with one. */
export function answerFakeDoor(req: IncomingMessage, res: ServerResponse): void {
  const id = req.headers['cf-access-client-id'];
  const secret = req.headers['cf-access-client-secret'];
  if (typeof id !== 'string' || id === '' || typeof secret !== 'string' || secret === '') {
    answerAccessRefusal(res, 403, req.headers.accept ?? '', req.headers.host);
    return;
  }
  if (req.method === 'GET' && req.url === '/ready') {
    answerReady(res);
    return;
  }
  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('404 page not found\n');
}

/** Any run of 32 or more hex characters (a client ID, an AUD, an account ID), a UUID, an IPv4 or IPv6 address. */
const IDENTIFYING = [
  /(?<![0-9A-Za-z])[0-9a-f]{32,}(?![0-9A-Za-z])/gi,
  /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi,
  /\b\d{1,3}(\.\d{1,3}){3}\b/g,
  /(?<![0-9A-Za-z:])[0-9a-f]{1,4}(:[0-9a-f]{0,4}){2,7}(?![0-9A-Za-z:])/gi,
];

/** `text` with every identifying run (`IDENTIFYING`) replaced by `<masked>`. */
export function masked(text: string): string {
  return IDENTIFYING.reduce((out, pattern) => out.replace(pattern, '<masked>'), text);
}

/** One answer as received: status, headers by lower-case name, and the body's first characters. */
export interface Answer {
  readonly status: number;
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
  readonly body: string;
}

export type Body =
  | { readonly kind: 'empty' }
  | { readonly kind: 'json'; readonly fields: Readonly<Record<string, string>> }
  | { readonly kind: 'html'; readonly title: string }
  | { readonly kind: 'text'; readonly line: string };

export interface Shape {
  readonly status: number;
  readonly mediaType: string;
  readonly accessHeaders: readonly string[];
  readonly redirectHost: string;
  readonly body: Body;
}

function header(answer: Answer, name: string): string {
  const value = answer.headers[name];
  return Array.isArray(value) ? value.join(', ') : (value ?? '');
}

/** A JSON field's shape: its value for `VALUE_KEYS`, its type otherwise. */
function fieldShape(key: string, value: unknown): string {
  const type = value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;
  if (VALUE_KEYS.has(key) && (type === 'string' || type === 'number')) return masked(JSON.stringify(value));
  return type;
}

function bodyOf(body: string): Body {
  const trimmed = body.trim();
  if (trimmed === '') return { kind: 'empty' };
  try {
    const value: unknown = JSON.parse(trimmed);
    if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
      const fields = Object.fromEntries(
        Object.entries(value as Record<string, unknown>).map(([key, v]) => [key, fieldShape(key, v)]),
      );
      return { kind: 'json', fields };
    }
  } catch {
    // Not JSON: a page or text.
  }
  const title = /<title>([\s\S]*?)<\/title>/i.exec(trimmed);
  if (title !== null) return { kind: 'html', title: masked(title[1]!.replace(/\s+/g, ' ').trim()).slice(0, 80) };
  return { kind: 'text', line: masked(trimmed.split('\n')[0]!.trim()).slice(0, 80) };
}

export function describeBody(body: Body): string {
  switch (body.kind) {
    case 'empty':
      return 'no body';
    case 'json':
      return `JSON {${Object.keys(body.fields)
        .sort()
        .map((key) => `${key}: ${body.fields[key]!}`)
        .join(', ')}}`;
    case 'html':
      return `an HTML page titled ${JSON.stringify(body.title)}`;
    case 'text':
      return `text ${JSON.stringify(body.line)}`;
  }
}

export function shapeOf(answer: Answer): Shape {
  let redirectHost = '';
  const location = header(answer, 'location');
  if (location !== '') {
    try {
      redirectHost = new URL(location).hostname;
    } catch {
      redirectHost = '(unparsable)';
    }
  }
  return {
    status: answer.status,
    mediaType: header(answer, 'content-type').split(';')[0]!.trim().toLowerCase(),
    accessHeaders: Object.keys(answer.headers)
      .map((name) => name.toLowerCase())
      .filter((name) => name.startsWith(ACCESS_HEADER_PREFIX))
      .sort(),
    redirectHost,
    body: bodyOf(answer.body),
  };
}

export function describeShape(shape: Shape): string {
  const access =
    shape.accessHeaders.length > 0 ? `Access headers ${shape.accessHeaders.join(' ')}` : 'no Access header';
  const redirect = shape.redirectHost === '' ? '' : `, a redirect to ${shape.redirectHost}`;
  return `${String(shape.status)} ${shape.mediaType || '(no media type)'}, ${access}${redirect}, ${describeBody(shape.body)}`;
}

/** Access's own refusal: a 401 or 403 carrying `cf-access-*` headers, or a redirect to its team login. */
export function isAccessRefusal(shape: Shape): boolean {
  if ((shape.status === 401 || shape.status === 403) && shape.accessHeaders.length > 0) return true;
  return shape.status >= 300 && shape.status < 400 && shape.redirectHost.endsWith(ACCESS_LOGIN_SUFFIX);
}

function bodyDifferences(fake: Body, real: Body): string[] {
  if (fake.kind === 'json' && real.kind === 'json') {
    // Every key the fake answers, the real door answers, alike; keys the real door adds about its caller are not
    // the fake's to copy, except the keys door.ts decides a refusal by.
    const answered = Object.keys(fake.fields)
      .sort()
      .flatMap((key) => {
        const want = fake.fields[key]!;
        const got = real.fields[key];
        if (got === undefined) return [`body: the fake answers \`${key}\`, the real door's JSON has none`];
        return got === want ? [] : [`body \`${key}\`: the fake answers ${want}, the real door ${got}`];
      });
    const decisive = DEPLOYER_KEYS.filter((key) => key in real.fields && !(key in fake.fields)).map(
      (key) => `body: the real door answers \`${key}\`, which door.ts reads a deployer refusal by, the fake none`,
    );
    return [...answered, ...decisive];
  }
  const f = describeBody(fake);
  const r = describeBody(real);
  return f === r ? [] : [`body: the fake answers ${f}, the real door ${r}`];
}

/**
 * Each way the fake's shape differs from the real one, one line apiece; empty when they agree. A redirect's
 * host is compared by its Access suffix alone, since the team's name is the real door's, not the fake's.
 */
export function shapeDifferences(fake: Shape, real: Shape): string[] {
  const differences: string[] = [];
  const say = (what: string, f: string, r: string): void => {
    if (f !== r) differences.push(`${what}: the fake answers ${f}, the real door ${r}`);
  };
  say('status', String(fake.status), String(real.status));
  say('media type', fake.mediaType || '(none)', real.mediaType || '(none)');
  say('Access headers', fake.accessHeaders.join(' ') || '(none)', real.accessHeaders.join(' ') || '(none)');
  const login = (host: string): string =>
    host === ''
      ? '(no redirect)'
      : host.endsWith(ACCESS_LOGIN_SUFFIX)
        ? "a redirect to Access's login"
        : `a redirect to ${host}`;
  say('redirect', login(fake.redirectHost), login(real.redirectHost));
  differences.push(...bodyDifferences(fake.body, real.body));
  return differences;
}

/**
 * Where `door.ts`'s reading of the fake differs from its reading of the real door: the outcome, the status, and
 * who it read the refusal as (`refusedBy`: the deployer's, by a `refused` or `reason` key, or not). No `detail`
 * is named: the real one is the door's text.
 */
export function clientDifferences(fake: Classified, real: Classified): string[] {
  const read = (c: Classified): string =>
    `${c.outcome} (${String(c.status)}${c.refusedBy === undefined ? '' : `, refused by ${c.refusedBy}`})`;
  return read(fake) === read(real) ? [] : [`door.ts reads the fake as ${read(fake)}, the real door as ${read(real)}`];
}
