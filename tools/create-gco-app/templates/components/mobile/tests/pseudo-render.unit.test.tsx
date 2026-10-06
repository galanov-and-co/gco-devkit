/**
 * Every route rendered in `en-XA`, and the `Intl` capability probe of every
 * shipped language, in one pass over the real layout, catalogs and data.
 *
 * Routes: each file under `src/app` is rendered with the kept language set to
 * `en-XA` (the seam: outside production a pseudo-locale is a language like any
 * other). A route fails on an exception, on any word of an English `app.*`
 * message on screen, or on no pseudo-localized text. The language names in the
 * picker are each language's own and are not translated.
 *
 * Probe: Hermes runs the FormatJS polyfill (`polyfill-force`), as this test
 * does, so the formatting a language gets on a phone is the formatting it gets
 * here once its data is loaded. The app loads the data of the active language
 * only, so each shipped language is probed as a cold start in it: a module
 * registry of its own, the polyfill, then `loadIntlData` for that language and
 * no other. Each set's output is compared with Node's own ICU, captured before
 * the polyfill, as the CLDR reference, and the verdict must equal the
 * registry's committed `hermes-ios` capability. A runtime upgrade that adds
 * or drops data turns it red. Only where the registry measured Node itself as
 * usable is Node a reference; the collator is native on Hermes, not the
 * polyfill, so jest cannot probe it.
 *
 * Nothing may throw in any shipped language, whatever the reference: neither a
 * set's `Intl` class nor the package's formatters, a currency by name and a
 * relative time of one among them. And each cold start holds the data of its
 * own language and of the locales its sets format as, no other's: a registry
 * shared between languages would hold the earlier ones' too.
 */
// Order is load-bearing: Node's own `Intl` is captured before the polyfill
// replaces it, so the capture is a side-effect import ahead of the polyfill.
import './setup/native-intl';
import '@galanov-and-co/i18n/polyfill/react-native';

import type * as I18n from '@galanov-and-co/i18n';
import { DATA_SETS, getLanguage, PROBED, resolveFormatLocale } from '@galanov-and-co/i18n/registry';
import { renderRouter, screen } from 'expo-router/testing-library';
import { readdirSync, statSync } from 'node:fs';
import path from 'node:path';

import { loadCatalog } from '@/utils/i18n/catalogs';
import { USER_FACING_LOCALES } from '@/utils/i18n/locales';
import type { StoredLanguage } from '@/utils/i18n/storage';

import { NATIVE_INTL } from './setup/native-intl';

let mockStored: StoredLanguage = { language: 'en-XA' };
jest.mock('@/utils/i18n/storage', () => ({
  readStored: () => mockStored,
  writeStored: (change: StoredLanguage) => {
    mockStored = { ...mockStored, ...change };
  },
}));

const APP = path.resolve(__dirname, '../src/app');

/** Every static route under `src/app`, as its URL. */
function routes(dir = APP): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return routes(full);
    if (!name.endsWith('.tsx') || /^[_+]/.test(name) || full.includes('[')) return [];
    const url = path
      .relative(APP, full)
      .replace(/\.tsx$/, '')
      .replace(/(^|\/)index$/, '');
    return [`/${url}`];
  });
}

/** Every string leaf of a compiled message. */
function literals(message: unknown): string[] {
  if (typeof message === 'string') return [message];
  return Array.isArray(message) && message.length > 1 ? message.flatMap(literals) : [];
}

const englishWords = [
  ...new Set(
    Object.entries(loadCatalog('en') ?? {})
      .filter(([key]) => key.startsWith('app.'))
      .flatMap(([, message]) => literals(message))
      .flatMap((text) => text.match(/\p{L}{4,}/gu) ?? []),
  ),
];

/** Every string the rendered tree shows. */
function shown(node: unknown): string[] {
  if (typeof node === 'string') return [node];
  if (Array.isArray(node)) return node.flatMap(shown);
  if (node !== null && typeof node === 'object' && 'children' in node) {
    return shown(node.children);
  }
  return [];
}

