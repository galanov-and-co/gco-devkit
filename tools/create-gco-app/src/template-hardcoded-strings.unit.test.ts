/**
 * The `no-hardcoded-user-string` rule against the frontend template this package ships.
 *
 * It lives here, not in `packages/eslint-rules`, because what it reads is this package's
 * `templates/`: a template change is then gated by this package's own `pnpm test`, and
 * touches no other package. The rule's own cases, on inline fixtures, stay in
 * `packages/eslint-rules/tests/rules/no-hardcoded-user-string.unit.test.ts`.
 *
 * Imports the BUILT plugin (`@galanov-and-co/eslint-rules`' `dist/`); its `prepare` builds it.
 */

import { readFile } from 'node:fs/promises';
import path from 'node:path';

import localPlugin from '@galanov-and-co/eslint-rules';
import * as astroParser from 'astro-eslint-parser';
import { Linter } from 'eslint';
import { Eta } from 'eta';
import * as svelteParser from 'svelte-eslint-parser';
import { describe, expect, it } from 'vitest';

const exported = localPlugin.rules?.['no-hardcoded-user-string'];
if (exported === undefined) {
  throw new Error('@galanov-and-co/eslint-rules exports no `no-hardcoded-user-string` rule');
}
const rule = exported;

// ---------------------------------------------------------------------------
// The real template. Not a synthetic file: the copy that ships today.
// ---------------------------------------------------------------------------

const TEMPLATE_PATH = path.resolve(
  import.meta.dirname,
  // The authored page lives under a LOCALE DIRECTORY. `prefixDefaultLocale: true`
  // puts every locale in the URL, so Astro expects the source one level down and
  // the scaffolder renders `__defaultLocale__` to the project's default locale.
  '../templates/components/frontend/src/pages/__defaultLocale__/index.astro.eta',
);

/**
 * The scaffolder lints `index.astro`, which is the Eta render of
 * `index.astro.eta`. The raw template cannot be parsed — `<%= it.componentName %>`
 * is a syntax error to every JSX-derived parser — so the fixture is rendered
 * with the same engine and settings `create-gco-app/src/engine/template.ts`
 * uses, and what is asserted is exactly the file a generated project gets.
 */
async function renderTemplateFixture(componentName = 'main'): Promise<string> {
  const source = await readFile(TEMPLATE_PATH, 'utf-8');
  const eta = new Eta({ tags: ['<%', '%>'], varName: 'it', autoEscape: false, autoTrim: false });
  // Keep this rendering context aligned with the scaffolder: the template
  // conditionally mounts the locale switcher from the USER-FACING locale set,
  // which is the declared set minus any pseudo-locale.
  //
  // `locales` and `userFacingLocales` are derived from one array here so the two
  // cannot disagree with each other. They are still a hand-kept mirror of
  // `engine/template.ts`'s real context — and that mirror has already fallen
  // behind once: the template began reading `it.userFacingLocales` and this
  // fixture kept passing only `i18n`, so every render threw `Cannot read
  // properties of undefined`. If the template starts reading another `it.*`
  // variable, add it here.
  const locales = ['en'];
  return eta.renderString(source, {
    componentName,
    i18n: { defaultLocale: 'en', locales },
    userFacingLocales: locales.filter((tag) => !/-(?:AA|Q[M-Z]|X[A-Z]|ZZ)$/i.test(tag)),
  });
}

/** Lint a rendered `.astro` source and return its reports, in order. */
function lintAstro(source: string): Linter.LintMessage[] {
  return new Linter().verify(
    source,
    {
      // Both halves are load-bearing: without the glob the flat config does not
      // apply to a `.astro` file, and without the filename argument nothing
      // matches the glob. Either omission yields one "no matching
      // configuration" message, which reads as "nothing to report".
      files: ['**/*.astro'],
      languageOptions: { parser: astroParser, ecmaVersion: 2022, sourceType: 'module' },
      plugins: { local: { rules: { 'no-hardcoded-user-string': rule } } },
      rules: { 'local/no-hardcoded-user-string': 'error' },
    } as never,
    'index.astro',
  );
}

/** Lint a Svelte island source with the parser the scaffold's ESLint config uses. */
function lintSvelte(source: string): Linter.LintMessage[] {
  return new Linter().verify(
    source,
    {
      files: ['**/*.svelte'],
      languageOptions: { parser: svelteParser, ecmaVersion: 2022, sourceType: 'module' },
      plugins: { local: { rules: { 'no-hardcoded-user-string': rule } } },
      rules: { 'local/no-hardcoded-user-string': 'error' },
    } as never,
    'Counter.svelte',
  );
}

/** Lint JSX after removing the two TypeScript-only tokens espree cannot parse. */
function lintTsx(source: string): Linter.LintMessage[] {
  return new Linter().verify(
    source,
    {
      files: ['**/*.tsx'],
      languageOptions: {
        ecmaVersion: 2022,
        sourceType: 'module',
        parserOptions: { ecmaFeatures: { jsx: true } },
      },
      plugins: { local: { rules: { 'no-hardcoded-user-string': rule } } },
      rules: { 'local/no-hardcoded-user-string': 'error' },
    },
    'markup-message.react.tsx',
  );
}

/** The offending text a report quotes, so assertions read as data not prose. */
const QUOTED_TEXT = /"([^"]*)"/;

