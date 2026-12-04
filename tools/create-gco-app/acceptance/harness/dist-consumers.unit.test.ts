/**
 * The dist-consumer DERIVATION, pinned — including the edges where it is wrong.
 *
 * `dist-consumers.ts` is a hand-rolled lexer whose whole value is that it must
 * not go blind: the ordering assertion in `src/create.integration.test.ts`
 * derives its subject from it, and a derivation that silently returns fewer
 * consumers turns it into an assertion about a smaller set while every
 * denominator it prints stays healthy. The caller exercises it, but only on the
 * template as it is today; nothing else pins what it does to a literal in a
 * comment, a template literal, or a script written in a shape the module regex
 * does not know.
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
 * The comment-skipping justification is EXECUTED against real template modules
 * whose verdicts DEPEND on it, one in each direction: `scripts/i18n/assert-build.ts`,
 * a dist reader whose `dist` literal the comment's quotes would swallow, and
 * `scripts/frontend-mode.ts`, a non-reader whose only quoted `dist/` is in a
 * comment.
 */

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { PACKAGE_ROOT } from './devkit-root.js';
import { distConsumingScripts, readsBuildOutput, scriptModule, stringLiterals } from './dist-consumers.js';

const WEBSITE_TEMPLATE = path.join(PACKAGE_ROOT, 'templates/components/website');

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
    expect(scriptModule('tsx scripts/performance/assert-page-weight-budgets.ts')).toBe(
      'scripts/performance/assert-page-weight-budgets.ts',
    );
    expect(scriptModule('tsx scripts/switch-frontend-mode.ts static')).toBe(
      'scripts/switch-frontend-mode.ts',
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
      'gco-i18n sync --root ../..',
      'pnpm i18n:sync && dotenv -- astro build && tsx scripts/i18n/assert-build.ts',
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

describe('the website template, read rather than described', () => {
  it('performance:psi is written in the wrapper shape the strip exists for', async () => {
    const manifest = await readFile(path.join(WEBSITE_TEMPLATE, 'package.json.eta'), 'utf-8');
    const psi = /"performance:psi":\s*"([^"\n]*)"/u.exec(manifest)?.[1];
    expect(psi, 'performance:psi is gone from the template').toBeDefined();
    expect(psi).toContain(' -- ');
    // Without the strip this is `undefined` and the script is invisible to both
    // halves of the partition.
    expect(scriptModule(psi!)).toBe('scripts/performance/pagespeed-insights.ts');
  });

  // The comment-stripper's justification, executed against a module whose
  // verdict actually DEPENDS on it. Measured with both comment branches deleted
  // from `stringLiterals`: this module's collected `dist` literals go from two to
  // none and `readsBuildOutput` goes `true` → `false`, because the backticks in
  // its prose docblock open string runs that swallow the real
  // `path.join(root, 'dist')`. It is what `pnpm build` runs after `astro build`,
  // so the regression the stripper prevents is a genuine dist reader going silent.
  it('the comment-stripper is load-bearing for assert-build.ts, whose dist literal sits behind a quote-carrying comment', async () => {
    const source = await readFile(path.join(WEBSITE_TEMPLATE, 'scripts/i18n/assert-build.ts'), 'utf-8');

    // A NECESSARY part of the shape, not a sufficient one — the swallow depends
    // on how the quotes pair up, which is not worth pinning. What this catches
    // is the witness quietly ceasing to be one: no quote in the leading
    // docblock, or the literal moved above it.
    const docblock = source.slice(0, source.indexOf('*/'));
    expect((docblock.match(/['"`]/gu) ?? []).length, 'the docblock no longer carries a quote character').toBeGreaterThan(0);
    expect(source.indexOf('*/')).toBeLessThan(source.indexOf("'dist'"));

    // Denominator: the exact dist literals, not "at least one". Without the
    // comment branches this list is empty and the assertion below inverts.
    const distLiterals = stringLiterals(source).filter((literal) => /^\.?\/?dist(\/|$)/u.test(literal.trim()));
    expect(distLiterals).toEqual([
      'dist/${file} is missing, so the pseudo-locale pages and catalogs upload',
      "dist/${file} lacks ${missing.join(', ')}, which public/.assetsignore ignores",
      'dist',
      'dist/ holds ${files.length} files, ${MAX_OUTPUT_FILES} or more',
    ]);
    expect(readsBuildOutput(source)).toBe(true);
  });

  // The other direction, measured the same way: with the comment branches
  // deleted, the backticked `dist/` in this module's prose is collected and
  // `readsBuildOutput` goes `false` → `true`. It reads the mode, never the build.
  it('the comment-stripper keeps frontend-mode.ts out, whose only quoted dist path is in a comment', async () => {
    const source = await readFile(path.join(WEBSITE_TEMPLATE, 'scripts/frontend-mode.ts'), 'utf-8');
    const commented = source
      .split('\n')
      .filter((line) => /^\s*(?:\/\/|\*|\/\*)/u.test(line))
      .join('\n');
    expect(commented, 'the witness no longer quotes `dist/` in a comment').toContain('`dist/`');
    const literals = stringLiterals(source);
    expect(literals.length, 'no literals collected at all — the scan went blind').toBeGreaterThan(0);
    expect(literals.filter((literal) => literal.includes('dist'))).toEqual([]);
    expect(readsBuildOutput(source)).toBe(false);
  });

  it('the real dist reader is recognised, and the partition discriminates', async () => {
    const read = async (modulePath: string): Promise<string | undefined> => {
      try {
        return await readFile(path.join(WEBSITE_TEMPLATE, modulePath), 'utf-8');
      } catch {
        return undefined;
      }
    };
    const manifest = await readFile(path.join(WEBSITE_TEMPLATE, 'package.json.eta'), 'utf-8');
    const scripts: Record<string, string> = {};
    for (const [, name, command] of manifest.matchAll(/"([\w:-]+)":\s*"([^"\n]*)"/gu)) {
      if (name !== undefined && command !== undefined && !Object.hasOwn(scripts, name)) scripts[name] = command;
    }
    const scan = await distConsumingScripts(scripts, Object.keys(scripts), read);

    // Every script that runs a module is examined, including the `--` one; a
    // chain such as `build` runs no module and is not.
    expect(scan.examined).toEqual([
      'worker:bundle',
      'a11y',
      'performance:page-weight',
      'performance:psi',
      'seo:check',
      'mode:static',
      'mode:ssr',
    ]);
    expect(scan.consumers).toEqual(['worker:bundle', 'performance:page-weight']);
  });

  // LIMITATION, asserted as what it is (the rule reads the module a script names,
  // and only that module). `seo:check` and `a11y` both read `dist/` — through
  // `seo-validation.ts`, which reaches it through `served-pages.ts`, and
  // `server-manager.ts`, which their CLIs import — and the rule calls neither a
  // reader. Neither sits in the `quality:local` chain the caller orders, so the
  // gap reddens nothing today; this row says so.
  it('does NOT recognise seo:check or a11y, whose dist literal sits in an imported helper', async () => {
    for (const chain of [
      ['scripts/seo/seo-validation-cli.ts', 'scripts/seo/seo-validation.ts', 'scripts/served-pages.ts'],
      ['scripts/a11y/check-accessibility.ts', 'scripts/a11y/server-manager.ts'],
    ] as const) {
      const reader = chain[chain.length - 1]!;
      for (const [importer, imported] of chain.slice(0, -1).map((file, i) => [file, chain[i + 1]!] as const)) {
        const source = await readFile(path.join(WEBSITE_TEMPLATE, importer), 'utf-8');
        expect(source, `${importer} no longer imports ${imported}`).toContain(`/${path.basename(imported)}'`);
        expect(readsBuildOutput(source), importer).toBe(false);
      }
      expect(readsBuildOutput(await readFile(path.join(WEBSITE_TEMPLATE, reader), 'utf-8')), reader).toBe(true);
    }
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
