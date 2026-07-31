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
    { code: '<code>submit-button</code>', filename: 'x.astro' },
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
    { code: '<code>submit-button</code>', filename: 'x.svelte' },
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
    { code: 'const a = <Text>submit-button</Text>;', filename: 'x.tsx' },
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
async function renderTemplateFixture(): Promise<string> {
  const source = await readFile(TEMPLATE_PATH, 'utf-8');
  const eta = new Eta({ tags: ['<%', '%>'], varName: 'it', autoEscape: false, autoTrim: false });
  return eta.renderString(source, { componentName: 'main' });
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

    const linter = new Linter();
    const messages = linter.verify(
      rendered,
      {
        // Both halves are load-bearing: without the glob the flat config does
        // not apply to a `.astro` file, and without the filename argument
        // nothing matches the glob. Either omission yields one "no matching
        // configuration" message, which reads as "nothing to report".
        files: ['**/*.astro'],
        languageOptions: { parser: astroParser, ecmaVersion: 2022, sourceType: 'module' },
        plugins: { local: { rules: { 'no-hardcoded-user-string': rule } } },
        rules: { 'local/no-hardcoded-user-string': 'error' },
      } as never,
      'index.astro',
    );

    expect(messages.map(reportedTextOf)).toEqual([
      // The `<%= it.componentName %>` heading, which the render turns into a
      // literal. It is a real finding in a generated project, not an artifact
      // of this fixture — the page title reaches the DOM untranslated.
      { messageId: 'hardcodedText', text: 'main' },
      // The two literals the Definition of Done names.
      { messageId: 'hardcodedText', text: 'Your application is ready. Start building here.' },
      { messageId: 'hardcodedAttribute', text: 'Count' },
    ]);
  });
});
