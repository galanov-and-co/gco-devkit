/**
 * Pins the import block of the template's `scripts/seo/seo-validation.ts` to the
 * order the generated ESLint config's `import-x/order` accepts: builtins and
 * externals as ONE alphabetical group, then siblings and parents as a second.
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
    const imports = source.match(/^import .*;$/gm)?.slice(0, 6);

    expect(imports).toEqual([
      "import { readFile, readdir, stat, mkdir, writeFile } from 'fs/promises';",
      "import { JSDOM } from 'jsdom';",
      "import { join, extname, relative } from 'path';",
      "import { loadConfig, type SeoValidationConfig } from './seo-validation.config.ts';",
      "import { thresholdsFor } from '../../src/i18n/seo-thresholds.ts';",
      "import { validateSEOData } from '../../src/utils/seo.ts';",
    ]);

    expect(source).toMatch(
      /from 'fs\/promises';\nimport .* from 'jsdom';\nimport .* from 'path';\n\nimport .* from '\.\/seo-validation\.config\.ts';\nimport .* from '\.\.\/\.\.\/src\/i18n\/seo-thresholds\.ts';\nimport .* from '\.\.\/\.\.\/src\/utils\/seo\.ts';/,
    );
  });
});
