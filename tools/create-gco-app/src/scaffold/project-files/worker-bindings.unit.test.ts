/**
 * `mergePackageJson`: `add binding` writes a worker's `package.json` entries by key, from the change between the
 * render before the binding (`previous`) and after it (`next`). Every entry the product added or edited stays.
 */
import { describe, expect, it } from 'vitest';

import { mergePackageJson } from './worker-bindings.js';

const json = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

const PREVIOUS = {
  name: 'api',
  scripts: { build: 'tsc', test: 'vitest run' },
  devDependencies: { eslint: 'catalog:', vitest: 'catalog:' },
};
const NEXT = {
  name: 'api',
  scripts: { build: 'tsc', test: 'vitest run' },
  devDependencies: { '@d1/main': 'workspace:*', eslint: 'catalog:', vitest: 'catalog:' },
};

describe('mergePackageJson', () => {
  it('keeps a script the product added', () => {
    const existing = { ...PREVIOUS, scripts: { ...PREVIOUS.scripts, 'seed:local': 'tsx scripts/seed.ts' } };
    const merged = JSON.parse(mergePackageJson(json(existing), json(PREVIOUS), json(NEXT))) as typeof existing;
    expect(merged.scripts).toEqual({ build: 'tsc', test: 'vitest run', 'seed:local': 'tsx scripts/seed.ts' });
    expect(merged.devDependencies).toEqual({ '@d1/main': 'workspace:*', eslint: 'catalog:', vitest: 'catalog:' });
  });

  it('keeps a dependency version the product edited', () => {
    const existing = { ...PREVIOUS, devDependencies: { ...PREVIOUS.devDependencies, vitest: '^4.1.0' } };
    const merged = JSON.parse(mergePackageJson(json(existing), json(PREVIOUS), json(NEXT))) as typeof existing;
    expect(merged.devDependencies).toEqual({ '@d1/main': 'workspace:*', eslint: 'catalog:', vitest: '^4.1.0' });
  });

  it("removes an entry next drops only while it still holds previous's value", () => {
    const unbound = { ...NEXT, devDependencies: { eslint: 'catalog:', vitest: 'catalog:' } };
    const untouched = JSON.parse(mergePackageJson(json(NEXT), json(NEXT), json(unbound))) as typeof NEXT;
    expect(untouched.devDependencies).toEqual({ eslint: 'catalog:', vitest: 'catalog:' });

    const edited = { ...NEXT, devDependencies: { ...NEXT.devDependencies, '@d1/main': 'link:../../d1/main' } };
    const kept = JSON.parse(mergePackageJson(json(edited), json(NEXT), json(unbound))) as typeof NEXT;
    expect(kept.devDependencies).toEqual({ '@d1/main': 'link:../../d1/main', eslint: 'catalog:', vitest: 'catalog:' });
  });
});
