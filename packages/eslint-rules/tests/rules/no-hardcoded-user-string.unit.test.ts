/**
 * Tests for no-hardcoded-user-string.
 *
 * Imports the BUILT rule (dist/) — run `pnpm build` first (quality:local does).
 *
 * One `RuleTester` per parser, because the rule's whole reason for existing is
 * that it sees three different ASTs. A JSX-only rule would report nothing in
 * `.astro`, which is where the frontend template's copy actually lives, and
 * would still pass a suite that only ever fed it JSX.
 */

import { readFile } from 'node:fs/promises';
import path from 'node:path';

import { Eta } from 'eta';
import { Linter, RuleTester } from 'eslint';
import * as astroParser from 'astro-eslint-parser';
import * as svelteParser from 'svelte-eslint-parser';
import { describe, expect, it } from 'vitest';

import rule from '../../dist/plugin/rules/no-hardcoded-user-string.js';

const astroRuleTester = new RuleTester({
  languageOptions: {
    parser: astroParser,
    ecmaVersion: 2022,
    sourceType: 'module',
  },
});

const svelteRuleTester = new RuleTester({
  languageOptions: {
    parser: svelteParser,
    ecmaVersion: 2022,
    sourceType: 'module',
  },
});

const jsxRuleTester = new RuleTester({
  languageOptions: {
    ecmaVersion: 2022,
    sourceType: 'module',
    parserOptions: { ecmaFeatures: { jsx: true } },
  },
});

// ---------------------------------------------------------------------------
// .astro — the load-bearing dialect: the frontend template's copy lives here.
// ---------------------------------------------------------------------------

astroRuleTester.run('no-hardcoded-user-string (.astro)', rule, {
  valid: [
    // Copy already routed through a message runtime.
    { code: '<p>{m.home_intro()}</p>', filename: 'x.astro' },
    { code: '<img alt={m.logo_alt()} src="/logo.svg" />', filename: 'x.astro' },
    { code: '<h1 title={meta.title}>{meta.heading}</h1>', filename: 'x.astro' },
    // No letters — a count, a separator, a percentage.
    { code: '<span>42</span>', filename: 'x.astro' },
    { code: '<span>—</span>', filename: 'x.astro' },
    { code: '<span>100%</span>', filename: 'x.astro' },
    // Developer strings: code tokens, references, paths.
    { code: '<code>user.profile.name</code>', filename: 'x.astro' },
    { code: '<code>snake_case_key</code>', filename: 'x.astro' },
    { code: '<code>src/pages/index.astro</code>', filename: 'x.astro' },
    { code: '<a href="/en/about">https://example.com</a>', filename: 'x.astro' },
    // Attributes outside the user-facing four.
    { code: '<div class="mx-auto max-w-4xl p-8"></div>', filename: 'x.astro' },
    { code: '<div data-testid="counter value"></div>', filename: 'x.astro' },
    { code: '<a href="/en/about"></a>', filename: 'x.astro' },
    // Style and script bodies are AstroRawText, never visited.
    { code: '<style>.hero { color: red; }</style>', filename: 'x.astro' },
    { code: '<script>console.log("dev only");</script>', filename: 'x.astro' },
    // Frontmatter string literals are developer-facing.
    { code: '---\nconst greeting = "hello there";\n---\n<div></div>', filename: 'x.astro' },
  ],

  invalid: [
    {
      code: '<p>Your application is ready. Start building here.</p>',
      filename: 'x.astro',
      errors: [{ messageId: 'hardcodedText' }],
    },
    {
      // The template's own island mount. `client:visible` is a namespaced
      // attribute and is skipped; `label` is displayed by the island.
      code: '<Counter client:visible label="Count" />',
      filename: 'x.astro',
      errors: [{ messageId: 'hardcodedAttribute' }],
    },
    {
      code: '<img alt="A smiling team" src="/team.jpg" />',
      filename: 'x.astro',
      errors: [{ messageId: 'hardcodedAttribute' }],
    },
    {
      code: '<button aria-label="Increase the count">+</button>',
      filename: 'x.astro',
      errors: [{ messageId: 'hardcodedAttribute' }],
    },
    {
      code: '<input placeholder="Your email address" />',
      filename: 'x.astro',
      errors: [{ messageId: 'hardcodedAttribute' }],
    },
    {
      code: '<title>My Page Title</title>',
      filename: 'x.astro',
      errors: [{ messageId: 'hardcodedText' }],
    },
    // A single capitalized word is still copy — this is the `label="Count"` shape.
    { code: '<span>Count</span>', filename: 'x.astro', errors: [{ messageId: 'hardcodedText' }] },
    // Hyphenated words are copy, not code tokens. Treating `-` as a code
    // separator silently skipped all of these, which is the exact
    // false-negative class this rule exists to prevent.
    { code: '<span>e-mail</span>', filename: 'x.astro', errors: [{ messageId: 'hardcodedText' }] },
    { code: '<span>Wi-Fi</span>', filename: 'x.astro', errors: [{ messageId: 'hardcodedText' }] },
    { code: '<span>sign-up</span>', filename: 'x.astro', errors: [{ messageId: 'hardcodedText' }] },
    { code: '<span>opt-out</span>', filename: 'x.astro', errors: [{ messageId: 'hardcodedText' }] },
    { code: '<span>check-in</span>', filename: 'x.astro', errors: [{ messageId: 'hardcodedText' }] },
    // The accepted cost of the above: a hyphenated code token now reports. It
    // is a fixed literal, so a disable comment is stable for it.
    {
      code: '<code>submit-button</code>',
      filename: 'x.astro',
      errors: [{ messageId: 'hardcodedText' }],
    },
  ],
});

