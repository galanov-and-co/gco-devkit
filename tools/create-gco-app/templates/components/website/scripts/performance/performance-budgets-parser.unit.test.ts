import { describe, expect, it } from 'vitest';

import { findMatchingBudget } from './performance-budgets-parser.ts';

const font = (budget: number) => [{ resourceType: 'font', budget }];
const budgets = [
  { path: '/*', resourceSizes: font(10) },
  { path: '/404', resourceSizes: font(63) },
  { path: '/af', resourceSizes: font(63) },
  { path: '/af/*', resourceSizes: font(63) },
  { path: '/af/docs/*', resourceSizes: font(70) },
  { path: '/ja/*', resourceSizes: font(63) },
];

describe('findMatchingBudget', () => {
  it('takes a locale-scoped entry over the "/*" default, whichever comes first', () => {
    expect(findMatchingBudget('/af/terms', budgets)?.path).toBe('/af/*');
  });

  it('takes the longest matching wildcard, whatever the order', () => {
    expect(findMatchingBudget('/af/docs/runners', budgets)?.path).toBe('/af/docs/*');
    expect(findMatchingBudget('/af/docs/runners', [...budgets].reverse())?.path).toBe('/af/docs/*');
  });

  it('takes an exact entry over a wildcard, and matches an exact path only exactly', () => {
    expect(findMatchingBudget('/af', budgets)?.path).toBe('/af');
    expect(findMatchingBudget('/404/more', budgets)?.path).toBe('/*');
  });

  it('does not let "/ja/*" match the "/ja" page itself', () => {
    expect(findMatchingBudget('/ja', budgets)?.path).toBe('/*');
    expect(findMatchingBudget('/ja', [...budgets].reverse())?.path).toBe('/*');
  });

  it('matches by whole segments and falls back to the default', () => {
    expect(findMatchingBudget('/afx/terms', budgets)?.path).toBe('/*');
    expect(findMatchingBudget('/de/terms', budgets)?.path).toBe('/*');
  });
});
