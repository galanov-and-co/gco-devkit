import { describe, expect, it } from 'vitest';
import { writtenCatalogNames } from './catalog-names.js';

describe('writtenCatalogNames', () => {
  it('reads the default-catalog names of all four dependency sections, and no named catalog or version', () => {
    const pkg = JSON.stringify({
      dependencies: { a: 'catalog:', b: '^1.0.0' },
      devDependencies: { c: 'catalog:', d: 'catalog:mobile' },
      peerDependencies: { e: 'catalog:' },
      optionalDependencies: { f: 'catalog:' },
    });

    expect(writtenCatalogNames(pkg)).toEqual(['a', 'c', 'e', 'f']);
  });
});
