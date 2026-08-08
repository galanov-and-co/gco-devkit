/**
 * The dist-consumer DERIVATION, pinned — including the edges where it is wrong.
 *
 * `dist-consumers.ts` is a hand-rolled lexer whose whole value is that it must
 * not go blind: two ordering assertions (`src/create.integration.test.ts` and
 * `acceptance/tests/devkit-pseudo-ci-guards.unit.test.ts`) derive their subject
 * from it, and a derivation that silently returns fewer consumers turns both
 * into assertions about a smaller set while every denominator they print stays
 * healthy. Both callers exercise it, but only on the template as it is today;
 * nothing pinned what it does to a literal in a comment, a template literal, or
 * a script written in a shape the module regex does not know.
 *
 * TWO KINDS OF ROW HERE, kept apart deliberately:
 *
 *  - Behaviour it MUST have — comments skipped, path shapes matched, wrapper
 *    commands resolved, a partition that discriminates.
 *  - Behaviour it merely HAS — an interpolation-first template literal is not
 *    recognised, and a regex literal carrying a quote swallows source. These are
 *    asserted as the limitations they are, so that a future change to the lexer
 *    is a visible decision rather than an accident, and so the docblock's
 *    statement of them cannot drift from the code.
 *
 * The comment-skipping justification is EXECUTED against a real template module
 * whose verdict DEPENDS on it — `string-coverage-cli.ts`, where deleting the
 * comment branches empties the collected `dist` literals — rather than against a
 * module that merely happens to be a non-consumer. Earlier drafts named files as
 * prose that would false-positive; none of those claims survived being checked,
 * and `pseudo-catalog-cli.ts` is kept here as the non-consumer it is, under a
 * name that does not credit the stripper for a verdict the anchored `DIST_PATH`
 * produces on its own.
 */

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { PACKAGE_ROOT } from './devkit-root.js';
import { distConsumingScripts, readsBuildOutput, scriptModule, stringLiterals } from './dist-consumers.js';

const FRONTEND_TEMPLATE = path.join(PACKAGE_ROOT, 'templates/components/frontend');

describe('stringLiterals — what the lexer collects', () => {
  it('collects single, double and template quotes, and skips both comment forms', () => {
    const source = [
      "// const ignored = 'dist/from-a-line-comment';",
      '/* const alsoIgnored = "dist/from-a-block-comment"; */',
      "const single = 'dist';",
      'const double = "./dist/en-XA";',
      'const template = `dist/${locale}`;',
    ].join('\n');

    const literals = stringLiterals(source);
    // Denominator: exactly the three code literals, and nothing from either
    // comment. An empty result would satisfy "no comment literal" for free.
    expect(literals).toEqual(['dist', './dist/en-XA', 'dist/${locale}']);
  });

  it('keeps escaped quotes inside a run rather than ending it', () => {
    const literals = stringLiterals("const a = 'it\\'s dist'; const b = 'dist/after';");
    expect(literals).toEqual(["it's dist", 'dist/after']);
  });
});