function reportedTextOf(message: { messageId?: string | undefined; message: string }): {
  messageId: string | undefined;
  text: string | undefined;
} {
  return { messageId: message.messageId, text: QUOTED_TEXT.exec(message.message)?.[1] };
}

describe('no-hardcoded-user-string against the shipped frontend template', () => {
  it('reports nothing: every visible string on the page is an expression', async () => {
    const rendered = await renderTemplateFixture();

    // Sanity, and the reason this test can be trusted: the page really does
    // still carry the two visible strings, and it carries them as EXPRESSIONS.
    // Without these, a template edit that deleted the copy outright would leave
    // the assertion below passing against a page with nothing to report.
    expect(rendered).toContain("{m['home.tagline']()}");
    expect(rendered).toContain('{siteName}');
    // The English literal moved to `messages/<locale>.json` and is gone from
    // the markup. A regression that inlines it again reddens here.
    expect(rendered).not.toContain('Your application is ready. Start building here.');
    // No directive silences anything — the whole point of routing the heading
    // through an expression is that none is needed. See the name matrix below.
    expect(rendered).not.toContain('eslint-disable');

    expect(lintAstro(rendered).map(reportedTextOf)).toEqual([]);
  });

  /**
   * The heading used to be `<%= it.componentName %>` — an interpolation the Eta
   * render turns into a TEXT NODE, so whether the rule reported it depended on
   * the name the project's owner chose. `create-gco-app` does not validate
   * component names at all (`addComponent` checks only for a duplicate
   * type+name; the sole name regex, `VALID_DB_NAME`, governs databases), so
   * `main` reported and `shop.io` and `2048` did not.
   *
   * That is why the answer is an expression and not an `eslint-disable`
   * comment. A directive on a line that reports for `main` but not for `2048`
   * is UNUSED for the second, and `reportUnusedDisableDirectives` (flat-config
   * default `warn`) turns an unused directive into the warning that fails
   * `eslint . --max-warnings 0` — a scaffold failing its own lint gate because
   * of its owner's choice of name.
   *
   * The matrix is kept, inverted: the name must now make NO difference. The
   * names that used to report and the names that never did are both listed, so
   * a regression in either direction reddens.
   */
  it.each([
    // Names that reported when the heading was a text node.
    ['main'],
    ['my-app'],
    ['storefront'],
    ['admin-portal'],
    // Names that did not — a dotted token, and one with no letters.
    ['shop.io'],
    ['2048'],
  ])('reports nothing for component name %s', async (componentName) => {
    const rendered = await renderTemplateFixture(componentName);

    // The name reaches the page only inside a string literal in the
    // frontmatter, never as markup text.
    expect(rendered).toContain(`'${componentName}'`);
    expect(lintAstro(rendered).map(reportedTextOf)).toEqual([]);
  });

  it('rejects literal seeds and preserves the expression boundary in the real Astro, Svelte, and JSX examples', async () => {
    const renderedAstro = await renderTemplateFixture();
    const sveltePath = path.resolve(
      import.meta.dirname,
      '../templates/components/frontend/src/modules/counter/components/Counter.svelte',
    );
    const reactPath = path.resolve(
      import.meta.dirname,
      '../templates/components/frontend/src/i18n/markup-message.react.tsx',
    );
    // The tested Svelte/JSX remain the template's real component bodies. Strip
    // only TypeScript syntax because these focused parser fixtures use espree;
    // this rule sees markup, not type annotations.
    const svelte = (await readFile(sveltePath, 'utf-8'))
      .replace("  import type { CounterProps } from '../types';\n", '')
      .replace('  let { label }: CounterProps = $props();', '  let { label } = $props();')
      .replace('  function increment(): void {', '  function increment() {');
    const jsx = (await readFile(reactPath, 'utf-8'))
      .replace("import type { ReactNode } from 'react';\n", '')
      .replace('(): ReactNode {', '() {');

    const astroLiteralReports = lintAstro(
      renderedAstro.replace("{m['home.tagline']()}", 'New Astro copy'),
    );
    const svelteLiteralReports = lintSvelte(
      svelte.replace("{label ?? m['home.counterLabel']()}", 'New Svelte copy'),
    );
    const jsxLiteralReports = lintTsx(`${jsx}\nconst seed = <span>New JSX copy</span>;`);
    for (const reports of [astroLiteralReports, svelteLiteralReports, jsxLiteralReports]) {
      expect(reports).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ ruleId: 'local/no-hardcoded-user-string' }),
        ]),
      );
    }

    // The expression forms are the documented deliberate boundary. Include
    // both text children and user-facing attributes in each parser dialect.
    expect(
      lintAstro(
        renderedAstro
          .replace("{m['home.tagline']()}", "{'New Astro copy'}")
          .concat("\n<input placeholder={'Search'} />"),
      ),
    ).toEqual([]);
    expect(
      lintSvelte(
        svelte
          .replace("{label ?? m['home.counterLabel']()}", "{'New Svelte copy'}")
          .concat("\n<input placeholder={'Search'} />"),
      ),
    ).toEqual([]);
    expect(
      lintTsx(`${jsx}\nconst seed = <><span>{'New JSX copy'}</span><input placeholder={'Search'} /></>;`),
    ).toEqual([]);
  });
});
