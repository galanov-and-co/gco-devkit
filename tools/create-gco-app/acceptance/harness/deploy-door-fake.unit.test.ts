/**
 * UNIT — the fake deploy door's shape comparison (`deploy-door-fake.ts`), which `devkit-deploy-door.contract.test.ts`
 * runs against a real door from a maintainer's machine and never in CI. These cases keep the comparison honest in
 * CI: an equal answer names no difference, and each way a real answer can differ is named. The "real" answers here
 * are synthetic, shaped as the doors answered on 2026-11-12, with placeholder values.
 */

import type { ServerResponse } from 'node:http';
import { describe, expect, it } from 'vitest';

import {
  answerAccessRefusal,
  clientDifferences,
  answerReady,
  isAccessRefusal,
  masked,
  shapeDifferences,
  shapeOf,
  type Answer,
} from './deploy-door-fake.js';

/** What a fake answer writes, captured without a socket. */
function captured(write: (res: ServerResponse) => void): Answer {
  let status = 0;
  let headers: Record<string, string> = {};
  let body = '';
  const res = {
    writeHead(code: number, h: Record<string, string>) {
      status = code;
      headers = Object.fromEntries(Object.entries(h).map(([k, v]) => [k.toLowerCase(), v]));
      return res;
    },
    end(chunk?: string) {
      body = chunk ?? '';
      return res;
    },
  } as unknown as ServerResponse;
  write(res);
  return { status, headers, body };
}

const ACCESS_HEADERS = { 'cf-access-aud': 'x'.repeat(8), 'cf-access-domain': 'door.example' };

/** Access's JSON refusal, as a real door gives it to a WARP caller: the fake's keys and caller keys besides. */
const REAL_REFUSAL: Answer = {
  status: 403,
  headers: { 'content-type': 'application/json', ...ACCESS_HEADERS },
  body: JSON.stringify({
    message: 'Forbidden.',
    status_code: 403,
    aud: 'a'.repeat(64),
    ray_id: 'r',
    ip_address: '192.0.2.1',
    device_id: '00000000-0000-0000-0000-000000000000',
    is_warp: true,
  }),
};

describe('deploy-door-fake — the shape comparison', () => {
  it("the fake's ready answer names no difference from a deployer's ready", () => {
    const real: Answer = { status: 200, headers: { 'content-type': 'application/json' }, body: '{"status":"ready"}\n' };
    expect(shapeDifferences(shapeOf(captured(answerReady)), shapeOf(real))).toEqual([]);
  });

  it("names a deployer predating GET /ready (0.1.1's 404) by status, media type and body", () => {
    const real: Answer = { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' }, body: '404 page not found\n' };
    expect(shapeDifferences(shapeOf(captured(answerReady)), shapeOf(real))).toEqual([
      'status: the fake answers 200, the real door 404',
      'media type: the fake answers application/json, the real door text/plain',
      'body: the fake answers JSON {status: "ready"}, the real door text "404 page not found"',
    ]);
  });

  it('names a ready body whose status is not ready', () => {
    const real: Answer = { status: 200, headers: { 'content-type': 'application/json' }, body: '{"status":"starting"}' };
    expect(shapeDifferences(shapeOf(captured(answerReady)), shapeOf(real))).toEqual([
      'body `status`: the fake answers "ready", the real door "starting"',
    ]);
  });

  it("the fake's Access refusal names no difference from a real one carrying caller keys besides", () => {
    const fake = shapeOf(captured((res) => answerAccessRefusal(res)));
    expect(isAccessRefusal(fake)).toBe(true);
    expect(isAccessRefusal(shapeOf(REAL_REFUSAL))).toBe(true);
    expect(shapeDifferences(fake, shapeOf(REAL_REFUSAL))).toEqual([]);
  });

  it('names a fake refusal without Access headers, or answering HTML where the real door answers JSON', () => {
    const html = shapeOf(captured((res) => answerAccessRefusal(res, 403, 'text/html')));
    expect(shapeDifferences(html, shapeOf(REAL_REFUSAL))).toEqual([
      'media type: the fake answers text/html, the real door application/json',
      expect.stringMatching(/^body: the fake answers an HTML page titled .*, the real door JSON \{aud: string, /),
    ]);
    const bare: Answer = { ...captured((res) => answerAccessRefusal(res)), headers: { 'content-type': 'application/json' } };
    expect(shapeDifferences(shapeOf(bare), shapeOf(REAL_REFUSAL))).toEqual([
      'Access headers: the fake answers (none), the real door cf-access-aud cf-access-domain',
    ]);
  });

  it("a redirect to Access's login is a refusal; a 403 with no Access header is another layer's", () => {
    const redirect: Answer = { status: 302, headers: { location: 'https://team.cloudflareaccess.com/cdn-cgi/access/login' }, body: '' };
    expect(isAccessRefusal(shapeOf(redirect))).toBe(true);
    const edge: Answer = { status: 403, headers: { 'content-type': 'text/plain' }, body: 'error code: 1010' };
    expect(isAccessRefusal(shapeOf(edge))).toBe(false);
  });

  it('describes no caller value: hex runs, UUIDs and addresses are masked', () => {
    expect(masked(`${'a'.repeat(32)} 00000000-0000-0000-0000-000000000000 192.0.2.1 2001:db8::1`)).toBe(
      '<masked> <masked> <masked> <masked>',
    );
    expect(JSON.stringify(shapeOf(REAL_REFUSAL))).not.toMatch(/192\.0\.2\.1|0{8}-|a{32}/);
  });

  it("names a `refused` or `reason` key the real refusal carries and the fake does not: door.ts would read it as the deployer's", () => {
    const fake = shapeOf(captured((res) => answerAccessRefusal(res)));
    const withReason: Answer = {
      ...REAL_REFUSAL,
      body: JSON.stringify({ ...(JSON.parse(REAL_REFUSAL.body) as object), reason: 'no token' }),
    };
    expect(shapeDifferences(fake, shapeOf(withReason))).toEqual([
      'body: the real door answers `reason`, which door.ts reads a deployer refusal by, the fake none',
    ]);
  });

  it('names a client reading of the refusal as the deployer\'s where the fake reads as Access\'s', () => {
    const fake = { outcome: 'failed', status: 403, refusedBy: 'access', detail: 'HTTP 403 refused by Access' } as const;
    expect(clientDifferences(fake, { ...fake })).toEqual([]);
    expect(clientDifferences(fake, { ...fake, refusedBy: 'deployer', detail: 'HTTP 403 (no code): no token' })).toEqual([
      'door.ts reads the fake as failed (403, refused by access), the real door as failed (403, refused by deployer)',
    ]);
  });
});
