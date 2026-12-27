// @vitest-environment node
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { withNotFoundStatus } from './not-found-screen.ts';

const shipped = readFileSync(new URL('../visual/screens.yaml', import.meta.url), 'utf8');

describe('withNotFoundStatus', () => {
  it('expects 404 of a server and 200 of a static site', () => {
    const ssr = withNotFoundStatus(shipped, 'ssr');
    expect(ssr).toMatch(/^not-found: \{ path: \/404\/, status: 404 \}/m);
    expect(withNotFoundStatus(ssr, 'ssr')).toBe(ssr);
    expect(withNotFoundStatus(ssr, 'static')).toMatch(/^not-found: \{ path: \/404\/ \}/m);
  });

  it('leaves an entry the project wrote itself', () => {
    const own = 'not-found: { path: /nowhere, status: 404 }\n';
    expect(withNotFoundStatus(own, 'static')).toBe(own);
  });
});
