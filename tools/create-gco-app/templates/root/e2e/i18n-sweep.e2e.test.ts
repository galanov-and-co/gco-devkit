import {
  getLanguage,
  getPseudoLocale,
  PROBED,
  PSEUDO_LOCALES,
} from '@galanov-and-co/i18n/registry';
import type { Engine } from '@galanov-and-co/i18n/registry';
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

import {
  englishOutsidePseudo,
  FRONTEND_MODE_FILE,
  leakedMessages,
  messagePatterns,
  servesPseudoLocales,
  sweptPages,
  uncovered,
  withoutPseudoRuns,
} from './helpers/i18n-sweep-coverage.js';
import type { Locus } from './helpers/i18n-sweep-coverage.js';
import { pageJson, readJson, REPO_ROOT, websiteURL, WEBSITES } from './helpers/websites.js';
import type { Website } from './helpers/websites.js';

/**
 * The pseudo-locale sweeps and the browser's `Intl` capability probe, over every website the
 * project declares in `.gco.spec.json`, against the running stack.
 *
 * A website in SSR mode serves no pseudo-locale, in any environment, so the sweeps are not registered for it.
 * In their place each of its routes must answer 404 in each pseudo-locale, so a change that starts serving one
 * turns the run red. The mode is read from the line `pnpm mode:static` / `pnpm mode:ssr` write
 * (`servesPseudoLocales`).
 *
 * `en-XA`: every route under each website's `src/pages/[locale]/` is visited in `en-XA`. Every
 * island on the page (`client:only` included) must hydrate, and each control inside an island
 * (button, tab, summary) is clicked once. Before and after the clicks the page must show
 * pseudo-localized text and no word of an English message the website's pages show (every namespace
 * but the app's, `APP_NAMESPACES`) outside a pseudo-localized run,
 * and must not throw. `<html lang>` is `en-XA`. The words are looked for in every text the page
 * holds, shown or not, outside an element whose own `lang` differs from the page's (`readCopy`).
 * Inside such an element no text node may be, whole, the text of an English message the website's
 * pages show, every namespace but the app's (`APP_NAMESPACES`) and the language names (`LANGUAGE_NAMES`): copy
 * leaked under a wrong `lang` is one (`leakedMessages`; a message with a tag is not recognised). Content in its own language is
 * reported only where a text node of it is a message's whole text: a word inline markup sets apart
 * that is a message, or a line that begins and ends with the fixed text of a message with a value.
 * Language tags are compared without regard to case.
 *
 * Coverage, on both pseudo-locales: every string a reader or a crawler gets
 * must be pseudo-localized, so once every pseudo-localized run is removed no letter is left. It reads
 * the body's text, the user-facing attributes (`alt`, `aria-label`, `label`, `placeholder`,
 * `title`), `<title>`, the `content` of every copy-bearing `<meta>`, and the string leaves of the
 * JSON-LD. A `<meta>` in neither list below is reported, so a new metadata surface cannot go
 * unread. Hidden elements are not read, nor is text inside an element whose own `lang` differs from
 * the page's (a language name in its own language), nor the site name.
 * A `<meta>` or JSON-LD value that is exactly an unreplaced `__PLACEHOLDER_*__` token is not reported:
 * `gco-doctor` reports it (`helpers/i18n-sweep-coverage.ts`).
 *
 * `ar-XB`: the same routes in `ar-XB`. `<html>` carries `lang="ar-XB"` and `dir="rtl"`; every
 * rendered element resolves to `direction: rtl` unless it, or an ancestor below `<html>`, sets
 * its own `dir` (a language name in its own script and direction); the page does not scroll
 * horizontally; English appears only inside a pseudo-localized message: its sentinel and the
 * right-to-left marks around it, which bound every literal run the transform overrode on its own
 * (`helpers/i18n-sweep-coverage.ts`).
 *
 * The site name is configuration, not a message, so it is not pseudo-localized; nor is each language's own name in
 * the header's language picker, written in that language under its own `lang`.
 *
 * Counts are printed and asserted: a sweep that found no route, or no pseudo-localized text, has
 * tested nothing. A website `.gco.spec.json` lists with no page under `src/pages/[locale]/` fails the file before a
 * test runs (`sweptPages`). A page without islands is reported as such: a fresh scaffold has none.
 *
 * Engine data probe: the browser's verdict on every set of every language the product ships must
 * agree with the committed registry `capabilities` for this engine, so a browser upgrade that adds
 * or drops data turns this red. A set is usable as the registry judges it, on three conditions.
 * The engine claims the language for the set's constructor
 * (`supportedLocalesOf`, `lookup`). It prints the same for the set under two default locales, since
 * an engine formats what it has no data for with its default locale, which follows the host. And
 * its output, digits included, equals Node's own ICU, which the registry measured as CLDR 48's
 * output; only where the registry measured Node as usable is Node a reference. The two default
 * locales are browser contexts of the test's own, so the host's locale decides nothing. The
 * collator is not probed: ordering needs CLDR's exemplar strings, which the project does not carry.
 */

