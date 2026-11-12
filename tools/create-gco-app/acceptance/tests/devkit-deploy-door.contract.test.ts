/**
 * CONTRACT — the local fake deploy door against a real one (hub host plan Phase 41, 41.2, QA "Contract").
 *
 * `devkit-deploy-door.unit.test.ts` trusts a fake door's answers; this checks the two a real door can be asked
 * for without deploying anything, on each environment's door, `https://svc-deploy-<env>.galanov.co`:
 *
 * 1. `GET /ready` with the environment's door token: the deployer's 200 `{"status":"ready"}`, as the fake
 *    answers it (`harness/deploy-door-fake.ts`). `POST /deploy` is never sent.
 * 2. `GET /ready` with no Access token: Access's own refusal (a 401 or 403 carrying `cf-access-*` headers, or a
 *    redirect to the team login), as the fake answers it.
 *
 * Each request goes twice to each door: raw, for the answer's shape (status, media type, Access header names,
 * redirect host, body), and through `door.ts`'s `ready`, the deploy action's own client, for its
 * classification. Any difference between the real door and the fake fails the case and is named.
 *
 * NOT IN CI. Run from a maintainer's machine, in each pull request that touches the fake or its callers, with the
 * door tokens from 1Password in the environment (`devkit-deploy-door.contract.refs`):
 *
 *   op run --env-file=acceptance/tests/devkit-deploy-door.contract.refs -- pnpm test:contract
 *
 * A missing token variable fails its case by name. No token or header value is printed, and no value a real
 * answer carries about its caller: a body is named by its keys (`harness/deploy-door-fake.ts`'s shape), and every
 * line leaves through `masked` (32+ hex runs, UUIDs, addresses).
 */

import { createServer, request as httpRequest, type Server } from 'node:http';
import { request as httpsRequest } from 'node:https';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ready, type Classified } from '../../../../.github/actions/deploy/src/door.ts';
import { USER_AGENT } from '../../../../.github/actions/deploy/src/deploy.ts';
import {
  answerFakeDoor,
  describeShape,
  isAccessRefusal,
  masked,
  shapeDifferences,
  shapeOf,
  type Answer,
  type Shape,
} from '../harness/deploy-door-fake.js';

const ENVS = ['stg', 'prod'] as const;
type Env = (typeof ENVS)[number];

const TIMEOUT_MS = 20_000;
const BODY_LIMIT = 4096;

interface Token {
  readonly id: string;
  readonly secret: string;
}

function tokenOf(env: Env): Token {
  const prefix = `DEPLOY_DOOR_${env.toUpperCase()}_`;
  const id = process.env[`${prefix}CLIENT_ID`] ?? '';
  const secret = process.env[`${prefix}CLIENT_SECRET`] ?? '';
  const missing = [id === '' ? `${prefix}CLIENT_ID` : '', secret === '' ? `${prefix}CLIENT_SECRET` : ''].filter(Boolean);
  if (missing.length > 0) {
    throw new Error(
      `${missing.join(' and ')} unset: run under op run --env-file=acceptance/tests/devkit-deploy-door.contract.refs`,
    );
  }
  return { id, secret };
}

function accessHeaders(token: Token | undefined): Record<string, string> {
  return token === undefined ? {} : { 'CF-Access-Client-Id': token.id, 'CF-Access-Client-Secret': token.secret };
}

/** One raw `GET /ready`, no redirect followed, with the deploy action's own User-Agent. */
function probe(origin: URL, token: Token | undefined): Promise<Answer> {
  const url = new URL('/ready', origin);
  const send = url.protocol === 'https:' ? httpsRequest : httpRequest;
  return new Promise<Answer>((resolve, reject) => {
    const req = send(url, {
      method: 'GET',
      agent: false,
      timeout: TIMEOUT_MS,
      headers: { 'User-Agent': USER_AGENT, Accept: 'application/json', ...accessHeaders(token) },
    });
    req.on('timeout', () => req.destroy(new Error(`no answer within ${String(TIMEOUT_MS / 1000)} s`)));
    req.on('error', reject);
    req.on('response', (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => {
        if (body.length < BODY_LIMIT) body += chunk.slice(0, BODY_LIMIT - body.length);
      });
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
      res.on('error', reject);
    });
    req.end();
  });
}

