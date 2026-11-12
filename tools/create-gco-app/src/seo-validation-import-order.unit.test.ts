/**
 * Pins the import block of the template's `scripts/seo/seo-validation.ts` to the
 * order the generated ESLint config's `import-x/order` accepts: builtins and
 * externals as ONE alphabetical group, then parents and siblings as a second,
 * every `../` before every `./` (eslint-plugin-import-x 4.18, gco-devkit#1173).
 * A violation is a warning, which the scaffold's `lint:code`
 * (`--max-warnings 0`) fails.
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TEMPLATE = path.join(
  PACKAGE_ROOT,
  'templates/components/frontend/scripts/seo/seo-validation.ts',
);

describe('frontend SEO validation import order', () => {
  it('keeps the two generated import-x/order groups alphabetized', async () => {
    const source = await readFile(TEMPLATE, 'utf-8');
    const block = source.slice(0, source.indexOf('\n\n', source.lastIndexOf("from '../../src/")));
    // Each group's module specifiers, in source order; a blank line separates the groups.
    const groups = block
      .split(/\n\n(?=import )/)
      .map((group) => [...group.matchAll(/^(?:import [^;]*? from )?'([^']+)';$/gm)].map((match) => match[1]))
      .filter((specifiers) => specifiers.length > 0);

    expect(groups).toEqual([
      ['@galanov-and-co/i18n', 'fs/promises', 'jsdom', 'path'],
      [
        '../../src/i18n/component-root.ts',
        '../../src/i18n/locales.ts',
        '../../src/i18n/seo-thresholds.ts',
        '../../src/utils/seo.ts',
        './seo-validation.config.ts',
        './sitemap-validation.ts',
      ],
    ]);
  });
});
