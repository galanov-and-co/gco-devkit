import { getLanguage, getPseudoLocale, PROBED } from '@galanov-and-co/i18n/registry';
import type { Engine } from '@galanov-and-co/i18n/registry';
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

/**
 * The pseudo-locale sweeps and the browser's `Intl` capability probe, over every frontend the
 * project declares in `.gco.spec.json`, against the running stack.
 *
 * `en-XA`: every route under each frontend's `src/pages/[locale]/` is visited in `en-XA`. Every
 * island on the page (`client:only` included) must hydrate, and each control inside an island
 * (button, tab, summary) is clicked once. Before and after the clicks the page must show
 * pseudo-localized text and no word of an English catalog message outside a pseudo-localized run,
 * and must not throw. `<html lang>` is `en-XA`.
 *
 * `ar-XB`: the same routes in `ar-XB`. `<html>` carries `lang="ar-XB"` and `dir="rtl"`; every
 * rendered element resolves to `direction: rtl` unless it, or an ancestor below `<html>`, sets
 * its own `dir` (a language name in its own script and direction); the page does not scroll
 * horizontally; English appears only inside the pseudo-locale's right-to-left override.
 *
 * The site name is configuration, not a message, so it is not pseudo-localized; nor are the
 * language names on the languages page, each written in its own language.
 *
 * Counts are printed and asserted: a sweep that found no route, or no pseudo-localized text, has
 * tested nothing. A page without islands is reported as such: a fresh scaffold has none.
 *
 * Probe (S4): the browser's formatted output for every language the product ships, compared
 * with Node's own ICU, which the registry measured as CLDR 48's output, must agree with the
 * committed registry `capabilities` for this engine. The output and the digits it prints are
 * judged, never `supportedLocalesOf` alone, so a browser upgrade that adds or drops data turns
 * this red. Only where the registry measured Node as usable is Node a reference. The collator is
 * not probed: ordering needs CLDR's exemplar strings, which the project does not carry.
 */

const REPO_ROOT = path.resolve(import.meta.dirname, '..');

interface Frontend {
  readonly name: string;
  /** The frontend's directory, relative to the repository root. */
  readonly dir: string;
  /** The path the frontend is served under: `/` when it is the only one, `/<name>/` otherwise. */
  readonly base: string;
}

interface Spec {
  readonly components?: readonly { type: string; name: string; path: string }[];
}

function readJson<T>(file: string): T {
  return JSON.parse(readFileSync(path.join(REPO_ROOT, file), 'utf8')) as T;
}

const declared = (readJson<Spec>('.gco.spec.json').components ?? []).filter(
  (component) => component.type === 'frontend',
);
const FRONTENDS: readonly Frontend[] = declared.map((component) => ({
  name: component.name,
  dir: component.path,
  base: declared.length === 1 ? '/' : `/${component.name}/`,
}));

const PAGE_EXTENSIONS = /\.(astro|md|mdx|html)$/;

/** Every static localized route of a frontend, relative to `/<locale>/`: `''`, `languages/`. */
function routes(frontend: Frontend): string[] {
  const root = path.join(REPO_ROOT, frontend.dir, 'src', 'pages', '[locale]');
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

/** The words of four letters or more in the English catalog the frontend serves. */
async function englishWords(page: Page, frontend: Frontend): Promise<string[]> {
  const response = await page.request.get(`${frontend.base}_i18n/en.json`);
  expect(response.ok(), `${frontend.base}_i18n/en.json`).toBe(true);
  const catalog = (await response.json()) as Record<string, unknown>;
  return [
    ...new Set(
      Object.values(catalog)
        .flatMap(literals)
        .flatMap((text) => text.match(/\p{L}{4,}/gu) ?? []),
    ),
  ];
}

/** A pseudo-localized run: `en-XA`'s bracketed accents or `ar-XB`'s right-to-left override. */
const PSEUDO_RUN = /⁣⁣(?:\[[^\]]*\]|‏‮[^‬]*‬‏?)/gu;

function englishOutsidePseudo(text: string, words: readonly string[]): string[] {
  const rest = text.replace(PSEUDO_RUN, ' ');
  return words.filter((word) => new RegExp(`(?<!\\p{L})${word}(?!\\p{L})`, 'u').test(rest));
}

interface Visit {
  readonly islands: number;
  readonly hydrated: number;
  readonly clicked: number;
  readonly pseudoRuns: number;
}

/** Hydrate every island, click each control inside one, and return what the page showed. */
async function exercise(page: Page): Promise<Visit & { texts: string[] }> {
  const islands = page.locator('astro-island');
  const count = await islands.count();
  // Astro removes `ssr` from an island once it has hydrated; a `client:only` one renders nothing before.
  await expect(page.locator('astro-island[ssr]')).toHaveCount(0);
  const texts = [await page.locator('body').innerText()];
  let clicked = 0;
  const controls = page.locator(
    'astro-island button:not([disabled]), astro-island [role="button"], astro-island [role="tab"], astro-island summary',
  );
  for (let i = 0; i < (await controls.count()); i += 1) {
    const control = controls.nth(i);
    if (!(await control.isVisible())) continue;
    await control.click();
    clicked += 1;
    texts.push(await page.locator('body').innerText());
  }
  const pseudoRuns = texts.join('\n').match(PSEUDO_RUN)?.length ?? 0;
  return {
    islands: count,
    hydrated: count - (await page.locator('astro-island[ssr]').count()),
    clicked,
    pseudoRuns,
    texts,
  };
}

