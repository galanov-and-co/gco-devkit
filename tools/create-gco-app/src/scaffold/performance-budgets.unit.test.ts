/**
 * A page-weight budget's `total` is the sum of its category budgets, never chosen on its own: a category raised alone
 * would otherwise leave the total below what the categories allow, and the page fail on the total.
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { TEMPLATES_DIR } from './templates-dir.js';

interface ResourceSize {
  resourceType: string;
  budget: number;
}

const SOURCES: [string, (text: string) => ResourceSize[][]][] = [
  [
    path.join(TEMPLATES_DIR, 'components', 'website', 'performance-budgets.json'),
    (text) =>
      (JSON.parse(text) as { resourceSizes: ResourceSize[] }[]).map((entry) => entry.resourceSizes),
  ],
  [
    path.resolve(
      TEMPLATES_DIR,
      '..',
      'acceptance',
      'fixtures',
      'live-count-island',
      'hy-formatjs-page-budget.json',
    ),
    (text) => [(JSON.parse(text) as { resourceSizes: ResourceSize[] }).resourceSizes],
  ],
];

describe('the page-weight budgets', () => {
  it.each(
    SOURCES.map(
      ([file, entries]) =>
        [path.relative(path.resolve(TEMPLATES_DIR, '..'), file), file, entries] as const,
    ),
  )("%s: each entry's total is the sum of its categories", async (_name, file, entries) => {
    const sizes = entries(await readFile(file, 'utf-8'));
    expect(sizes.length).toBeGreaterThan(0);
    for (const entry of sizes) {
      const total = entry.find((size) => size.resourceType === 'total')?.budget;
      const categories = entry
        .filter((size) => size.resourceType !== 'total')
        .map((size) => size.budget);
      expect(categories.length).toBeGreaterThan(0);
      expect(total).toBe(categories.reduce((sum, budget) => sum + budget, 0));
    }
  });
});
