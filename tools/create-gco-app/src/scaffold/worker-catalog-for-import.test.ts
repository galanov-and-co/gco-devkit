/**
 * Where the Worker template takes `catalogFor` from.
 *
 * `gco-i18n sync` writes `src/i18n/catalog.ts` into every Worker, re-exporting `catalogFor` from
 * `@galanov-and-co/i18n/workers`. The template's code imports that module and never the entry point itself, so the
 * entry sync names reaches the server code through one file per role: `request.ts` on an HTTP worker, `render.ts` on a
 * host of Durable Object classes. A type-only import is erased and stays allowed
 * (`AssetsEnv`).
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

/** A value import (or re-export) from the `catalogFor` entry point; `import type` is none. */
const ENTRY_VALUE_IMPORT =
  /^(?:import|export)\s+(?!type\b)[^;]*?\bfrom\s+['"]@galanov-and-co\/i18n\/workers['"]/m;
const SYNCED_MODULE_IMPORT =
  /^import\s*\{[^}]*\bcatalogFor\b[^}]*\}\s*from\s*['"](?:\.\.?\/)+catalog\.js['"]/m;

/** The worker's sources under `directory`, from every template layer, each named by its composed path. */
function sources(directory: string): { layer: string; file: string; text: string }[] {
  return COMPONENT_LAYERS.worker!.flatMap(({ dir }) => {
    const layer = path.join(WORKER_TEMPLATE_DIR, dir);
    if (!existsSync(path.join(layer, directory))) return [];
    return readdirSync(path.join(layer, directory), {
      recursive: true,
      encoding: 'utf-8',
      withFileTypes: true,
    })
      .filter((entry) => entry.isFile() && /\.tsx?(\.eta)?$/.test(entry.name))
      .map((entry) => {
        const file = path.join(entry.parentPath, entry.name);
        return { layer: dir, file: path.relative(layer, file), text: readFileSync(file, 'utf-8') };
      });
  });
}

describe('worker template: catalogFor comes from the module gco-i18n sync writes', () => {
  it('one source per role imports catalogFor from ./catalog.js: request.ts on an HTTP worker, render.ts on a host', () => {
    const importing = sources('src')
      .filter(({ text }) => SYNCED_MODULE_IMPORT.test(text))
      .map(({ layer, file }) => [layer, file]);
    expect(importing).toEqual([
      ['i18n/http', path.join('src', 'i18n', 'request.ts')],
      ['i18n/durable-object', path.join('src', 'i18n', 'render.ts')],
    ]);
  });

  it('no source or test takes a value from the entry point itself', () => {
    const all = [...sources('src'), ...sources('tests')];
    // Positive controls: the walk reads the files, and the pattern tells a value import from a type-only one.
    expect(all.length).toBeGreaterThan(5);
    expect(
      all.filter(({ text }) =>
        /import type \{[^}]*\} from '@galanov-and-co\/i18n\/workers'/.test(text),
      ),
    ).not.toEqual([]);
    expect(
      ENTRY_VALUE_IMPORT.test("import { catalogFor } from '@galanov-and-co/i18n/workers';"),
    ).toBe(true);
    expect(
      ENTRY_VALUE_IMPORT.test('export { catalogFor } from "@galanov-and-co/i18n/workers";'),
    ).toBe(true);
    expect(
      ENTRY_VALUE_IMPORT.test("import type { AssetsEnv } from '@galanov-and-co/i18n/workers';"),
    ).toBe(false);

    expect(all.filter(({ text }) => ENTRY_VALUE_IMPORT.test(text)).map(({ file }) => file)).toEqual(
      [],
    );
  });
});
