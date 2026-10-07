/**
 * `FRONTEND_I18N_CLOSURE` is the list a retrofit copies to adopt the frontend's
 * i18n machinery (gco-devkit#218, #221; decisions.md PD-40). A hand-kept list
 * rots the day a listed file imports one that is not listed: the retrofit then
 * copies a file that does not compile, and nothing here would say so.
 *
 * So the list is derived, not trusted. From every template file under
 * `src/i18n/` and `scripts/i18n/` and the two root-negotiating entries, the
 * test follows each relative and `@/` import to a template file, and the set it
 * reaches must equal the list exactly:
 *
 *  - a listed file importing an unlisted template file → red, naming it
 *  - a new file under `src/i18n/` or `scripts/i18n/` → red until listed
 *  - a listed file nothing reaches any more (deleted) → red
 *
 * An import that resolves to no template file must be one `gco-i18n sync`
 * writes (`FRONTEND_I18N_SYNC_WRITTEN`); anything else is a broken import.
 */

import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  FRONTEND_I18N_CLOSURE,
  FRONTEND_I18N_DOCKERFILE_COPIES,
  FRONTEND_I18N_SYNC_WRITTEN,
} from './component.js';

const FRONTEND = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../templates/components/frontend',
);

const ENTRIES = ['src/middleware.ts', 'src/locale-router.ts'];
const MACHINERY_DIRS = ['src/i18n', 'scripts/i18n'];

/** Every static, re-export and dynamic import specifier that is relative or `@/`. */
export function localImports(source: string): string[] {
  const pattern = /(?:\bfrom|\bimport)\s*\(?\s*['"]((?:\.{1,2}|@)\/[^'"]+)['"]/g;
  return [...source.matchAll(pattern)].map((match) => match[1]!);
}

/**
 * The template file an import names, relative to the frontend template, or
 * the bare target when no template file matches.
 */
function resolveImport(
  from: string,
  specifier: string,
): { target: string; isTemplate: boolean } {
  const target = specifier.startsWith('@/')
    ? path.posix.join('src', specifier.slice(2))
    : path.posix.normalize(path.posix.join(path.posix.dirname(from), specifier));
  for (const candidate of [target, `${target}.eta`]) {
    if (existsSync(path.join(FRONTEND, candidate))) {
      return { target: candidate, isTemplate: true };
    }
  }
  return { target, isTemplate: false };
}

async function machineryFiles(): Promise<string[]> {
  const found: string[] = [];
  for (const dir of MACHINERY_DIRS) {
    const entries = await readdir(path.join(FRONTEND, dir), {
      recursive: true,
      withFileTypes: true,
    });
    for (const entry of entries) {
      if (!entry.isFile() || entry.name.includes('.test.')) continue;
      const file = path.join(entry.parentPath, entry.name);
      found.push(path.relative(FRONTEND, file).split(path.sep).join('/'));
    }
  }
  return found;
}

/**
 * The closure from `seeds` over local imports, and every import that reached
 * no template file.
 */
async function deriveClosure(
  seeds: readonly string[],
  read: (file: string) => Promise<string>,
): Promise<{ closure: string[]; unresolved: string[] }> {
  const seen = new Set<string>();
  const unresolved = new Set<string>();
  const queue = [...seeds];
  while (queue.length > 0) {
    const file = queue.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    for (const specifier of localImports(await read(file))) {
      const { target, isTemplate } = resolveImport(file, specifier);
      if (isTemplate) queue.push(target);
      else unresolved.add(`${target} (imported by ${file})`);
    }
  }
  return { closure: [...seen].sort(), unresolved: [...unresolved].sort() };
}

const readTemplate = (file: string): Promise<string> =>
  readFile(path.join(FRONTEND, file), 'utf-8');

describe('FRONTEND_I18N_CLOSURE', () => {
  it('equals the closure derived from the machinery files and the root entries', async () => {
    const seeds = [...(await machineryFiles()), ...ENTRIES];
    const { closure } = await deriveClosure(seeds, readTemplate);
    expect(closure).toEqual([...FRONTEND_I18N_CLOSURE].sort());
  });

  it('imports nothing but template files and the files sync writes', async () => {
    const { unresolved } = await deriveClosure(FRONTEND_I18N_CLOSURE, readTemplate);
    const notSync = unresolved.filter(
      (line) => !FRONTEND_I18N_SYNC_WRITTEN.some((file) => line.startsWith(`${file} `)),
    );
    expect(notSync).toEqual([]);
  });

  it('names an unlisted file a listed one starts to import', async () => {
    // The negative control in miniature: the same derivation over a listed file
    // that gains an import of an unlisted template file reaches that file.
    const listed = 'src/i18n/format.ts';
    const unlisted = 'src/utils/seo.ts';
    expect(FRONTEND_I18N_CLOSURE).not.toContain(unlisted);
    const { closure } = await deriveClosure(FRONTEND_I18N_CLOSURE, async (file) =>
      file === listed
        ? `${await readTemplate(file)}\nimport '@/utils/seo.ts';\n`
        : readTemplate(file),
    );
    expect(closure.filter((file) => !FRONTEND_I18N_CLOSURE.includes(file))).toContain(unlisted);
  });

  it('reads every relative and `@/` import form', () => {
    expect(
      localImports(
        [
          "import { a } from './a.ts';",
          "import type { B } from '../b.ts';",
          "export { c } from '@/c.ts';",
          "const d = await import('./d.ts');",
          "import 'side-effect-only';",
          "import e from '@galanov-and-co/i18n';",
        ].join('\n'),
      ),
    ).toEqual(['./a.ts', '../b.ts', '@/c.ts', './d.ts']);
  });
});

describe('FRONTEND_I18N_DOCKERFILE_COPIES', () => {
  it('are lines of the frontend Dockerfile', async () => {
    const dockerfile = await readTemplate('Dockerfile.eta');
    const lines = dockerfile.split('\n').map((line) => line.trim());
    for (const copy of FRONTEND_I18N_DOCKERFILE_COPIES) {
      expect(lines, copy).toContain(copy);
    }
  });
});