const PAGE_EXTENSIONS = /\.(astro|md|mdx|html)$/;

/** Every static localized route of a website, relative to `/<locale>/`: `''` for `index.astro`, `about/` for `about.astro`. */
function routes(website: Website): string[] {
  const root = path.join(REPO_ROOT, website.dir, 'src', 'pages', '[locale]');
  if (!existsSync(root)) return [];
  const walk = (dir: string): string[] =>
    readdirSync(dir).flatMap((name) => {
      const full = path.join(dir, name);
      if (statSync(full).isDirectory()) return name.includes('[') ? [] : walk(full);
      if (!PAGE_EXTENSIONS.test(name) || /^[_[]/.test(name)) return [];
      const route = path
        .relative(root, full)
        .replace(PAGE_EXTENSIONS, '')
        .replace(/(^|\/)index$/, '');
      return [route === '' ? '' : `${route}/`];
    });
  return walk(root).sort();
}

/** Every string leaf of a compiled message: arguments contribute their branches, never their names. */
function literals(node: unknown): string[] {
  if (typeof node === 'string') return [node];
  if (Array.isArray(node)) {
    const [name, type] = node as unknown[];
    if (typeof name === 'string' && (node.length === 1 || typeof type === 'number')) {
      // A format argument's third element is `Intl` options, not text.
      return typeof type === 'number' && type >= 4 ? [] : node.slice(2).flatMap(literals);
    }
    return node.flatMap(literals);
  }
  if (node !== null && typeof node === 'object') return Object.values(node).flatMap(literals);
  return [];
}

/**
 * The key prefixes of the mobile app's messages. The repository has one catalog, so the catalog a website
 * serves holds them too, and no page of a website shows them.
 */
const APP_NAMESPACES: readonly string[] = ['app.', 'native.'];

/**
 * The words of four letters or more in a website's own messages: every key of the compiled English catalog
 * but the app's, so a namespace added later is read unless it is named above. No page of the website shows
 * the app's messages, so their words are not the website's copy.
 */
function siteWords(catalog: Readonly<Record<string, unknown>>): string[] {
  return [
    ...new Set(
      Object.entries(catalog)
        .filter(([key]) => !APP_NAMESPACES.some((prefix) => key.startsWith(prefix)))
        .flatMap(([, message]) => literals(message))
        .flatMap((text) => text.match(/\p{L}{4,}/gu) ?? []),
    ),
  ];
}

/** The words of four letters or more in the English messages the website's pages can show; the page is on it. */
async function englishWords(page: Page, website: Website): Promise<string[]> {
  return siteWords(await pageJson<Record<string, unknown>>(page, `${website.base}_i18n/en.json`));
}

// Control: a word of a website's message is read, and a word only the app's messages hold is not.
test('the sweep reads the words of the site\u2019s messages and not the app\u2019s', () => {
  const catalog = {
    'web.picker.label': 'Language',
    'app.home.title': 'Welcome',
    'native.ios.NSPhotoLibraryUsageDescription': 'The app reads the photos you choose.',
  };
  expect(siteWords(catalog)).toEqual(['Language']);
  expect(englishOutsidePseudo('Welcome', siteWords(catalog))).toEqual([]);
  expect(englishOutsidePseudo('Language', siteWords(catalog))).toEqual(['Language']);
});

/** The user-facing attributes (portfolio/rules/i18n.md §2), as `local/no-hardcoded-user-string` reads them. */
const USER_FACING_ATTRIBUTES = ['alt', 'aria-label', 'label', 'placeholder', 'title'];

/** `<meta>` whose `content` is prose a reader sees, keyed by `name`, `property` or `itemprop`. */
const COPY_BEARING_META = [
  'description',
  'author',
  'apple-mobile-web-app-title',
  'og:title',
  'og:description',
  'og:site_name',
  'og:image:alt',
  'twitter:title',
  'twitter:description',
  'twitter:image:alt',
];

/** `<meta>` whose `content` is a machine value: a URL, a tag, a dimension, a directive. */
const NON_COPY_META = [
  'viewport',
  'generator',
  'robots',
  'theme-color',
  'og:type',
  'og:url',
  'og:image',
  'og:image:url',
  'og:image:width',
  'og:image:height',
  'og:locale',
  'og:locale:alternate',
  'twitter:card',
  'twitter:image',
  'twitter:site',
  'twitter:creator',
];

/** JSON-LD keys whose string value is not copy, besides `@` keywords and absolute URLs. */
const NON_COPY_JSON_LD_KEYS = ['inLanguage'];

interface Surfaces {
  readonly loci: Locus[];
  /** Every `<meta content>` in neither list, by its key. */
  readonly unclassified: string[];
}

/** Every string on the page a reader or a crawler gets. Self-contained: it runs in the page. */
function readSurfaces(lists: {
  attributes: string[];
  copyMeta: string[];
  nonCopyMeta: string[];
  nonCopyLdKeys: string[];
}): Surfaces {
  const loci: Locus[] = [];
  const unclassified: string[] = [];
  const pageLang = document.documentElement.lang.toLowerCase();
  const skipped = (element: Element): boolean =>
    element.closest('[hidden], [aria-hidden="true"]') !== null ||
    (element.closest('[lang]')?.getAttribute('lang') ?? pageLang).toLowerCase() !== pageLang;
  const push = (kind: Locus['kind'], where: string, value: string): void => {
    if (value.trim() !== '') loci.push({ kind, where, value });
  };

  push('title', 'title', document.title);
  for (const meta of Array.from(document.querySelectorAll('meta[content]'))) {
    const key = ['name', 'property', 'itemprop']
      .map((attribute) => meta.getAttribute(attribute) ?? '')
      .find((value) => value !== '');
    if (key === undefined) {
      if ((meta.getAttribute('http-equiv') ?? '') === '') unclassified.push('(no key)');
      continue;
    }
    if (lists.copyMeta.includes(key))
      push('meta', `meta ${key}`, meta.getAttribute('content') ?? '');
    else if (!lists.nonCopyMeta.includes(key)) unclassified.push(key);
  }
  const leaves = (value: unknown, pointer: string, key: string): void => {
    if (typeof value === 'string') {
      if (key.startsWith('@') || lists.nonCopyLdKeys.includes(key)) return;
      if (/^[a-z][a-z0-9+.-]*:\S/i.test(value.trim())) return;
      push('json-ld', `json-ld ${pointer}`, value);
    } else if (Array.isArray(value)) {
      value.forEach((item, index) => {
        leaves(item, `${pointer}[${String(index)}]`, key);
      });
    } else if (value !== null && typeof value === 'object') {
      for (const [child, item] of Object.entries(value)) leaves(item, `${pointer}.${child}`, child);
    }
  };
  for (const script of Array.from(
    document.querySelectorAll('script[type="application/ld+json"]'),
  )) {
    leaves(JSON.parse(script.textContent ?? 'null'), '$', '');
  }
  for (const element of Array.from(document.querySelectorAll('*'))) {
    if (skipped(element)) continue;
    const tag = element.tagName.toLowerCase();
    for (const attribute of lists.attributes) {
      const value = element.getAttribute(attribute);
      if (value !== null) push('attribute', `${tag}[${attribute}]`, value);
    }
    if (
      !document.body.contains(element) ||
      ['script', 'style', 'template', 'noscript'].includes(tag)
    )
      continue;
    for (const child of Array.from(element.childNodes)) {
      if (child.nodeType === Node.TEXT_NODE) push('text', tag, child.textContent ?? '');
    }
  }
  return { loci, unclassified };
}

const SURFACE_LISTS = {
  attributes: USER_FACING_ATTRIBUTES,
  copyMeta: COPY_BEARING_META,
  nonCopyMeta: NON_COPY_META,
  nonCopyLdKeys: NON_COPY_JSON_LD_KEYS,
};

/**
 * The page's text as the English-word checks read it, from every text node of the body, displayed
 * or not, but those inside `script`, `style`, `template` or `noscript`. `copy` joins the nodes
 * outside any element whose own `lang` differs from the page's; `foreign` lists the nodes inside
 * one (content in its own language, which is not pseudo-localized). It reads the document rather
 * than what is rendered, so text a page holds but shows only in some states or after some
 * interaction is judged on every run. Self-contained: it runs in the page.
 */
function readCopy(): { copy: string; foreign: string[] } {
  const pageLang = document.documentElement.lang.toLowerCase();
  const copy: string[] = [];
  const foreign: string[] = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    const parent = node.parentElement;
    if (parent === null) continue;
    if (parent.closest('script, style, template, noscript') !== null) continue;
    const own =
      (parent.closest('[lang]')?.getAttribute('lang') ?? pageLang).toLowerCase() === pageLang;
    (own ? copy : foreign).push(node.textContent ?? '');
  }
  return { copy: copy.join('\n'), foreign };
}