// ---------------------------------------------------------------------------
// .svelte — islands. A <style> body is a SvelteText and must not report.
// ---------------------------------------------------------------------------

svelteRuleTester.run('no-hardcoded-user-string (.svelte)', rule, {
  valid: [
    { code: '<p>{m.island_intro()}</p>', filename: 'x.svelte' },
    { code: '<img alt={altText} src="/a.png" />', filename: 'x.svelte' },
    { code: '<span>42</span>', filename: 'x.svelte' },
    { code: '<code>user.profile.name</code>', filename: 'x.svelte' },
    { code: '<a href="https://example.com">https://example.com</a>', filename: 'x.svelte' },
    { code: '<div class="flex items-center gap-2"></div>', filename: 'x.svelte' },
    { code: '<div data-testid="counter value"></div>', filename: 'x.svelte' },
    // The stylesheet body: same node type as copy, different parent.
    { code: '<style>\n  p { color: red; }\n</style>', filename: 'x.svelte' },
    // A developer string inside the instance script.
    { code: '<script>\n  const label = "dev only";\n</script>', filename: 'x.svelte' },
  ],

  invalid: [
    {
      code: '<p>A hardcoded island sentence.</p>',
      filename: 'x.svelte',
      errors: [{ messageId: 'hardcodedText' }],
    },
    {
      code: '<button aria-label="Increase the count">+</button>',
      filename: 'x.svelte',
      errors: [{ messageId: 'hardcodedAttribute' }],
    },
    {
      code: '<img alt="A smiling team" src="/team.jpg" />',
      filename: 'x.svelte',
      errors: [{ messageId: 'hardcodedAttribute' }],
    },
    {
      code: '<input placeholder="Your email address" />',
      filename: 'x.svelte',
      errors: [{ messageId: 'hardcodedAttribute' }],
    },
    // Text split around a mustache: the literal half still reports.
    {
      code: '<button>Clicks: {count}</button>',
      filename: 'x.svelte',
      errors: [{ messageId: 'hardcodedText' }],
    },
  ],
});

// ---------------------------------------------------------------------------
// .tsx — plain JSX, for React Native screens and any React island.
// ---------------------------------------------------------------------------

