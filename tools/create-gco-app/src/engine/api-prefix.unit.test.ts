import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  apiPrefix,
  areaProblem,
  areaSpecName,
  assertNotReservedRouteName,
  backendSpec,
  firstPathSegments,
  pathSegmentRule,
  publicBackends,
} from './api-prefix.js';
import type { Component } from './template.js';

const component = (type: Component['type'], name: string, rest: Partial<Component> = {}): Component => ({
  type,
  name,
  path: type === 'worker' ? `edge/workers/${name}` : `${type}/${name}`,
  ...rest,
});
const go = (name: string, rest: Partial<Component> = {}): Component => component('go', name, rest);
const worker = (name: string, rest: Partial<Component> = {}): Component => component('worker', name, rest);

describe('apiPrefix', () => {
  it('serves a component at /api/<area>, whatever its name and type', () => {
    const components = [worker('user-api', { area: 'user' }), go('bill', { area: 'billing' }), go('s', { area: 'user/session' })];
    expect(components.map((c) => apiPrefix(c, components))).toEqual(['/api/user', '/api/billing', '/api/user/session']);
  });

  it('gives an internal component, a host and a website none', () => {
    const components = [
      worker('owner-api', { internal: true }),
      worker('tenant', { role: 'durable-object', classes: ['Tenant'] }),
      component('website', 'main'),
    ];
    expect(components.map((c) => apiPrefix(c, components))).toEqual([undefined, undefined, undefined]);
  });

  it('keeps the address of a component from before areas, whatever was added since', () => {
    const before = [go('server'), worker('api'), go('jobs')];
    const after = [go('bill', { area: 'billing' }), ...before, worker('user-api', { area: 'user' }), go('ops', { internal: true })];
    for (const components of [before, after]) {
      expect(before.map((c) => apiPrefix(c, components))).toEqual(['/server', '/edge/api', '/server/jobs']);
    }
  });
});

describe('publicBackends', () => {
  it('lists each public backend, a nested area before its parent', () => {
    const components = [
      worker('user-api', { area: 'user' }),
      worker('owner-api', { internal: true }),
      component('website', 'main'),
      go('s', { area: 'user/session' }),
    ];
    expect(publicBackends(components).map((b) => [b.component.name, b.prefix])).toEqual([
      ['s', '/api/user/session'],
      ['user-api', '/api/user'],
    ]);
  });
});

describe('backendSpec', () => {
  it("names an area's own spec, and an internal component's own file", () => {
    expect(backendSpec(worker('w', { area: 'user/session' }), [])).toEqual({
      source: 'packages/openapi/user.session.yaml',
      input: '../../../packages/openapi/dist/user.session.yaml',
      api: 'user.session.yaml',
    });
    expect(backendSpec(go('ops', { internal: true }), [])).toEqual({ source: 'go/ops/openapi.yaml', input: 'openapi.yaml' });
  });

  it('leaves the shared spec with the first component of its type without an area', () => {
    const components = [worker('user-api', { area: 'user' }), worker('api'), worker('jobs'), go('server')];
    expect(components.map((c) => backendSpec(c, components).api)).toEqual(['user.yaml', 'edge.yaml', undefined, 'server.yaml']);
    expect(backendSpec(components[2]!, components).input).toBe('../../../packages/openapi/dist/edge.yaml');
  });

  it('never gives two areas one spec', () => {
    expect(areaSpecName('user-session')).not.toBe(areaSpecName('user/session'));
  });
});

describe('pathSegmentRule', () => {
  /** The regular expression of a `PathRegexp` rule; Traefik v3 matches it with Go's regexp, and JS agrees here. */
  const pattern = (rule: string) => new RegExp(/`(.+)`/.exec(rule)?.[1] ?? '');

  it('matches a prefix only as whole path segments', () => {
    const rule = pathSegmentRule('/api/user');
    expect(rule).toBe('PathRegexp(`^/api/user(/|$)`)');
    expect(['/api/user', '/api/user/', '/api/user/health'].every((p) => pattern(rule).test(p))).toBe(true);
    expect(['/api/userx', '/api/users/health', '/api', '/x/api/user/health'].some((p) => pattern(rule).test(p))).toBe(false);
  });

  it("escapes a name's regexp metacharacters", () => {
    expect(pathSegmentRule('/edge/a.b')).toBe('PathRegexp(`^/edge/a\\.b(/|$)`)');
  });
});

describe('firstPathSegments', () => {
  it("lists each path's first segment once, in spec order", () => {
    const spec = ['paths:', '  /health:', '    get: {}', '  /payments/{id}:', '    get: {}', '  /payments:', '    post: {}'];
    expect(firstPathSegments(spec.join('\n'))).toEqual(['health', 'payments']);
  });

  it('gives nothing for a spec without paths', () => {
    expect(firstPathSegments('openapi: 3.0.4\n')).toEqual([]);
    expect(firstPathSegments('')).toEqual([]);
  });
});

interface AreaCase {
  name: string;
  components: Component[];
  specs?: Record<string, string[]>;
  refused: string[];
  message: string;
}

/** The table gco-doctor's `api-areas` rule is tested on too, so what `add` refuses and what it finds agree. */
const AREA_CASES = JSON.parse(
  readFileSync(path.resolve(import.meta.dirname, '../../../gco-doctor/tests/api-areas.cases.json'), 'utf-8'),
) as AreaCase[];

describe('areaProblem', () => {
  it.each(AREA_CASES)('$name', ({ components, specs = {}, refused, message }) => {
    const segments = (c: Pick<Component, 'area'>): string[] =>
      firstPathSegments(`paths:\n${(specs[areaSpecName(c.area!)] ?? []).map((p) => `  ${JSON.stringify(p)}: {}`).join('\n')}`);
    const problems = components.flatMap((c) => {
      const problem = areaProblem(c, components, segments);
      return problem === undefined ? [] : [{ name: c.name, problem }];
    });
    expect(problems.map((p) => p.name)).toEqual(refused);
    for (const { problem } of problems) expect(problem).toContain(message);
  });
});

describe('assertNotReservedRouteName', () => {
  it.each(['api', 'edge', 'server'])('refuses a website named %s, naming the prefix it would take', (name) => {
    expect(() => assertNotReservedRouteName('website', name)).toThrow(new RegExp(`"${name}" is reserved.*/${name},`));
  });

  it('accepts another website name, and those names for a component under a prefix of its own', () => {
    expect(() => assertNotReservedRouteName('website', 'web')).not.toThrow();
    expect(() => assertNotReservedRouteName('worker', 'api')).not.toThrow();
  });
});