/**
 * The key prefix of the language names the build writes for the picker. English's own name, under `lang="en"` on
 * every page, is the English catalog's `language.en`: content in its own language, not a leaked message.
 */
const LANGUAGE_NAMES = 'language.';

/**
 * The English messages the website's pages show, every namespace but the app's (`APP_NAMESPACES`) and the language
 * names (`LANGUAGE_NAMES`), each as the patterns a whole text node must match (`messagePatterns`). The page is on
 * the website.
 */
async function sourceMessages(page: Page, website: Website): Promise<RegExp[]> {
  const catalog = await pageJson<Record<string, unknown>>(page, `${website.base}_i18n/en.json`);
  return messagePatterns(
    Object.fromEntries(
      Object.entries(catalog).filter(
        ([key]) =>
          !key.startsWith(LANGUAGE_NAMES) &&
          !APP_NAMESPACES.some((prefix) => key.startsWith(prefix)),
      ),
    ),
  );
}

// Control: the English-word check reads text that is not shown and skips text in another language,
// a language tag differing only in case is the page's own, and a catalog message under another
// language is reported where content in it is not.
test('the copy the sweep reads holds hidden text and no text of another language', async ({
  page,
}) => {
  await page.setContent(
    '<html lang="en-XA"><body><p lang="en">Marked</p><p style="display:none">Styled</p>' +
      '<p hidden>Hidden</p><p>Shown</p><p lang="en-xa">Cased</p><div lang="en"><a> Open the  door </a>' +
      '<p>They open the door to the garden.</p></div></body></html>',
  );
  const words = ['Marked', 'Styled', 'Hidden', 'Shown', 'Cased'];
  const { copy, foreign } = await page.evaluate(readCopy);
  expect(englishOutsidePseudo(copy, words)).toEqual(['Styled', 'Hidden', 'Shown', 'Cased']);
  const { loci } = await page.evaluate(readSurfaces, SURFACE_LISTS);
  expect(loci.filter(({ kind }) => kind === 'text').map(({ value }) => value)).toEqual([
    'Styled',
    'Shown',
    'Cased',
  ]);
  expect(leakedMessages(foreign, messagePatterns({ 'web.door': 'Open the door' }))).toEqual([
    'Open the door',
  ]);
});