for (const frontend of FRONTENDS) {
  test.describe(`${frontend.name}: pseudo-locale sweep`, () => {
    const found = routes(frontend);

    test(`finds the routes of ${frontend.dir}`, () => {
      console.log(`i18n-sweep ${frontend.name}: routes ${JSON.stringify(found)}`);
      expect(found.length, `no route under ${frontend.dir}/src/pages/[locale]/`).toBeGreaterThan(0);
    });

    for (const route of found) {
      test(`en-XA ${frontend.base}en-XA/${route} shows only pseudo-localized copy`, async ({
        page,
      }) => {
        const errors: string[] = [];
        page.on('pageerror', (error) => errors.push(error.message));
        const words = await englishWords(page, frontend);
        expect(words.length, 'no English words read from the catalog').toBeGreaterThan(0);

        const response = await page.goto(`${frontend.base}en-XA/${route}`);
        expect(response?.status()).toBe(200);
        await expect(page.locator('html')).toHaveAttribute('lang', 'en-XA');
        const visit = await exercise(page);
        console.log(
          `i18n-sweep en-XA ${frontend.base}en-XA/${route}: islands ${visit.islands} (hydrated ${visit.hydrated}), ` +
            `controls clicked ${visit.clicked}, pseudo-localized runs ${visit.pseudoRuns}`,
        );

        expect(visit.hydrated).toBe(visit.islands);
        expect(visit.pseudoRuns, 'no pseudo-localized text on the page').toBeGreaterThan(0);
        expect(visit.texts.flatMap((text) => englishOutsidePseudo(text, words))).toEqual([]);
        expect(errors).toEqual([]);
      });

      test(`ar-XB ${frontend.base}ar-XB/${route} is right to left throughout`, async ({ page }) => {
        const errors: string[] = [];
        page.on('pageerror', (error) => errors.push(error.message));
        const words = await englishWords(page, frontend);

        const response = await page.goto(`${frontend.base}ar-XB/${route}`);
        expect(response?.status()).toBe(200);
        await expect(page.locator('html')).toHaveAttribute('lang', 'ar-XB');
        await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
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
          `i18n-sweep ar-XB ${frontend.base}ar-XB/${route}: ${layout.measured} element(s) measured, ` +
            `islands ${visit.islands}, controls clicked ${visit.clicked}, pseudo-localized runs ${visit.pseudoRuns}`,
        );

        expect(layout.measured, 'measured no element').toBeGreaterThan(0);
        expect(visit.pseudoRuns, 'no pseudo-localized text on the page').toBeGreaterThan(0);
        expect(layout.ltr, 'elements laid out left to right on an ar-XB page').toEqual([]);
        expect(layout.scrollWidth).toBeLessThanOrEqual(layout.clientWidth + 1);
        expect(visit.hydrated).toBe(visit.islands);
        expect(visit.texts.flatMap((text) => englishOutsidePseudo(text, words))).toEqual([]);
        expect(errors).toEqual([]);
      });
    }
  });
}

const SETS = ['plural', 'number', 'date', 'relativeTime', 'list'] as const;
type Probe = Record<(typeof SETS)[number], string>;

interface ProbeInput {
  readonly tags: readonly string[];
  readonly samples: readonly number[];
  readonly day: number;
}

/** The S4 probe: formatted output, digits included. Self-contained, so it runs in Node and in the page. */
function probeAll(input: ProbeInput): Record<string, Probe> {
  // The engine's own constructors are the subject here, not a way to format text.
  const I = globalThis.Intl;
  const out: Record<string, Probe> = {};
  for (const tag of input.tags) {
    const list = new I.ListFormat(tag);
    out[tag] = {
      plural: input.samples.map((n) => new I.PluralRules(tag).select(n)).join(' '),
      number: new I.NumberFormat(tag).format(1234567.891),
      date: new I.DateTimeFormat(tag, {
        dateStyle: 'long',
        timeZone: 'UTC',
        calendar: 'gregory',
      }).format(new Date(input.day)),
      relativeTime: new I.RelativeTimeFormat(tag).format(3, 'day'),
      list: `${list.format(['A', 'B'])} | ${list.format(['A', 'B', 'C'])}`,
    };
  }
  return out;
}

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

  test('match the registry for every language the product ships', async ({ page, browserName }) => {
    const engine = ENGINE_OF[browserName];
    if (engine === undefined) throw new Error(`no registry engine for ${browserName}`);
    const shipped = readJson<{ product: string[] }>('i18n/resolved-sets.json').product;
    const tags = shipped.filter((tag) => getPseudoLocale(tag) === undefined);
    const input: ProbeInput = {
      tags,
      samples: [0, 1, 2, 3, 4, 5, 6, 7, 10, 11, 12, 15, 20, 21, 22, 100, 101, 102, 1000, 1000000],
      day: Date.UTC(2026, 0, 15, 12),
    };

    const frontend = FRONTENDS[0];
    if (frontend !== undefined) await page.goto(`${frontend.base}en-XA/`);
    const browser = await page.evaluate(probeAll, input);
    const reference = probeAll(input);

    const differ: string[] = [];
    let judged = 0;
    for (const tag of tags) {
      const capabilities = getLanguage(tag)?.capabilities;
      if (capabilities === undefined) throw new Error(`${tag} is not in the registry`);
      for (const set of SETS) {
        if (!capabilities.node[set]) continue;
        judged += 1;
        const usable = browser[tag]?.[set] === reference[tag]?.[set];
        if (usable !== capabilities[engine][set]) {
          differ.push(
            `${tag} ${set}: registry ${String(capabilities[engine][set])}, probe ${String(usable)} ` +
              `(${browser[tag]?.[set] ?? ''} / ${reference[tag]?.[set] ?? ''})`,
          );
        }
      }
    }
    console.log(
      `intl-probe ${engine}: ${tags.length} language(s), ${judged} (language, set) pair(s) judged`,
    );
    expect(differ).toEqual([]);
    expect(judged).toBeGreaterThan(0);
  });
});
