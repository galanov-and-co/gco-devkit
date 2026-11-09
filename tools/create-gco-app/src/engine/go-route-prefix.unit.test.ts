import { describe, expect, it } from 'vitest';
import {
  assertGoRouteNames,
  assertNotReservedRouteName,
  firstPathSegments,
  goRoutePrefix,
  goRouterRule,
  pathSegmentRule,
} from './go-route-prefix.js';

const go = (name: string) => ({ type: 'go', name });

describe('goRoutePrefix', () => {
  it('serves the first Go component at /server, whatever its name', () => {
    expect(goRoutePrefix('web', [go('web')])).toBe('/server');
    expect(goRoutePrefix('api', [{ type: 'worker', name: 'edge' }, go('api')])).toBe('/server');
  });

  it('serves every later Go component under /server/<name>', () => {
    const components = [go('server'), { type: 'frontend', name: 'main' }, go('worker'), go('billing')];
    expect(goRoutePrefix('server', components)).toBe('/server');
    expect(goRoutePrefix('worker', components)).toBe('/server/worker');
    expect(goRoutePrefix('billing', components)).toBe('/server/billing');
  });

  it('never answers /api', () => {
    expect(goRoutePrefix('api', [go('api')])).not.toMatch(/^\/api/);
  });
});

describe('goRouterRule', () => {
  const components = [go('web'), go('bill')];

  /** The regular expression of a `PathRegexp` rule; Traefik v3 matches it with Go's regexp, and JS agrees here. */
  const pattern = (rule: string) => new RegExp(/`(.+)`/.exec(rule)?.[1] ?? '');

  it('routes the first Go component only within the /server path segment', () => {
    const rule = goRouterRule('web', components);
    expect(rule).toBe('PathRegexp(`^/server(/|$)`)');
    expect(['/server', '/server/', '/server/health'].every((p) => pattern(rule).test(p))).toBe(true);
    expect(['/servers', '/serverless/x', '/server-status'].some((p) => pattern(rule).test(p))).toBe(false);
  });

  it('routes a later Go component only within its own path segment', () => {
    const rule = goRouterRule('bill', components);
    expect(rule).toBe('PathRegexp(`^/server/bill(/|$)`)');
    expect(['/server/bill', '/server/bill/', '/server/bill/health'].every((p) => pattern(rule).test(p))).toBe(true);
    expect(['/server/billing', '/server/billing/x', '/server/health'].some((p) => pattern(rule).test(p))).toBe(false);
  });

  it("escapes a name's regexp metacharacters", () => {
    expect(goRouterRule('a.b', [go('web'), go('a.b')])).toBe('PathRegexp(`^/server/a\\.b(/|$)`)');
  });
});

describe('pathSegmentRule', () => {
  const pattern = (rule: string) => new RegExp(/`(.+)`/.exec(rule)?.[1] ?? '');

  it("routes a Worker only within its own /edge/<name> segment, never a longer name's", () => {
    const rule = pathSegmentRule('/edge/api');
    expect(rule).toBe('PathRegexp(`^/edge/api(/|$)`)');
    expect(['/edge/api', '/edge/api/', '/edge/api/health'].every((p) => pattern(rule).test(p))).toBe(true);
    expect(['/edge/apix', '/edge/apix/health', '/edge/ap', '/edge'].some((p) => pattern(rule).test(p))).toBe(false);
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

describe('assertGoRouteNames', () => {
  const served = ['health', 'payments'];

  it('refuses a later Go component named after a first path segment the first serves under /server', () => {
    expect(() => assertGoRouteNames([go('web'), go('health')], served)).toThrow(
      /Go component "health" would serve at \/server\/health, which the first Go component "web" serves/,
    );
    expect(() => assertGoRouteNames([go('web'), go('payments')], served)).toThrow(
      /Go component "payments" would serve at \/server\/payments/,
    );
  });

  it('accepts a name the first does not serve, that name for the first Go component, and for a non-Go one', () => {
    expect(() => assertGoRouteNames([go('web'), go('billing')], served)).not.toThrow();
    expect(() => assertGoRouteNames([go('health'), go('billing')], served)).not.toThrow();
    expect(() => assertGoRouteNames([go('web'), { type: 'worker', name: 'health' }], served)).not.toThrow();
  });

  it('refuses every later Go component when a first segment is a path parameter, and says why', () => {
    for (const name of ['billing', 'jobs']) {
      expect(() => assertGoRouteNames([go('web'), go(name)], ['health', '{tenant}'])).toThrow(
        new RegExp(`Go component "${name}" would serve at /server/${name}.*\\{tenant\\}.*path parameter`),
      );
    }
  });

  it('checks only the named component when given one, and every later one otherwise', () => {
    const components = [go('web'), go('health'), go('jobs')];
    expect(() => assertGoRouteNames(components, served, 'jobs')).not.toThrow();
    expect(() => assertGoRouteNames(components, served, 'health')).toThrow(/Go component "health"/);
    expect(() => assertGoRouteNames(components, served)).toThrow(/Go component "health"/);
  });
});

describe('assertNotReservedRouteName', () => {
  it('refuses a frontend named server or edge, naming the prefix it would take', () => {
    expect(() => assertNotReservedRouteName('frontend', 'server')).toThrow(/"server" is reserved.*\/server/);
    expect(() => assertNotReservedRouteName('frontend', 'edge')).toThrow(/"edge" is reserved.*\/edge/);
  });

  it('accepts another frontend name, and those names for a component under a prefix of its own', () => {
    expect(() => assertNotReservedRouteName('frontend', 'web')).not.toThrow();
    expect(() => assertNotReservedRouteName('go', 'server')).not.toThrow();
    expect(() => assertNotReservedRouteName('worker', 'edge')).not.toThrow();
  });
});
