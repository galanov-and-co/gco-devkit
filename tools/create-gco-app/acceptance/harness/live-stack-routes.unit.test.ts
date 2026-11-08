import { describe, expect, it } from 'vitest';
import { routedHealthPaths, waitForRoutedHealth } from './live-stack-routes.js';

// The service shapes `src/scaffold/project-files/compose.ts` emits for the
// `full-multi-stack` scenario: a go service probed with its `healthcheck`
// command (the path comes from its router rule), a worker
// probed with node `fetch`, a frontend with no healthcheck, a database with
// a healthcheck but no router, and a one-shot migration.
const COMPOSE = `
services:
  traefik:
    image: traefik:v3
  frontend-main:
    labels:
      - "traefik.enable=true"
      - "traefik.http.routers.frontend-main.rule=Host(\`localhost\`) && PathPrefix(\`/main\`)"
  go-api:
    labels:
      - traefik.enable=true
      - traefik.http.routers.go-api.rule=PathPrefix(\`/api/api\`)
    healthcheck:
      test: ['CMD', 'healthcheck']
  worker-api:
    labels:
      - traefik.enable=true
      - traefik.http.routers.worker-api.rule=PathRegexp(\`^/edge/api(/|$)\`)
    healthcheck:
      test:
        - CMD
        - node
        - -e
        - "fetch('http://127.0.0.1:8787/edge/api/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"
  postgres-main:
    image: postgres:17-alpine
    healthcheck:
      test: ['CMD-SHELL', 'pg_isready -U postgres']
  postgres-migrate-main:
    image: migrate
`;

/** A clock that only moves when the poll sleeps, so no test waits for real. */
function fakeClock(): { now: () => number; sleep: (ms: number) => Promise<void> } {
  let t = 0;
  return {
    now: () => t,
    sleep: (ms) => {
      t += ms;
      return Promise.resolve();
    },
  };
}

/** A fetch that answers each path from its own script, then repeats the last answer. */
function scriptedFetch(script: Record<string, (number | Error)[]>) {
  const calls: string[] = [];
  const fetchImpl = (url: string) => {
    calls.push(url);
    const routePath = new URL(url).pathname;
    const answers = script[routePath] ?? [];
    const answer = answers.length > 1 ? answers.shift() : answers[0];
    if (answer === undefined) return Promise.reject(new Error(`unscripted ${routePath}`));
    if (answer instanceof Error) return Promise.reject(answer);
    return Promise.resolve({ status: answer, ok: answer >= 200 && answer < 300 });
  };
  return { fetchImpl, calls };
}

describe('routedHealthPaths', () => {
  it('names the health path of every routed service with an HTTP healthcheck, and only those', () => {
    expect(routedHealthPaths(COMPOSE)).toEqual(['/api/api/health', '/edge/api/health']);
  });

  it('reads map-form labels, and ignores a service whose router is disabled', () => {
    const compose = `
services:
  go-api:
    labels:
      traefik.enable: "true"
    healthcheck:
      test: wget -qO- http://localhost:8080/api/api/health
  go-hidden:
    labels:
      traefik.enable: "false"
    healthcheck:
      test: wget -qO- http://localhost:8080/api/hidden/health
`;
    expect(routedHealthPaths(compose)).toEqual(['/api/api/health']);
  });

  it("takes a healthcheck-command service's path from its router PathPrefix, and skips one it cannot route", () => {
    const compose = `
services:
  go-billing:
    labels:
      traefik.enable: "true"
      traefik.http.routers.go-billing.rule: PathPrefix(\`/api/billing\`)
    healthcheck:
      test: [CMD, healthcheck]
  go-norule:
    labels:
      - traefik.enable=true
    healthcheck:
      test: [CMD, healthcheck]
  go-shell:
    labels:
      - traefik.enable=true
      - traefik.http.routers.go-shell.rule=PathPrefix(\`/api/shell\`)
    healthcheck:
      test: [CMD-SHELL, healthcheck || exit 1]
`;
    expect(routedHealthPaths(compose)).toEqual(['/api/billing/health']);
  });

  it("takes each Go service's path, the first included, from its segment-bounded PathRegexp rule", () => {
    const compose = `
services:
  go-web:
    labels:
      - traefik.enable=true
      - traefik.http.routers.go-web.rule=PathRegexp(\`^/server(/|$)\`)
    healthcheck:
      test: [CMD, healthcheck]
  go-billing:
    labels:
      - traefik.enable=true
      - traefik.http.routers.go-billing.rule=PathRegexp(\`^/server/billing(/|$)\`)
    healthcheck:
      test: [CMD, healthcheck]
`;
    expect(routedHealthPaths(compose)).toEqual(['/server/billing/health', '/server/health']);
  });

  it('is empty for a compose file with no services', () => {
    expect(routedHealthPaths('name: x\n')).toEqual([]);
  });
});

describe('waitForRoutedHealth', () => {
  it("waits out Traefik's 404 until the route answers 2xx", async () => {
    const clock = fakeClock();
    const { fetchImpl, calls } = scriptedFetch({
      '/api/api/health': [404, 404, 200],
      '/edge/api/health': [200],
    });
    const routes = await waitForRoutedHealth('http://localhost:3000', ['/api/api/health', '/edge/api/health'], {
      fetchImpl,
      ...clock,
      intervalMs: 250,
    });
    // Both polls share the fake clock, so the edge poll's timestamp depends on
    // microtask order; its attempt count and answers are the claim.
    expect(routes).toEqual([
      { path: '/api/api/health', attempts: 3, readyAfterMs: 500, notReady: ['404', '404'] },
      { path: '/edge/api/health', attempts: 1, readyAfterMs: expect.any(Number) as number, notReady: [] },
    ]);
    expect(calls.filter((url) => url === 'http://localhost:3000/api/api/health')).toHaveLength(3);
  });

  it('treats a request error as not ready and keeps polling', async () => {
    const clock = fakeClock();
    const { fetchImpl } = scriptedFetch({ '/api/api/health': [new Error('socket hang up'), 200] });
    const [route] = await waitForRoutedHealth('http://localhost:3000', ['/api/api/health'], {
      fetchImpl,
      ...clock,
    });
    expect(route?.notReady).toEqual(['error: socket hang up']);
    expect(route?.attempts).toBe(2);
  });

  it('rejects after the timeout, naming each path that never answered and its last answer', async () => {
    const clock = fakeClock();
    const { fetchImpl } = scriptedFetch({ '/api/api/health': [404], '/edge/api/health': [200] });
    await expect(
      waitForRoutedHealth('http://localhost:3000', ['/api/api/health', '/edge/api/health'], {
        fetchImpl,
        ...clock,
        timeoutMs: 1_000,
        intervalMs: 250,
      }),
    ).rejects.toThrow(/within 6000 ms \(a 1000 ms deadline, checked after each request of up to 5000 ms\)[\s\S]*\/api\/api\/health: 5 attempt\(s\), last answer 404$/);
  });

  it('does not name a path that did answer in the timeout message', async () => {
    const clock = fakeClock();
    const { fetchImpl } = scriptedFetch({ '/api/api/health': [503], '/edge/api/health': [200] });
    const failure = await waitForRoutedHealth('http://localhost:3000', ['/api/api/health', '/edge/api/health'], {
      fetchImpl,
      ...clock,
      timeoutMs: 500,
    }).catch((error: unknown) => (error instanceof Error ? error.message : String(error)));
    expect(failure).toContain('/api/api/health');
    expect(failure).not.toContain('/edge/api/health');
  });
});
