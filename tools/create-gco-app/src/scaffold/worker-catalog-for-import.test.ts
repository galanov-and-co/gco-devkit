/**
 * Where the Worker template takes `catalogFor` from.
 *
 * `gco-i18n sync` writes `src/i18n/catalog.ts` into every Worker: `catalogFor` from `@galanov-and-co/i18n/workers`
 * when a language the Worker ships loads format data, and from `@galanov-and-co/i18n/workers/lean`, without the
 * FormatJS classes (about 317 kB of script), when none does. The template's code imports that module and neither
 * entry point itself:
 *
 *  - from `/workers` directly, a Worker none of whose languages needs the classes fails its own build, where
 *    `gco-i18n bundle-inputs` refuses the four classes;
 *  - from `/workers/lean` directly, a Worker with a language that loads data fails the same gate, since the entry
 *    throws `FormatClassesMissingError` for that language at runtime.
 *
 * The real builds are the run rows of `run-worker-checks` (`build:lean-entry:negative` and the Tier 0 Worker). CI runs no
 * acceptance tier, so this file is the PR gate. A type-only import is erased and stays allowed (`AssetsEnv`).
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { COMPONENT_LAYERS } from './layers.js';

const WORKER_TEMPLATE_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../templates/components/worker',
);

/** A value import (or re-export) from either `catalogFor` entry point; `import type` is none. */
const ENTRY_VALUE_IMPORT = /^(?:import|export)\s+(?!type\b)[^;]*?\bfrom\s+['"]@galanov-and-co\/i18n\/workers(?:\/lean)?['"]/m;
const SYNCED_MODULE_IMPORT = /^import\s*\{[^}]*\bcatalogFor\b[^}]*\}\s*from\s*['"](?:\.\.?\/)+catalog\.js['"]/m;

/** The worker's sources under `directory`, from every template layer, each named by its composed path. */
function sources(directory: string): { file: string; text: string }[] {
  return COMPONENT_LAYERS.worker!.flatMap(({ dir }) => {
    const layer = path.join(WORKER_TEMPLATE_DIR, dir);
    if (!existsSync(path.join(layer, directory))) return [];
    return readdirSync(path.join(layer, directory), { recursive: true, encoding: 'utf-8', withFileTypes: true })
      .filter((entry) => entry.isFile() && /\.tsx?(\.eta)?$/.test(entry.name))
      .map((entry) => {
        const file = path.join(entry.parentPath, entry.name);
        return { file: path.relative(layer, file), text: readFileSync(file, 'utf-8') };
      });
  });
}

describe('worker template: catalogFor comes from the module gco-i18n sync writes', () => {
  it('src/i18n/request.ts imports catalogFor from ./catalog.js, and it is the only source that does', () => {
    const importing = sources('src')
      .filter(({ text }) => SYNCED_MODULE_IMPORT.test(text))
      .map(({ file }) => file);
    expect(importing).toEqual([path.join('src', 'i18n', 'request.ts')]);
  });

  it('no source or test takes a value from either entry point itself', () => {
    const all = [...sources('src'), ...sources('tests')];
    // Positive controls: the walk reads the files, and the pattern tells a value import from a type-only one.
    expect(all.length).toBeGreaterThan(5);
    expect(all.filter(({ text }) => /import type \{[^}]*\} from '@galanov-and-co\/i18n\/workers'/.test(text))).not.toEqual([]);
    expect(ENTRY_VALUE_IMPORT.test("import { catalogFor } from '@galanov-and-co/i18n/workers';")).toBe(true);
    expect(ENTRY_VALUE_IMPORT.test('import { catalogFor } from "@galanov-and-co/i18n/workers/lean";')).toBe(true);
    expect(ENTRY_VALUE_IMPORT.test("export { catalogFor } from '@galanov-and-co/i18n/workers/lean';")).toBe(true);
    expect(ENTRY_VALUE_IMPORT.test("import type { AssetsEnv } from '@galanov-and-co/i18n/workers';")).toBe(false);

    expect(all.filter(({ text }) => ENTRY_VALUE_IMPORT.test(text)).map(({ file }) => file)).toEqual([]);
  });
});
