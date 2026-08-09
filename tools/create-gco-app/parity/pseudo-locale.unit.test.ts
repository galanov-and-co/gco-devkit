/**
 * The private-use-region predicate has THREE implementations. This is the gate
 * that keeps them one definition, and the gate that keeps them THREE.
 *
 * Why this file is not under `src/`: it imports a **template** module, and the
 * frontend template's `tsconfig.json` extends `astro/tsconfigs/strict`, a preset
 * only a generated project installs. Vite parses the nearest tsconfig for every
 * `.ts` it transforms and rethrows when an `extends` will not resolve, so the
 * `scaffolder` vitest project cannot transform a template file at all — the
 * `templates` project exists precisely because it restates those compiler
 * options inline. `parity/` is collected by that project and by no other; under
 * `src/` or `scripts/` both projects would collect it and the `scaffolder` run
 * would fail at import.
 *
 * The three implementations, and why each is where it is:
 *
 *  1. `templates/components/frontend/src/i18n/locale-choices.ts` — the nominated
 *     SOURCE OF TRUTH. Project source, not a package: nothing can import it.
 *  2. `src/i18n/pseudo-locale.ts` — the scaffolder's copy.
 *  3. `../gco-doctor/src/i18n/pseudo-locale.ts` — the doctor's copy.
 *
 * Two gates, because the comparison mechanism differs by copy and a value gate
 * where a byte gate would work is weaker than the precedent for no reason:
 *
 *  - (2) ↔ (3) are whole standalone files, so they are compared BYTE for byte,
 *    identically to `locale-tag-parity.unit.test.ts`. `gco-doctor`'s own suite
 *    carries the same assertion, so a one-sided edit reddens either package's
 *    gate rather than only the one whose file moved.
 *  - (1) is a function INSIDE a larger module, alongside `PRIVATE_USE_REGION`,
 *    `localeLabel` and `localeChoices`. There is no whole-file comparison to
 *    make, so it is compared by VALUE over a shared table of tags and verdicts.
 *
 * The mobile template is deliberately NOT among them: its narrowing is entirely
 * scaffold-time, so the predicate runs inside `create-gco-app` while rendering
 * and never in mobile runtime code. A registered copy with no caller is a dead
 * entry in a gate whose whole value is countability.
 */

import { readFileSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { isPseudoLocale as templateIsPseudoLocale } from '../templates/components/frontend/src/i18n/locale-choices.js';
import { isPseudoLocale as devkitIsPseudoLocale, userFacingLocales } from '../src/i18n/pseudo-locale.js';

const PACKAGE_ROOT = path.resolve(fileURLToPath(import.meta.url), '../..');
const TOOLS_ROOT = path.resolve(PACKAGE_ROOT, '..');

/**
 * Every implementation, repo-relative and POSIX. Adding a fourth without adding
 * it here fails the discovery test below — that is what makes the arity
 * *counted* rather than asserted in a comment.
 */
const REGISTERED_IMPLEMENTATIONS = [
  'create-gco-app/src/i18n/pseudo-locale.ts',
  'create-gco-app/templates/components/frontend/src/i18n/locale-choices.ts',
  'gco-doctor/src/i18n/pseudo-locale.ts',
] as const;

/**
 * What marks a file as an implementation: it declares the region range itself,
 * rather than importing a predicate built on one. A caller is not a copy.
 */
const DECLARES_THE_RANGE = /const\s+PRIVATE_USE_REGION\s*=/;

/**
 * Directories the walk never descends into: none of them holds an
 * implementation anybody maintains. `.scaffolded-dev-app` is the one that bites
 * — it is a GENERATED project, so it carries a verbatim copy of the template's
 * `locale-choices.ts`, and it survives on disk between dev-loop runs.
 */
const WALK_SKIP = new Set(['node_modules', 'dist', '.git', '.scaffolded-dev-app', 'coverage']);

/**
 * The shared verdict table. It is the whole of the value gate, so it must cover
 * the range's shape (each alternative), the market locales that must NOT match,
 * and the unparseable tags whose verdict is `false` by decision rather than by
 * accident.
 */
const VERDICTS: readonly (readonly [string, boolean])[] = [
  ['en-XA', true],
  ['de-XA', true],
  ['en-XZ', true],
  ['ar-XB', true],
  ['fr-QM', true],
  ['fr-QZ', true],
  ['pt-AA', true],
  ['es-ZZ', true],
  ['en', false],
  ['de', false],
  ['pt-BR', false],
  ['de-CH', false],
  ['zh-Hant-TW', false],
  ['en-US', false],
  // Unparseable: a malformed tag, which `locale-tag.ts` reports. Answering
  // `true` here would bury that report under a pseudo-locale bound.
  ['pt-BR-XA', false],
  ['en_US', false],
  ['English', false],
  ['', false],
];

async function filesDeclaringTheRange(): Promise<string[]> {
  const found: string[] = [];
  async function walk(dir: string): Promise<void> {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      // `.scaffolded-dev-app` is `pnpm scaffold:dev`'s output (see
      // `scripts/dev-scaffold.ts`), and a generated frontend ships
      // `locale-choices.ts` verbatim — declaring the range. Without this the
      // standard dev loop turns a countability gate into a false alarm
      // demanding registration of a copy nobody wrote. `dist` and
      // `node_modules` are build output and vendored code for the same reason.
      if (WALK_SKIP.has(entry.name)) {
        continue;
      }
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(abs);
      } else if (/\.(?:ts|tsx|eta)$/.test(entry.name)) {
        if (DECLARES_THE_RANGE.test(readFileSync(abs, 'utf-8'))) {
          found.push(path.relative(TOOLS_ROOT, abs).split(path.sep).join('/'));
        }
      }
    }
  }
  await walk(TOOLS_ROOT);
  return found.sort();
}