interface Visit {
  readonly islands: number;
  readonly hydrated: number;
  readonly clicked: number;
  readonly pseudoRuns: number;
  /** What the page carried on load and after each click. */
  readonly surfaces: Surfaces[];
}

/** Hydrate every island, click each control inside one, and return what the page showed. */
async function exercise(page: Page): Promise<Visit & { texts: string[]; foreign: string[] }> {
  const islands = page.locator('astro-island');
  const count = await islands.count();
  // Astro removes `ssr` from an island once it has hydrated; a `client:only` one renders nothing before.
  await expect(page.locator('astro-island[ssr]')).toHaveCount(0);
  const copies = [await page.evaluate(readCopy)];
  const surfaces = [await page.evaluate(readSurfaces, SURFACE_LISTS)];
  let clicked = 0;
  const controls = page.locator(
    'astro-island button:not([disabled]), astro-island [role="button"], astro-island [role="tab"], astro-island summary',
  );
  for (let i = 0; i < (await controls.count()); i += 1) {
    const control = controls.nth(i);
    if (!(await control.isVisible())) continue;
    await control.click();
    clicked += 1;
    copies.push(await page.evaluate(readCopy));
    surfaces.push(await page.evaluate(readSurfaces, SURFACE_LISTS));
  }
  const texts = copies.map(({ copy }) => copy);
  const { runs: pseudoRuns } = withoutPseudoRuns(texts.join('\n'));
  return {
    islands: count,
    hydrated: count - (await page.locator('astro-island[ssr]').count()),
    clicked,
    pseudoRuns,
    surfaces,
    texts,
    foreign: copies.flatMap(({ foreign }) => foreign),
  };
}

