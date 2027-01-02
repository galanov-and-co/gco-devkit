/**
 * The `no-hardcoded-user-string` rule against the website template this package ships.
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
import { parser as tsParser } from 'typescript-eslint';
import { describe, expect, it } from 'vitest';

const exported = localPlugin.rules?.['no-hardcoded-user-string'];
if (exported === undefined) {
  throw new Error('@galanov-and-co/eslint-rules exports no `no-hardcoded-user-string` rule');
}
const rule = exported;

// ---------------------------------------------------------------------------
// The real template. Not a synthetic file: the copy that ships today.
// ---------------------------------------------------------------------------

const COMPONENTS = path.resolve(import.meta.dirname, '../templates/components');

/**
 * Every `.astro` file a website shows text from: the page, the layout every page renders inside, and the UI library's
 * language picker and offer. `[locale]` is a dynamic route: `getStaticPaths`
 * serves one page per declared locale from one source.
 */
const SHIPPED_ASTRO = [
  'website/src/pages/[locale]/index.astro',
  'website/src/layouts/BaseLayout.astro',
  'ui-library/src/components/language-picker/LanguagePicker.astro',
  'ui-library/src/components/language-offer/LanguageOffer.astro',
] as const;

/**
 * The files are plain `.astro`, not `.eta`, and `create-gco-app/src/engine/template.ts` renders only `.eta`
 * files, copying the rest byte for byte. So the file read here is exactly the file a generated project gets,
 * with no render step to mirror.
 */
function readShipped(file: (typeof SHIPPED_ASTRO)[number]): Promise<string> {
  return readFile(path.join(COMPONENTS, file), 'utf-8');
}

/** Lint an `.astro` source and return its reports, in order. */
function lintAstro(source: string, filename = 'index.astro'): Linter.LintMessage[] {
  return new Linter().verify(
    source,
    {
      // Both halves are load-bearing: without the glob the flat config does not
      // apply to a `.astro` file, and without the filename argument nothing
      // matches the glob. Either omission yields one "no matching
      // configuration" message, which reads as "nothing to report".
      files: ['**/*.astro'],
      languageOptions: {
        parser: astroParser,
        ecmaVersion: 2022,
        sourceType: 'module',
        // The frontmatter parser the scaffold's `eslint-plugin-astro` config picks. The pages end their
        // frontmatter with a top-level `return` (Astro allows it), which espree rejects outright.
        parserOptions: { parser: tsParser },
      },
      plugins: { local: { rules: { 'no-hardcoded-user-string': rule } } },
      rules: { 'local/no-hardcoded-user-string': 'error' },
    } as never,
    filename,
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

describe('no-hardcoded-user-string against the shipped website template', () => {
  it('reports nothing on the home page: every visible string is an expression', async () => {
    const page = await readShipped('website/src/pages/[locale]/index.astro');

    // Sanity, and the reason this test can be trusted: the page really does
    // still carry the two visible strings, and it carries them as EXPRESSIONS.
    // Without these, a template edit that deleted the copy outright would leave
    // the assertion below passing against a page with nothing to report.
    expect(page).toContain("{t('web.home.tagline')}");
    expect(page).toContain('{siteName}');
    // The English literal lives in the catalog and is gone from the markup.
    // A regression that inlines it again reddens here.
    expect(page).not.toContain('Your application is ready. Start building here.');
    // No directive silences anything.
    expect(page).not.toContain('eslint-disable');

    expect(lintAstro(page).map(reportedTextOf)).toEqual([]);
  });

  it('reports nothing on the language picker: its label, search, empty status and every name are expressions', async () => {
    const picker = await readShipped('ui-library/src/components/language-picker/LanguagePicker.astro');

    expect(picker).toContain('{label}');
    expect(picker).toContain('label={searchLabel}');
    expect(picker).toContain('{emptyText}');
    expect(picker).toContain('{own}');
    expect(picker).toContain('{name}');
    expect(picker).not.toContain('eslint-disable');

    expect(lintAstro(picker, 'LanguagePicker.astro').map(reportedTextOf)).toEqual([]);
  });

  it('reports nothing on the suggestion line: its texts are expressions in SSR mode, and the script fills them in static mode', async () => {
    const offer = await readShipped('ui-library/src/components/language-offer/LanguageOffer.astro');

    expect(offer).toContain('data-lang-offer-line');
    expect(offer).not.toContain('eslint-disable');

    expect(lintAstro(offer, 'LanguageOffer.astro').map(reportedTextOf)).toEqual([]);
  });

  it('reports nothing on the layout: the texts of the notice and the picker are expressions, and no languages page is linked', async () => {
    const layout = await readShipped('website/src/layouts/BaseLayout.astro');

    expect(layout).toContain("{t('web.notice.machineTranslation')}");
    expect(layout).toContain("label={t('web.picker.label')}");
    expect(layout).toContain("searchLabel={t('web.picker.search')}");
    expect(layout).toContain("emptyText={t('web.picker.empty')}");
    expect(layout).not.toContain('/languages/');
    expect(layout).not.toContain('eslint-disable');

    expect(lintAstro(layout, 'BaseLayout.astro').map(reportedTextOf)).toEqual([]);
  });

  /**
   * The heading was once `<%= it.componentName %>`, an Eta interpolation the render turned into a TEXT
   * NODE, so whether the rule reported depended on the name the project's owner chose (`main` did,
   * `shop.io` and `2048` did not). A matrix of names guarded that. The heading is now `{siteName}`, read
   * from `package.json` at build time, and no shipped `.astro` file is an Eta template, so no name the
   * owner chooses reaches the source the rule sees. What still holds, and is asserted: no shipped file
   * carries an Eta tag.
   */
  it('no component name can change what the rule sees: the shipped files are not Eta templates', async () => {
    for (const file of SHIPPED_ASTRO) {
      expect(await readShipped(file), file).not.toContain('<%');
    }
  });

  /**
   * The template ships no Svelte island. That dialect stays covered by the `.svelte` RuleTester suite of
   * `packages/eslint-rules`; no fixture is invented here for a file that ships nowhere.
   */
  it('rejects a literal seed and preserves the expression boundary in the real Astro page', async () => {
    const page = await readShipped('website/src/pages/[locale]/index.astro');

    expect(lintAstro(page.replace("{t('web.home.tagline')}", 'New Astro copy'))).toEqual(
      expect.arrayContaining([expect.objectContaining({ ruleId: 'local/no-hardcoded-user-string' })]),
    );

    // The expression forms are the documented deliberate boundary: a text child
    // and a user-facing attribute.
    expect(
      lintAstro(
        page
          .replace("{t('web.home.tagline')}", "{'New Astro copy'}")
          .concat("\n<input placeholder={'Search'} />"),
      ),
    ).toEqual([]);
  });
});
