/**
 * The pseudo-locale catalog has TWO producers and must have ONE answer.
 *
 * The scaffolder writes `messages/en-XA.json` while generating a frontend
 * component; `pnpm i18n:pseudo` in the generated project rewrites it from the
 * default catalog. Neither invokes the other — at scaffold time there is no
 * `node_modules` to run the project's script from — so nothing but this gate
 * stops them drifting, and a drift of ONE BYTE makes `pnpm i18n:pseudo:check`
 * red on a project nobody has edited yet: a day-one failure for every new
 * project.
 *
 * Both copies are whole standalone files with no imports, so this is a BYTE
 * comparison, matching `locale-tag-parity.unit.test.ts` and
 * `pseudo-locale.unit.test.ts`'s scaffolder↔doctor pair. There are TWO
 * implementations here and no third: `gco-doctor` needs no copy — it reads
 * catalogs, it does not generate them.
 *
 * Why this file is under `parity/` rather than `src/`: it imports a TEMPLATE
 * module, and the frontend template's tsconfig extends `astro/tsconfigs/strict`,
 * a preset only a generated project installs. The `templates` vitest project is
 * the one that restates those compiler options inline; `parity/` is collected by
 * it and by no other, so a file here is transformed once rather than failing at
 * import in the `scaffolder` project. See `scripts/template-unit-tests.ts`.
 *
 * The byte comparison alone would pass on two identically-broken copies, so the
 * value half is here too: both copies are asked to transform the same catalog
 * and must return the same bytes.
 */

import { readFileSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { pseudoLocalizeCatalogJson as scaffolderTransform } from '../src/i18n/pseudo-transform.js';
import { pseudoLocalizeCatalogJson as templateTransform } from '../templates/components/frontend/scripts/i18n/pseudo-transform.js';

const PACKAGE_ROOT = path.resolve(fileURLToPath(import.meta.url), '../..');

/**
 * Every copy, package-relative and POSIX. Adding a third without registering it
 * here fails the discovery test below — that is what makes the arity COUNTED
 * rather than asserted in a comment.
 */
const REGISTERED_COPIES = [
  'src/i18n/pseudo-transform.ts',
  'templates/components/frontend/scripts/i18n/pseudo-transform.ts',
] as const;

/**
 * What marks a file as a copy: it declares the padding ratio itself, rather than
 * importing it. A caller is not a copy.
 */
const DECLARES_THE_RATIO = /export const PSEUDO_PADDING_RATIO\s*=/;

/** The catalog every frontend component is scaffolded with, before fan-out. */
const DAY_ZERO_CATALOG = readFileSync(
  path.join(PACKAGE_ROOT, 'templates/components/frontend/messages/__locale__.json'),
  'utf-8',
);

/**
 * Directories the walk never descends into. `.scaffolded-dev-app` is the one
 * that bites — it is a GENERATED project, so it carries a verbatim copy of the
 * template file, and it survives on disk between dev-loop runs.
 */
const WALK_SKIP = new Set(['node_modules', 'dist', '.git', '.scaffolded-dev-app', 'coverage']);

async function findCopies(dir: string, acc: string[] = []): Promise<string[]> {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (WALK_SKIP.has(entry.name)) continue;
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      await findCopies(abs, acc);
      continue;
    }
    if (!entry.name.endsWith('.ts') || entry.name.includes('.test.')) continue;
    if (DECLARES_THE_RATIO.test(readFileSync(abs, 'utf-8'))) {
      acc.push(path.relative(PACKAGE_ROOT, abs).split(path.sep).join('/'));
    }
  }
  return acc;
}

describe('pseudo-transform.ts — one definition, two copies', () => {
  it('the two copies are byte-identical', () => {
    const [ours, theirs] = REGISTERED_COPIES.map((rel) =>
      readFileSync(path.join(PACKAGE_ROOT, rel), 'utf-8'),
    );

    // Denominator: an unreadable or empty file would make the comparison vacuous.
    expect(ours!.length).toBeGreaterThan(0);
    expect(ours).toBe(theirs);
  });

  it('there are exactly the registered copies — no more, no fewer', async () => {
    expect((await findCopies(PACKAGE_ROOT)).sort()).toEqual([...REGISTERED_COPIES].sort());
  });

  it('both copies produce the same bytes from the same catalog', () => {
    const emitted = scaffolderTransform(DAY_ZERO_CATALOG);

    // Denominator: two copies that both returned '' would satisfy the equality.
    expect(emitted.length).toBeGreaterThan(DAY_ZERO_CATALOG.length);
    expect(emitted).toBe(templateTransform(DAY_ZERO_CATALOG));
  });

  // The property tests beside the transform run in the generated project too, so
  // they exercise an INLINE fixture — `messages/__locale__.json` exists only in
  // the template tree. This is where the REAL day-zero catalog is put through
  // the transform, and it is devkit-only for that reason.
  it('transforms the real day-zero catalog, keys intact and every message changed', () => {
    const source = JSON.parse(DAY_ZERO_CATALOG) as Record<string, unknown>;
    const emitted = JSON.parse(scaffolderTransform(DAY_ZERO_CATALOG)) as Record<string, unknown>;

    expect(Object.keys(emitted)).toEqual(Object.keys(source));

    const messages = Object.keys(source).filter((key) => !key.startsWith('$'));
    expect(messages.length).toBeGreaterThan(0);
    for (const key of messages) expect(emitted[key]).not.toBe(source[key]);
    expect(emitted['$schema']).toBe(source['$schema']);
  });
});