/** Assert every surface pseudo-localized, and that each kind the scaffold always has was read. */
function expectCovered(visit: Visit, website: Website, label: string): void {
  const loci = visit.surfaces.flatMap((surface) => surface.loci);
  const kinds = Object.fromEntries(
    (['text', 'attribute', 'title', 'meta', 'json-ld'] as const).map((kind) => [
      kind,
      loci.filter((locus) => locus.kind === kind).length,
    ]),
  );
  console.log(`i18n-sweep coverage ${label}: loci read ${JSON.stringify(kinds)}`);
  for (const kind of ['text', 'title', 'meta', 'json-ld']) {
    expect(kinds[kind], `no ${kind} read on ${label}`).toBeGreaterThan(0);
  }
  expect(
    [...new Set(visit.surfaces.flatMap((surface) => surface.unclassified))],
    '<meta> in neither COPY_BEARING_META nor NON_COPY_META',
  ).toEqual([]);
  expect([...new Set(uncovered(loci, website.siteName))], 'copy not pseudo-localized').toEqual([]);
}

/** Every page the sweep visits; a website the manifest lists with no page fails the file (`sweptPages`). */
const PAGES = sweptPages(WEBSITES, routes);

for (const website of WEBSITES) {
  const found = PAGES.filter((page) => page.website === website).map((page) => page.route);
  const served = servesPseudoLocales(
    readFileSync(path.join(REPO_ROOT, website.dir, FRONTEND_MODE_FILE), 'utf8'),
  );

  if (!served) {
    test.describe(`${website.name}: SSR mode serves no pseudo-locale`, () => {
      console.log(`i18n-sweep ${website.name}: SSR mode, routes ${JSON.stringify(found)}`);
      for (const { code } of PSEUDO_LOCALES) {
        for (const route of found) {
          test(`${code} ${website.base}${code}/${route} answers 404`, async ({ page }) => {
            const response = await page.goto(websiteURL(website, `${code}/${route}`));
            expect(response?.status()).toBe(404);
          });
        }
      }
    });
    continue;
  }

  test.describe(`${website.name}: pseudo-locale sweep`, () => {
    console.log(`i18n-sweep ${website.name}: routes ${JSON.stringify(found)}`);

    for (const route of found) {
      test(`en-XA ${website.base}en-XA/${route} shows only pseudo-localized copy`, async ({
        page,
      }) => {
        const errors: string[] = [];
        page.on('pageerror', (error) => errors.push(error.message));
        const response = await page.goto(websiteURL(website, `en-XA/${route}`));
        expect(response?.status()).toBe(200);
        await expect(page.locator('html')).toHaveAttribute('lang', 'en-XA');
        const words = await englishWords(page, website);
        expect(words.length, 'no English words read from the catalog').toBeGreaterThan(0);
        const messages = await sourceMessages(page, website);
        const visit = await exercise(page);
        console.log(
          `i18n-sweep en-XA ${website.base}en-XA/${route}: islands ${visit.islands} (hydrated ${visit.hydrated}), ` +
            `controls clicked ${visit.clicked}, pseudo-localized runs ${visit.pseudoRuns}`,
        );

        expect(visit.hydrated).toBe(visit.islands);
        expect(visit.pseudoRuns, 'no pseudo-localized text on the page').toBeGreaterThan(0);
        expect(visit.texts.flatMap((text) => englishOutsidePseudo(text, words))).toEqual([]);
        expect(
          leakedMessages(visit.foreign, messages),
          'catalog copy under another language\u2019s lang',
        ).toEqual([]);
        expectCovered(visit, website, `en-XA ${website.base}en-XA/${route}`);
        expect(errors).toEqual([]);
      });

      test(`ar-XB ${website.base}ar-XB/${route} is right to left throughout`, async ({ page }) => {
        const errors: string[] = [];
        page.on('pageerror', (error) => errors.push(error.message));
        const response = await page.goto(websiteURL(website, `ar-XB/${route}`));
        expect(response?.status()).toBe(200);
        await expect(page.locator('html')).toHaveAttribute('lang', 'ar-XB');
        await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
        const words = await englishWords(page, website);
        const messages = await sourceMessages(page, website);
        const visit = await exercise(page);

        const layout = await page.evaluate(() => {
          const ltr: string[] = [];
          let measured = 0;
          for (const element of Array.from(document.body.querySelectorAll('*'))) {
            if (['SCRIPT', 'STYLE', 'TEMPLATE', 'NOSCRIPT'].includes(element.tagName)) continue;
            if (element.closest('body [dir]') !== null) continue;
            const rect = element.getBoundingClientRect();
            if (rect.width === 0 && rect.height === 0) continue;
            measured += 1;
            if (getComputedStyle(element).direction !== 'rtl')
              ltr.push(element.outerHTML.slice(0, 80));
          }
          const root = document.scrollingElement ?? document.documentElement;
          return { ltr, measured, scrollWidth: root.scrollWidth, clientWidth: root.clientWidth };
        });
        console.log(
          `i18n-sweep ar-XB ${website.base}ar-XB/${route}: ${layout.measured} element(s) measured, ` +
            `islands ${visit.islands}, controls clicked ${visit.clicked}, pseudo-localized runs ${visit.pseudoRuns}`,
        );

        expect(layout.measured, 'measured no element').toBeGreaterThan(0);
        expect(visit.pseudoRuns, 'no pseudo-localized text on the page').toBeGreaterThan(0);
        expect(layout.ltr, 'elements laid out left to right on an ar-XB page').toEqual([]);
        expect(layout.scrollWidth).toBeLessThanOrEqual(layout.clientWidth + 1);
        expect(visit.hydrated).toBe(visit.islands);
        expect(visit.texts.flatMap((text) => englishOutsidePseudo(text, words))).toEqual([]);
        expect(
          leakedMessages(visit.foreign, messages),
          'catalog copy under another language\u2019s lang',
        ).toEqual([]);
        expectCovered(visit, website, `ar-XB ${website.base}ar-XB/${route}`);
        expect(errors).toEqual([]);
      });
    }
  });
}