describe('routes in en-XA', () => {
  beforeEach(() => {
    mockStored = { language: 'en-XA' };
  });

  it('finds the routes', () => {
    expect(routes()).toEqual(expect.arrayContaining(['/', '/languages']));
  });

  it.each(routes())('%s shows only pseudo-localized copy', (url) => {
    renderRouter(APP, { initialUrl: url });
    const text = shown(screen.toJSON()).join('\n');
    const english = englishWords.filter((word) => new RegExp(`\\b${word}\\b`, 'u').test(text));
    expect(english).toEqual([]);
    expect(text).toMatch(/⁣⁣\[/);
  });

  it('switches to en-XA from a cold language/en-XA link and keeps it', () => {
    mockStored = {};
    renderRouter(APP, { initialUrl: '/language/en-XA' });
    expect(screen.getByTestId('welcome-heading')).toHaveTextContent(/⁣⁣\[/);
    expect(mockStored).toEqual({ language: 'en-XA' });
  });
});

type Probe = Record<'plural' | 'number' | 'date' | 'relativeTime' | 'list', string>;

const SAMPLES = [0, 1, 2, 3, 4, 5, 6, 7, 10, 11, 12, 15, 20, 21, 22, 100, 101, 102, 1000, 1000000];
const DAY = new Date(Date.UTC(2026, 0, 15, 12));

/** What `make` prints, or its throw: text no reference prints. */
function attempt(make: () => string): string {
  try {
    return make();
  } catch (error) {
    return `(threw ${String(error)})`;
  }
}

/** The S4 probe: formatted output, digits included, never `supportedLocalesOf` alone. */
function probe(I: typeof NATIVE_INTL, tag: string): Probe {
  return {
    plural: attempt(() => SAMPLES.map((n) => new I.PluralRules(tag).select(n)).join(' ')),
    number: attempt(() => new I.NumberFormat(tag).format(1234567.891)),
    date: attempt(() =>
      new I.DateTimeFormat(tag, { dateStyle: 'long', timeZone: 'UTC', calendar: 'gregory' })
        .format(DAY)
        .replace(/ /g, ' '),
    ),
    relativeTime: attempt(() => new I.RelativeTimeFormat(tag).format(3, 'day')),
    list: attempt(() => {
      const list = new I.ListFormat(tag);
      return `${list.format(['A', 'B'])} | ${list.format(['A', 'B', 'C'])}`;
    }),
  };
}

const APIS = [
  'PluralRules',
  'NumberFormat',
  'DateTimeFormat',
  'RelativeTimeFormat',
  'ListFormat',
] as const;

/** The package's formatters as a screen calls them, each by what it prints. */
function formatters(i18n: typeof I18n, tag: string): Record<string, () => string> {
  const locale = i18n.toLocaleTag(tag);
  return {
    formatNumber: () => i18n.formatNumber(1234567.891, locale),
    'formatNumber, a currency by name': () =>
      i18n.formatNumber(3, locale, {
        style: 'currency',
        currency: 'USD',
        currencyDisplay: 'name',
      }),
    formatDate: () => i18n.formatDate(DAY, locale, { dateStyle: 'long', timeZone: 'UTC' }),
    'formatRelativeTime, 3 days': () => i18n.formatRelativeTime({ value: 3, unit: 'day' }, locale),
    'formatRelativeTime, 1 day': () => i18n.formatRelativeTime({ value: 1, unit: 'day' }, locale),
    formatList: () => i18n.formatList(['A', 'B', 'C'], locale),
  };
}

interface ColdStart {
  /** The polyfill's output per set. */
  readonly printed: Probe;
  /** Each call that threw, of the sets' classes and of the package's formatters. */
  readonly threw: string[];
  /** Each locale a FormatJS class holds data for, as `<class> <locale>`. */
  readonly registered: string[];
}

/**
 * A cold start in `tag`: a fresh polyfill and package, in a module registry of
 * their own, holding the data `loadIntlData` registers for `tag` and nothing
 * an earlier language left.
 */
function coldStart(tag: string): ColdStart {
  let start: ColdStart | undefined;
  jest.isolateModules(() => {
    /* eslint-disable @typescript-eslint/no-require-imports -- a registry per language needs `require` */
    require('@galanov-and-co/i18n/polyfill/react-native');
    const { loadIntlData } = require('@/utils/i18n/intl-data') as {
      loadIntlData: (locale: string) => void;
    };
    const i18n = require('@galanov-and-co/i18n') as typeof I18n;
    /* eslint-enable @typescript-eslint/no-require-imports */
    loadIntlData(tag);
    const printed = probe(Intl, tag);
    const calls = { ...printed };
    for (const [name, call] of Object.entries(formatters(i18n, tag))) {
      Object.assign(calls, { [name]: attempt(call) });
    }
    start = {
      printed,
      threw: Object.entries(calls)
        .filter(([, out]) => out.startsWith('(threw'))
        .map(([name, out]) => `${tag} ${name}: ${out}`),
      registered: APIS.flatMap((api) =>
        Object.keys((Intl[api] as { localeData?: object }).localeData ?? {}).map(
          (locale) => `${api} ${locale}`,
        ),
      ),
    };
  });
  if (start === undefined) throw new Error(`${tag} was not probed`);
  return start;
}

/**
 * The languages whose data a cold start in `tag` may hold: its own, that of
 * each locale one of its sets formats as, each also as FormatJS canonicalizes
 * it (`kmr` is `ku`), and `und`, CLDR root's plural rules.
 */
function ownLanguages(tag: string): Set<string> {
  const tags = [tag, ...DATA_SETS.map((set) => resolveFormatLocale(tag, set))];
  const language = (each: string): string => each.split('-')[0] ?? each;
  return new Set([
    'und',
    ...tags.map(language),
    ...tags.map((each) => language(Intl.getCanonicalLocales(each)[0] ?? each)),
  ]);
}

describe('Intl capabilities on Hermes', () => {
  const starts = new Map<string, ColdStart>();
  beforeAll(() => {
    for (const tag of USER_FACING_LOCALES) starts.set(tag, coldStart(tag));
  });

  it('runs against the Node build the registry measured', () => {
    const node = PROBED.find((row) => row.engine === 'node');
    expect(node?.build).toContain(`ICU ${process.versions['icu']}`);
  });

  it('throws in no set and no formatter of any shipped language', () => {
    expect(starts.size).toBe(USER_FACING_LOCALES.length);
    expect([...starts.values()].flatMap((start) => start.threw)).toEqual([]);
  });

  it('holds, at a cold start in each language, that language’s data and no other’s', () => {
    const foreign: string[] = [];
    let held = 0;
    for (const [tag, { registered }] of starts) {
      const own = ownLanguages(tag);
      held += registered.length;
      for (const entry of registered) {
        const locale = entry.split(' ')[1] ?? '';
        if (!own.has(locale.split('-')[0] ?? '')) foreign.push(`${tag}: ${entry}`);
      }
    }
    expect(foreign).toEqual([]);
    // Not vacuous: every language registers number data at the least.
    expect(held).toBeGreaterThanOrEqual(starts.size);
  });

  it('matches the registry for every shipped language', () => {
    const differ: string[] = [];
    let judged = 0;
    for (const [tag, { printed: app }] of starts) {
      const capabilities = getLanguage(tag)?.capabilities;
      if (capabilities === undefined) throw new Error(`${tag} is not in the registry`);
      const reference = probe(NATIVE_INTL, tag);
      for (const set of Object.keys(app) as (keyof Probe)[]) {
        if (!capabilities.node[set]) continue;
        judged += 1;
        const usable = app[set] === reference[set];
        if (usable !== capabilities['hermes-ios'][set]) {
          differ.push(
            `${tag} ${set}: registry ${String(capabilities['hermes-ios'][set])}, probe ${String(usable)} (${app[set]} / ${reference[set]})`,
          );
        }
      }
    }
    expect(differ).toEqual([]);
    expect(judged).toBeGreaterThan(0);
  });
});