describe('the private-use-region predicate — three implementations, counted', () => {
  it('finds exactly the registered implementations under tools/', async () => {
    const found = await filesDeclaringTheRange();

    // Denominator: a walk that read nothing would make the comparison vacuous.
    expect(found.length, 'the discovery walk found no implementation at all').toBeGreaterThan(0);

    expect(
      found,
      'the set of files declaring PRIVATE_USE_REGION changed. A NEW copy must be ' +
        'registered here AND given a parity gate — byte parity if it is a whole ' +
        'standalone file, value parity if it is a function inside a larger ' +
        'module. A REMOVED copy must be deregistered. Do not add one ' +
        'speculatively: the mobile template has no runtime consumer, and a ' +
        'registered copy with no caller is a dead entry in a gate whose whole ' +
        'value is countability.',
    ).toEqual([...REGISTERED_IMPLEMENTATIONS]);
  });

  it('registers exactly three', () => {
    expect(REGISTERED_IMPLEMENTATIONS).toHaveLength(3);
  });
});

describe('byte parity — the two standalone copies', () => {
  it('create-gco-app’s copy is byte-identical to gco-doctor’s', () => {
    const ours = readFileSync(path.join(PACKAGE_ROOT, 'src/i18n/pseudo-locale.ts'), 'utf-8');
    const theirs = readFileSync(
      path.join(TOOLS_ROOT, 'gco-doctor/src/i18n/pseudo-locale.ts'),
      'utf-8',
    );

    expect(ours.length).toBeGreaterThan(0);
    expect(ours).toBe(theirs);
  });
});

describe('value parity — the in-module template source', () => {
  it.each(VERDICTS)('agrees on %j', (tag, expected) => {
    expect(templateIsPseudoLocale(tag), `template source disagrees on ${JSON.stringify(tag)}`).toBe(
      expected,
    );
    expect(devkitIsPseudoLocale(tag), `devkit copy disagrees on ${JSON.stringify(tag)}`).toBe(
      expected,
    );
  });

  // A table of all-`false` (or all-`true`) rows would be satisfied by a
  // predicate that answers one constant, so both verdicts must be represented.
  it('exercises both verdicts', () => {
    expect(VERDICTS.some(([, expected]) => expected)).toBe(true);
    expect(VERDICTS.some(([, expected]) => !expected)).toBe(true);
  });

  /**
   * `userFacingLocales` has no caller until Phase 3 wires the narrowing
   * surfaces, and an untested export in a byte-parity-locked pair is the worst
   * of both: it ships in two published packages and nothing describes it. Drive
   * it off the SAME table, so the narrowing and the predicate cannot disagree.
   */
  it('drops exactly the tags the predicate recognizes, preserving order', () => {
    const all = VERDICTS.map(([tag]) => tag);
    const kept = VERDICTS.filter(([, isPseudo]) => !isPseudo).map(([tag]) => tag);

    expect(userFacingLocales(all)).toEqual(kept);
    // Denominator: an input with nothing to drop makes the assertion vacuous.
    expect(kept.length).toBeLessThan(all.length);
  });

  it('returns the list unchanged when no locale is a pseudo-locale', () => {
    expect(userFacingLocales(['en', 'de', 'pt-BR'])).toEqual(['en', 'de', 'pt-BR']);
  });
});