const SETS = ['plural', 'number', 'date', 'relativeTime', 'list'] as const;

interface SetProbe {
  /** Whether the engine claims the language for the set's constructor. */
  readonly claimed: boolean;
  /** The output compared with Node's. */
  readonly out: string;
  /** All the set printed, `out` included: compared between two default locales, never with Node. */
  readonly host: string;
}

interface Probe {
  /** The engine's default locale during the run. */
  readonly defaultLocale: string;
  readonly languages: Record<string, Record<(typeof SETS)[number], SetProbe>>;
}

interface ProbeInput {
  readonly tags: readonly string[];
  readonly samples: readonly number[];
  readonly day: number;
}

/**
 * The engine data probe: per language and set the engine's claim, its formatted output and further output
 * of the same constructor, which shows a set that follows the default locale where the first
 * output happens not to. Self-contained, so it runs in Node and in the page.
 */
function probeAll(input: ProbeInput): Probe {
  // The engine's own constructors are the subject here, not a way to format text.
  const I = globalThis.Intl;
  const day = new Date(input.day);
  const set = (
    api: { supportedLocalesOf: (tags: string[], options: { localeMatcher: 'lookup' }) => string[] },
    tag: string,
    out: string,
    more: (() => string)[],
  ): SetProbe => ({
    claimed: api.supportedLocalesOf([tag], { localeMatcher: 'lookup' }).length > 0,
    out,
    host: [
      out,
      ...more.map((print) => {
        // An engine without the option throws under every default locale alike.
        try {
          return print();
        } catch {
          return '(threw)';
        }
      }),
    ].join('\u0001'),
  });
  const languages: Probe['languages'] = {};
  for (const tag of input.tags) {
    const number = (options?: Intl.NumberFormatOptions, value = 1234.5): string =>
      new I.NumberFormat(tag, options).format(value);
    const date = (options: Intl.DateTimeFormatOptions): string =>
      new I.DateTimeFormat(tag, { timeZone: 'UTC', calendar: 'gregory', ...options }).format(day);
    const relative = (options?: Intl.RelativeTimeFormatOptions, value = 3): string =>
      new I.RelativeTimeFormat(tag, options).format(value, 'day');
    const list = (items: string[], options?: Intl.ListFormatOptions): string =>
      new I.ListFormat(tag, options).format(items);
    const select = (options?: Intl.PluralRulesOptions, values = input.samples): string =>
      values.map((n) => new I.PluralRules(tag, options).select(n)).join(' ');
    languages[tag] = {
      plural: set(I.PluralRules, tag, select(), [
        () => [...new I.PluralRules(tag).resolvedOptions().pluralCategories].sort().join(' '),
        () => select({ type: 'ordinal' }, [1, 2, 3, 4, 11, 21]),
      ]),
      number: set(I.NumberFormat, tag, number(undefined, 1234567.891), [
        () => number({ style: 'currency', currency: 'USD' }),
        () => number({ style: 'currency', currency: 'EUR' }),
        () => number({ style: 'percent' }, 0.256),
        () => number({ notation: 'compact' }, 1234567),
        () => number({ style: 'unit', unit: 'kilometer' }, 12),
      ]),
      date: set(I.DateTimeFormat, tag, date({ dateStyle: 'long' }), [
        () => date({ dateStyle: 'short', timeStyle: 'short' }),
        () => date({ weekday: 'long', timeZoneName: 'long' }),
      ]),
      relativeTime: set(I.RelativeTimeFormat, tag, relative(), [
        () => relative({ style: 'short' }),
        () => relative({ style: 'narrow' }),
        () => relative({ numeric: 'auto' }, -1),
      ]),
      list: set(I.ListFormat, tag, `${list(['A', 'B'])} | ${list(['A', 'B', 'C'])}`, [
        () => list(['A', 'B', 'C'], { type: 'disjunction' }),
        () => list(['A', 'B', 'C'], { type: 'unit', style: 'narrow' }),
      ]),
    };
  }
  return { defaultLocale: new I.DateTimeFormat().resolvedOptions().locale, languages };
}