describe('readsBuildOutput — the path-literal rule', () => {
  it('matches a dist path and not a word that merely starts with those letters', () => {
    for (const literal of ['dist', './dist', '/dist', 'dist/en-XA', ' dist/main ']) {
      expect(readsBuildOutput(`const p = '${literal}';`), literal).toBe(true);
    }
    for (const literal of ['distinct', 'redistribute', 'src/dist-consumers.ts', 'mydist/x']) {
      expect(readsBuildOutput(`const p = '${literal}';`), literal).toBe(false);
    }
  });

  // Each comment carries a QUOTED path, which is what a lexer with its comment
  // handling removed would collect. A bare `dist/` in prose is skipped by any
  // scanner that only reads quoted runs, so proving the skip needs the quotes.
  it('a dist path named only in a comment is not a read', () => {
    expect(readsBuildOutput("// const p = 'dist/main';\nconst x = 1;")).toBe(false);
    expect(readsBuildOutput('/** const p = "dist/main"; */\nconst x = 1;')).toBe(false);
  });

  // LIMITATION, asserted as what it is. A module that builds its path with the
  // interpolation FIRST is not recognised — the literal collected is
  // `${root}/dist`, which does not start with `dist`. Interpolation in the tail
  // is fine. If someone teaches the lexer to split on `${…}`, this row inverts
  // and says so.
  it('does NOT recognise a path whose template literal starts with an interpolation', () => {
    expect(readsBuildOutput('const p = `${root}/dist`;')).toBe(false);
    expect(readsBuildOutput('const p = `dist/${locale}/index.html`;')).toBe(true);
  });

  // LIMITATION. A regex literal carrying a quote opens a string run, so source
  // after it is consumed as string content until the next matching quote — and
  // the literals inside that span are lost. No template module does this today.
  it('loses literals after a regex literal that contains a quote character', () => {
    const source = ["const re = /['\"]/u;", "const p = 'dist/main';"].join('\n');
    expect(readsBuildOutput(source), 'the swallowed literal was somehow still seen').toBe(false);
    // The same module WITHOUT the regex is recognised — so the row above is
    // about the regex, not about the path.
    expect(readsBuildOutput("const p = 'dist/main';")).toBe(true);
  });
});

describe('scriptModule — the shapes a script can be written in', () => {
  it('resolves a direct invocation, with or without arguments', () => {
    expect(scriptModule('tsx scripts/i18n/string-coverage-cli.ts')).toBe(
      'scripts/i18n/string-coverage-cli.ts',
    );
    expect(scriptModule('tsx scripts/i18n/pseudo-catalog-cli.ts --check')).toBe(
      'scripts/i18n/pseudo-catalog-cli.ts',
    );
    expect(scriptModule('node scripts/x.mts')).toBe('scripts/x.mts');
  });

  it('resolves a wrapper that hands the command over after `--`', () => {
    expect(scriptModule('dotenv -- tsx scripts/performance/pagespeed-insights.ts')).toBe(
      'scripts/performance/pagespeed-insights.ts',
    );
  });

  it('is undefined for a command that runs no module', () => {
    for (const command of [
      'astro build',
      'dotenv -- astro build',
      'paraglide-js compile --project ./project.inlang',
      'pnpm build && pnpm i18n:leak-sweep',
      'vitest run --coverage',
    ]) {
      expect(scriptModule(command), command).toBeUndefined();
    }
  });

  it('prefers the direct match over the `--` split', () => {
    // Retried ONCE and only on a miss, so a module invocation that itself
    // carries `--` still resolves to its own module.
    expect(scriptModule('tsx scripts/x.ts -- scripts/decoy.ts')).toBe('scripts/x.ts');
  });
});