jsxRuleTester.run('no-hardcoded-user-string (.tsx)', rule, {
  valid: [
    { code: 'const a = <Text>{t("home.intro")}</Text>;', filename: 'x.tsx' },
    { code: 'const a = <Image alt={altText} />;', filename: 'x.tsx' },
    { code: 'const a = <Text>42</Text>;', filename: 'x.tsx' },
    { code: 'const a = <Text>user.profile.name</Text>;', filename: 'x.tsx' },
    { code: 'const a = <View testID="counter value" />;', filename: 'x.tsx' },
    { code: 'const a = <View className="flex-1 items-center" />;', filename: 'x.tsx' },
    { code: 'const message = "a developer string";', filename: 'x.tsx' },
  ],

  invalid: [
    {
      code: 'const a = <Text>Welcome to the app.</Text>;',
      filename: 'x.tsx',
      errors: [{ messageId: 'hardcodedText' }],
    },
    {
      code: 'const a = <Pressable accessibilityLabel="x" aria-label="Increase the count" />;',
      filename: 'x.tsx',
      errors: [{ messageId: 'hardcodedAttribute' }],
    },
    {
      code: 'const a = <Image alt="A smiling team" />;',
      filename: 'x.tsx',
      errors: [{ messageId: 'hardcodedAttribute' }],
    },
    {
      code: 'const a = <TextInput placeholder="Your email address" />;',
      filename: 'x.tsx',
      errors: [{ messageId: 'hardcodedAttribute' }],
    },
  ],
});

// ---------------------------------------------------------------------------
// The real template. Not a synthetic file: the copy that ships today.
// ---------------------------------------------------------------------------

const TEMPLATE_PATH = path.resolve(
  import.meta.dirname,
  '../../../../tools/create-gco-app/templates/components/frontend/src/pages/index.astro.eta',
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
  return eta.renderString(source, { componentName });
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

/** The offending text a report quotes, so assertions read as data not prose. */
const QUOTED_TEXT = /"([^"]*)"/;

function reportedTextOf(message: { messageId?: string | undefined; message: string }): {
  messageId: string | undefined;
  text: string | undefined;
} {
  return { messageId: message.messageId, text: QUOTED_TEXT.exec(message.message)?.[1] };
}

describe('no-hardcoded-user-string against the shipped frontend template', () => {
  it('reports the literals index.astro.eta carries today, and nothing else', async () => {
    const rendered = await renderTemplateFixture();

    // Sanity: the copy this test is about really is in the rendered template.
    // Without this, a template edit that removed the copy would leave the
    // assertions below passing against a file that no longer contains it.
    expect(rendered).toContain('Your application is ready. Start building here.');
    expect(rendered).toContain('label="Count"');

    expect(lintAstro(rendered).map(reportedTextOf)).toEqual([
      // The `<%= it.componentName %>` heading, which the render turns into a
      // literal. It is a real finding in a generated project, not an artifact
      // of this fixture — the page title reaches the DOM untranslated.
      { messageId: 'hardcodedText', text: 'main' },
      // The two literals the Definition of Done names.
      { messageId: 'hardcodedText', text: 'Your application is ready. Start building here.' },
      { messageId: 'hardcodedAttribute', text: 'Count' },
    ]);
  });

  /**
   * The heading is `<%= it.componentName %>`, and `create-gco-app` does not
   * validate component names at all — `addComponent` checks only for a
   * duplicate type+name, and the sole name regex in the scaffolder
   * (`VALID_DB_NAME`) governs databases. So the rendered heading is arbitrary
   * text, and whether a syntactic rule reports it is a property of the name the
   * project's owner chose. That variance cannot be removed by tuning the
   * heuristic; it is pinned here instead, so it is asserted rather than latent.
   *
   * The consequence for Phase 8: silence the heading with an expression that
   * reads the name from config, never with a disable comment. A directive on a
   * line that reports for `main` but not for `shop.io` is unused in the second
   * case, and `reportUnusedDisableDirectives` (flat-config default `warn`)
   * turns that into the warning that fails `eslint . --max-warnings 0`.
   */
  it.each([
    ['main', true],
    ['my-app', true],
    ['storefront', true],
    ['admin-portal', true],
    ['shop.io', false],
    ['2048', false],
  ])('reports the heading for component name %s: %s', async (componentName, headingReports) => {
    const messages = lintAstro(await renderTemplateFixture(componentName)).map(reportedTextOf);

    // The two literals the Definition of Done names report for every name.
    expect(messages).toEqual(
      expect.arrayContaining([
        { messageId: 'hardcodedText', text: 'Your application is ready. Start building here.' },
        { messageId: 'hardcodedAttribute', text: 'Count' },
      ]),
    );
    // The heading is the only report that varies with the name.
    expect(messages).toHaveLength(headingReports ? 3 : 2);
    expect(messages.some((message) => message.text === componentName)).toBe(headingReports);
  });
});