/** The default locales the browser is probed under: two languages, so no data serves both. */
const DEFAULT_LOCALES = ['en-US', 'ar-EG'] as const;

const ENGINE_OF: Readonly<Record<string, Engine>> = {
  chromium: 'chromium',
  webkit: 'webkit',
  firefox: 'gecko',
};

test.describe('Intl capabilities in the browser', () => {
  test('runs against the Node build the registry measured', () => {
    const node = PROBED.find((row) => row.engine === 'node');
    expect(node?.build).toContain(`ICU ${process.versions['icu'] ?? ''}`);
  });

  test('match the registry for every language the product ships', async ({
    browser,
    browserName,
  }) => {
    const engine = ENGINE_OF[browserName];
    if (engine === undefined) throw new Error(`no registry engine for ${browserName}`);
    const shipped = readJson<{ product: string[] }>('i18n/resolved-sets.json').product;
    const tags = shipped.filter((tag) => getPseudoLocale(tag) === undefined);
    const input: ProbeInput = {
      tags,
      samples: [0, 1, 2, 3, 4, 5, 6, 7, 10, 11, 12, 15, 20, 21, 22, 100, 101, 102, 1000, 1000000],
      day: Date.UTC(2026, 0, 15, 12),
    };

    // `Intl` is the engine's, whatever the page: a blank page in a context of each default locale.
    const runs: Probe[] = [];
    for (const locale of DEFAULT_LOCALES) {
      const context = await browser.newContext({ locale });
      try {
        runs.push(await (await context.newPage()).evaluate(probeAll, input));
      } finally {
        await context.close();
      }
    }
    const [first, second] = runs;
    if (first === undefined || second === undefined) throw new Error('the browser was not probed');
    // An engine may report a context's `ar-EG` as `ar`: the language is what must differ.
    const language = (tag: string): string => tag.split('-')[0] ?? tag;
    expect(
      runs.map((run) => language(run.defaultLocale)),
      'the browser took each context’s language as its default',
    ).toEqual(DEFAULT_LOCALES.map(language));
    const reference = probeAll(input).languages;

    // Every pair the registry measured Node as usable for is judged, and no other.
    const held = tags.flatMap((tag) => {
      const capabilities = getLanguage(tag)?.capabilities;
      if (capabilities === undefined) throw new Error(`${tag} is not in the registry`);
      return SETS.filter((set) => capabilities.node[set]).map((set) => ({
        tag,
        set,
        registry: capabilities[engine][set],
      }));
    });
    const differ: string[] = [];
    let judged = 0;
    for (const { tag, set, registry } of held) {
      const here = first.languages[tag]?.[set];
      const there = second.languages[tag]?.[set];
      const out = reference[tag]?.[set].out;
      if (here === undefined || there === undefined || out === undefined) continue;
      judged += 1;
      const moved = here.host !== there.host;
      const usable = here.claimed && !moved && here.out === out;
      if (usable !== registry) {
        differ.push(
          `${tag} ${set}: registry ${String(registry)}, probe ${String(usable)} ` +
            `(claimed ${String(here.claimed)}, moves with the default locale ${String(moved)}, ` +
            `${here.out} / ${out})`,
        );
      }
    }
    console.log(
      `intl-probe ${engine}: ${tags.length} language(s), ${judged} of ${held.length} (language, set) pair(s) judged`,
    );
    expect(differ).toEqual([]);
    expect(held.length, 'the registry holds no pair for Node').toBeGreaterThan(0);
    expect(judged, 'a pair the registry holds for Node was not probed').toBe(held.length);
  });
});