describe('the frontend template, read rather than described', () => {
  it('performance:psi is written in the wrapper shape the strip exists for', async () => {
    const manifest = await readFile(path.join(FRONTEND_TEMPLATE, 'package.json.eta'), 'utf-8');
    const psi = /"performance:psi":\s*"([^"\n]*)"/u.exec(manifest)?.[1];
    expect(psi, 'performance:psi is gone from the template').toBeDefined();
    expect(psi).toContain(' -- ');
    // Without the strip this is `undefined` and the script is invisible to both
    // halves of the partition.
    expect(scriptModule(psi!)).toBe('scripts/performance/pagespeed-insights.ts');
  });

  // The comment-stripper's justification, executed against a module whose
  // verdict actually DEPENDS on it. Measured with both comment branches deleted
  // from `stringLiterals`: this module's collected `dist` literals go
  // `['dist']` → `[]` and `readsBuildOutput` goes `true` → `false`, because the
  // quote characters in its prose docblock open string runs that swallow the
  // real `const DIST_DIR = 'dist'`. It is a floor member of BOTH callers, so the
  // regression the stripper prevents is a genuine dist reader going silent while
  // every denominator stays healthy.
  it('the comment-stripper is load-bearing for string-coverage-cli.ts, whose dist literal sits behind a quote-carrying comment', async () => {
    const source = await readFile(
      path.join(FRONTEND_TEMPLATE, 'scripts/i18n/string-coverage-cli.ts'),
      'utf-8',
    );

    // A NECESSARY part of the shape, not a sufficient one — the swallow depends
    // on how the quotes pair up, which is not worth pinning. What this catches
    // is the witness quietly ceasing to be one: no quote in the leading
    // docblock, or the literal moved above it.
    const docblock = source.slice(0, source.indexOf('*/'));
    const commentQuotes = docblock.match(/['"`]/gu) ?? [];
    expect(commentQuotes.length, 'the docblock no longer carries a quote character').toBeGreaterThan(
      0,
    );
    expect(source.indexOf('*/')).toBeLessThan(source.indexOf('const DIST_DIR'));

    // Denominator: the exact dist literal, not "at least one". Without the
    // comment branches this list is empty and the assertion below inverts.
    const distLiterals = stringLiterals(source).filter((literal) =>
      /^\.?\/?dist(\/|$)/u.test(literal.trim()),
    );
    expect(distLiterals).toEqual(['dist']);
    expect(readsBuildOutput(source)).toBe(true);
  });

  it('pseudo-catalog-cli.ts is the non-consumer, kept out by the anchored path rule rather than by the stripper', async () => {
    const source = await readFile(
      path.join(FRONTEND_TEMPLATE, 'scripts/i18n/pseudo-catalog-cli.ts'),
      'utf-8',
    );
    // The letters appear exactly once, and only inside `distinct` — as UNQUOTED
    // prose, which is why the stripper is irrelevant here: no quoted-run scanner
    // collects it with or without comment handling. What keeps the verdict right
    // is `DIST_PATH` being anchored (`distinct` cannot match `dist(/|$)`).
    const occurrences = source.match(/dist/gu) ?? [];
    expect(occurrences.length, 'pseudo-catalog-cli.ts no longer contains `dist` at all').toBe(1);
    expect(source).toContain('distinct');
    const literals = stringLiterals(source);
    expect(literals.length, 'no literals collected at all — the scan went blind').toBeGreaterThan(0);
    expect(literals.filter((literal) => literal.includes('dist'))).toEqual([]);
    // The rule's answer: not a reader. This script runs BEFORE the build, so a
    // false positive here reports a correct ordering chain as broken.
    expect(readsBuildOutput(source)).toBe(false);
  });

  it('the real dist readers are recognised, and the partition discriminates', async () => {
    const read = async (modulePath: string): Promise<string | undefined> => {
      try {
        return await readFile(path.join(FRONTEND_TEMPLATE, modulePath), 'utf-8');
      } catch {
        return undefined;
      }
    };
    const scripts = {
      'i18n:pseudo:check': 'tsx scripts/i18n/pseudo-catalog-cli.ts --check',
      'i18n:leak-sweep': 'tsx scripts/i18n/leak-sweep-cli.ts',
      'i18n:string-coverage': 'tsx scripts/i18n/string-coverage-cli.ts',
      'performance:page-weight': 'tsx scripts/performance/assert-page-weight-budgets.ts',
      'performance:psi': 'dotenv -- tsx scripts/performance/pagespeed-insights.ts',
      build: 'dotenv -- astro build',
    };
    const scan = await distConsumingScripts(scripts, Object.keys(scripts), read);

    // `build` runs no module, so it is not examined at all; every other script
    // resolves to a file that exists — including the `--` one, which is the
    // point of listing it.
    expect(scan.examined).toEqual([
      'i18n:pseudo:check',
      'i18n:leak-sweep',
      'i18n:string-coverage',
      'performance:page-weight',
      'performance:psi',
    ]);
    expect(scan.consumers).toEqual([
      'i18n:leak-sweep',
      'i18n:string-coverage',
      'performance:page-weight',
    ]);
  });

  it('a module that cannot be read is left out of BOTH halves', async () => {
    const scan = await distConsumingScripts(
      { gone: 'tsx scripts/does-not-exist.ts' },
      ['gone'],
      () => Promise.resolve(undefined),
    );
    expect(scan.examined).toEqual([]);
    expect(scan.consumers).toEqual([]);
  });
});
