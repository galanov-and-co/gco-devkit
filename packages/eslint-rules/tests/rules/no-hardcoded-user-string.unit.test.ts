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

import * as tsParser from '@typescript-eslint/parser';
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
      // React Native's own user-facing surface reports beside `aria-label` (#234 (a)).
      code: 'const a = <Pressable accessibilityLabel="x" aria-label="Increase the count" />;',
      filename: 'x.tsx',
      errors: [
        { messageId: 'hardcodedAttribute', data: { attribute: 'accessibilityLabel', text: 'x' } },
        { messageId: 'hardcodedAttribute', data: { attribute: 'aria-label', text: 'Increase the count' } },
      ],
    },
    {
      code: 'const a = <Pressable accessibilityHint="Opens the settings" />;',
      filename: 'x.tsx',
      errors: [{ messageId: 'hardcodedAttribute', data: { attribute: 'accessibilityHint', text: 'Opens the settings' } }],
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
// Astro islands: every string-literal prop of a `client:*` component.
// ---------------------------------------------------------------------------

astroRuleTester.run('no-hardcoded-user-string (client:* islands)', rule, {
  valid: [
    // Expressions, developer props, enum values and code tokens pass.
    { code: '<Greeting client:load message={m.hello()} />', filename: 'x.astro' },
    {
      code: '<Chart client:visible class="w-full" id="sales chart" data-kind="Big chart" href="/en/x" />',
      filename: 'x.astro',
    },
    { code: '<Button client:idle variant="primary" size="sm" locale="en" />', filename: 'x.astro' },
    { code: '<Map client:only="svelte" tileUrl="https://tiles.example.com" count="42" />', filename: 'x.astro' },
    // Without a `client:*` directive a component is server-rendered and a
    // non-user-facing prop is not reported.
    { code: '<Greeting message="Hello there" />', filename: 'x.astro' },
  ],
  invalid: [
    {
      code: '<Greeting client:load message="Hello there" heading="Welcome" />',
      filename: 'x.astro',
      errors: [
        { messageId: 'hardcodedIslandProp', data: { attribute: 'message', text: 'Hello there' } },
        { messageId: 'hardcodedIslandProp', data: { attribute: 'heading', text: 'Welcome' } },
      ],
    },
    // A user-facing attribute on an island reports once, as an attribute.
    {
      code: '<Counter client:visible label="Count" />',
      filename: 'x.astro',
      errors: [{ messageId: 'hardcodedAttribute', data: { attribute: 'label', text: 'Count' } }],
    },
  ],
});

// ---------------------------------------------------------------------------
// Script shapes: React Native alerts, router titles, exported copy in `.ts`.
// ---------------------------------------------------------------------------

const tsRuleTester = new RuleTester({
  languageOptions: {
    parser: tsParser,
    ecmaVersion: 2022,
    sourceType: 'module',
    parserOptions: { ecmaFeatures: { jsx: true } },
  },
});

tsRuleTester.run('no-hardcoded-user-string (scripts)', rule, {
  valid: [
    { code: "Alert.alert(t('errors.title'), t('errors.body'), [{ text: t('common.ok') }]);", filename: 'x.tsx' },
    { code: "Alert.alert(title, message, [{ text: label, style: 'cancel' }]);", filename: 'x.tsx' },
    // Not React Native's Alert.
    { code: "window.alert('Saved your changes');", filename: 'x.ts' },
    { code: "const a = <Stack.Screen options={{ title: t('home.title') }} />;", filename: 'x.tsx' },
    // A `title` outside screen options is not a router title.
    { code: "const meta = { title: 'Developer note' };", filename: 'x.ts' },
    { code: "const a = <Stack.Screen name=\"index\" options={{ headerShown: false, animation: 'fade' }} />;", filename: 'x.tsx' },
    // Exported developer strings: enum-like values, class strings, keys,
    // paths, and anything that is not exported.
    {
      code: "export const CONFIG = { mode: 'cors', method: 'GET', route: '/en/about', key: 'user.profile.name' } as const;",
      filename: 'config.ts',
    },
    { code: "export const STYLES = { card: 'flex-1 items-center bg-[#1A1A2E] px-4' };", filename: 'styles.ts' },
    { code: "const COPY = { title: 'Not exported, not reported' };", filename: 'copy.ts' },
    { code: "export const COPY = { title: t('home.title'), body: m.body() };", filename: 'copy.ts' },
    { code: 'export const LIMITS = { max: 42, label: `${count} items` };', filename: 'copy.ts' },
    { code: "export function greet() { return { title: 'Inside a function' }; }", filename: 'copy.ts' },
  ],
  invalid: [
    {
      code: "Alert.alert('Delete story?', 'This cannot be undone.', [{ text: 'Cancel', style: 'cancel' }, { text: 'Delete' }]);",
      filename: 'x.tsx',
      errors: [
        { messageId: 'hardcodedAlert', data: { method: 'alert', text: 'Delete story?' } },
        { messageId: 'hardcodedAlert', data: { method: 'alert', text: 'This cannot be undone.' } },
        { messageId: 'hardcodedAlert', data: { method: 'alert', text: 'Cancel' } },
        { messageId: 'hardcodedAlert', data: { method: 'alert', text: 'Delete' } },
      ],
    },
    {
      code: 'Alert.prompt(`Rename`, undefined);',
      filename: 'x.tsx',
      errors: [{ messageId: 'hardcodedAlert', data: { method: 'prompt', text: 'Rename' } }],
    },
    {
      code: "const a = <Stack.Screen name=\"index\" options={{ title: 'Home', headerBackTitle: 'Back' }} />;",
      filename: 'x.tsx',
      errors: [
        { messageId: 'hardcodedRouterTitle', data: { attribute: 'title', text: 'Home' } },
        { messageId: 'hardcodedRouterTitle', data: { attribute: 'headerBackTitle', text: 'Back' } },
      ],
    },
    {
      code: "const a = <Tabs screenOptions={() => ({ tabBarLabel: 'Library' })} />;",
      filename: 'x.tsx',
      errors: [{ messageId: 'hardcodedRouterTitle', data: { attribute: 'tabBarLabel', text: 'Library' } }],
    },
    {
      code: "navigation.setOptions({ headerTitle: 'Settings' });",
      filename: 'x.ts',
      errors: [{ messageId: 'hardcodedRouterTitle', data: { attribute: 'headerTitle', text: 'Settings' } }],
    },
    {
      code: "const screens = { profile: { options: { title: 'Profile' } } };",
      filename: 'x.ts',
      errors: [{ messageId: 'hardcodedRouterTitle', data: { attribute: 'title', text: 'Profile' } }],
    },
    // #234 (a): a literal seeded in a `.ts` copy module reports.
    {
      code: "export const COPY = { greeting: 'Welcome back to your library', cta: { title: 'Start' } } as const;",
      filename: 'copy.ts',
      errors: [
        { messageId: 'hardcodedExportedString', data: { text: 'Welcome back to your library' } },
        { messageId: 'hardcodedExportedString', data: { text: 'Start' } },
      ],
    },
    {
      code: "export default Object.freeze({ steps: ['Pick a story', `Read it aloud`] }) satisfies Copy;",
      filename: 'copy.ts',
      errors: [
        { messageId: 'hardcodedExportedString', data: { text: 'Pick a story' } },
        { messageId: 'hardcodedExportedString', data: { text: 'Read it aloud' } },
      ],
    },
    {
      code: "export const ITEMS = [{ label: 'Library', accessibilityHint: 'Opens your saved stories' }];",
      filename: 'items.ts',
      errors: [
        { messageId: 'hardcodedExportedString', data: { text: 'Library' } },
        { messageId: 'hardcodedExportedString', data: { text: 'Opens your saved stories' } },
      ],
    },
    // A router title inside an exported object meets both visitors and reports
    // once: the export visitor runs first, on the enclosing declaration.
    {
      code: "export const SCREEN = { options: { title: 'Profile' } };",
      filename: 'x.ts',
      errors: [{ messageId: 'hardcodedExportedString', data: { text: 'Profile' } }],
    },
  ],
});

// ---------------------------------------------------------------------------
// The real template. Not a synthetic file: the copy that ships today.
// ---------------------------------------------------------------------------

const TEMPLATE_PATH = path.resolve(
  import.meta.dirname,
  // The authored page lives under a LOCALE DIRECTORY. `prefixDefaultLocale: true`
  // puts every locale in the URL, so Astro expects the source one level down and
  // the scaffolder renders `__defaultLocale__` to the project's default locale.
  '../../../../tools/create-gco-app/templates/components/frontend/src/pages/__defaultLocale__/index.astro.eta',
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
  // `engine/template.ts`'s real context, because this package does not depend on
  // the scaffolder — and that mirror has already fallen behind once: the template
  // began reading `it.userFacingLocales` and this fixture kept passing only
  // `i18n`, so every render threw `Cannot read properties of undefined`. Nothing
  // in `pnpm -F create-gco-app quality:local` runs this file; only the recursive
  // CI `test` does. If the template starts reading another `it.*` variable, add
  // it here.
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
      '../../../../tools/create-gco-app/templates/components/frontend/src/modules/counter/components/Counter.svelte',
    );
    const reactPath = path.resolve(
      import.meta.dirname,
      '../../../../tools/create-gco-app/templates/components/frontend/src/i18n/markup-message.react.tsx',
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