/** `door.ts`'s `ready`, once (no retry), with the token or with empty Access headers. */
function classify(origin: URL, token: Token | undefined): Promise<Classified> {
  return ready({
    origin,
    accessClientId: token?.id ?? '',
    accessClientSecret: token?.secret ?? '',
    userAgent: USER_AGENT,
    print: () => undefined,
    headerTimeoutMs: TIMEOUT_MS,
    retryDelaysMs: [],
  });
}

/** Where the client's reading of the fake differs from its reading of the real door. */
function clientDifferences(fake: Classified, real: Classified): string[] {
  if (fake.outcome === real.outcome && fake.status === real.status) return [];
  return [
    `door.ts reads the fake as ${fake.outcome} (${String(fake.status)}), the real door as ${real.outcome} ` +
      `(${String(real.status)})`,
  ];
}

function failWith(env: Env, what: string, problems: readonly string[], real: Shape): void {
  if (problems.length === 0) return;
  throw new Error(
    masked(
      [
        `svc-deploy-${env}.galanov.co, ${what}: the real door differs from the fake`,
        ...problems.map((line) => `  - ${line}`),
        `  real answer: ${describeShape(real)}`,
      ].join('\n'),
    ),
  );
}

let fake: Server | undefined;
let fakeOrigin: URL;

beforeAll(async () => {
  fake = createServer(answerFakeDoor);
  await new Promise<void>((resolve) => fake!.listen(0, '127.0.0.1', resolve));
  fakeOrigin = new URL(`http://127.0.0.1:${String((fake.address() as AddressInfo).port)}`);
});

afterAll(async () => {
  if (fake === undefined) return;
  fake.closeAllConnections();
  await new Promise<void>((resolve) => fake!.close(() => resolve()));
});

describe.each(ENVS)('deploy door %s against the fake', (env) => {
  const realOrigin = new URL(`https://svc-deploy-${env}.galanov.co`);

  it('GET /ready with the door token: the deployer answers ready, as the fake does', async () => {
    const token = tokenOf(env);
    const [real, fakeAnswer, realRead, fakeRead] = await Promise.all([
      probe(realOrigin, token).then(shapeOf),
      probe(fakeOrigin, token).then(shapeOf),
      classify(realOrigin, token),
      classify(fakeOrigin, token),
    ]);
    const problems: string[] = [];
    if (real.status === 404) {
      problems.push('the door answered 404 for /ready: the deployer predates GET /ready (0.2.0)');
    } else if (isAccessRefusal(real)) {
      problems.push(`Access refused the ${env} door token (${String(real.status)}): the token is not the door's caller`);
    } else if (real.status === 503 && real.body.kind === 'json' && real.body.fields['refused'] === '"deployer.unavailable"') {
      problems.push("the deployer answered 503 deployer.unavailable: its database did not answer within 3 s");
    }
    problems.push(...shapeDifferences(fakeAnswer, real), ...clientDifferences(fakeRead, realRead));
    failWith(env, 'GET /ready with the door token', problems, real);
    expect(real.status).toBe(200);
  });

  it("GET /ready with no Access token: Access refuses it, as the fake does", async () => {
    const [real, fakeAnswer, realRead, fakeRead] = await Promise.all([
      probe(realOrigin, undefined).then(shapeOf),
      probe(fakeOrigin, undefined).then(shapeOf),
      classify(realOrigin, undefined),
      classify(fakeOrigin, undefined),
    ]);
    const problems: string[] = [];
    if (!isAccessRefusal(real)) {
      problems.push("the real door's answer is not Access's refusal (a 401 or 403 with cf-access-* headers, or a redirect to its login)");
    }
    problems.push(...shapeDifferences(fakeAnswer, real), ...clientDifferences(fakeRead, realRead));
    failWith(env, 'GET /ready with no Access token', problems, real);
    expect(isAccessRefusal(real)).toBe(true);
  });
});
