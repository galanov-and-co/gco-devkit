import { describe, expect, it } from 'vitest';
import { goRoutePrefix } from './go-route-prefix.js';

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
