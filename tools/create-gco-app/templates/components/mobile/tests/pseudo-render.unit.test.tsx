/**
 * Every route rendered in `en-XA`, and the `Intl` capability probe of every
 * shipped language, in one pass over the real layout, catalogs and data.
 *
 * Routes: each file under `src/app` is rendered with the kept language set to
 * `en-XA` (the seam: outside production a pseudo-locale is a language like any
 * other). A route fails on an exception, on any word of an English `app.*`
 * message on screen, or on no pseudo-localized text. The home screen is also
 * rendered with its language sheet open. The own names in the sheet are each
 * language's own and are not translated, so that case leaves them out of the
 * text it scans. A row is a drawn radio whose test ID is `language-<tag>`; its
 * own name is the row's `Text` in that tag's language. The case checks that
 * each node left out is a drawn row's `Text` showing that language's own name,
 * in row order. Everything else the sheet shows is scanned, each row's name in
 * the app's language among it.
 *
 * Probe: Hermes runs the FormatJS polyfill (`polyfill-force`), as this test
 * does, so the formatting a language gets on a phone is the formatting it gets
 * here once its data is loaded. The app loads the data of the active language
 * only, so each shipped language is probed as a cold start in it: a module
 * registry of its own, the polyfill, then the app's own startup call,
 * `activate`, for that language and no other. Each set's output is compared
 * with Node's own ICU, captured before the polyfill, as the CLDR reference,
 * and the verdict must equal the registry's committed `hermes-ios` and
 * `hermes-android` capabilities: both run the same polyfill on the same data.
 * A runtime upgrade that adds or drops data turns it red. Only where the
 * registry measured Node itself as usable is Node a reference; the collator is
 * native on Hermes, not the polyfill, so jest cannot probe it.
 *
 * Nothing may throw in any shipped language, whatever the reference: not the
 * startup call, not a set's `Intl` class and not the package's formatters, a
 * currency by name and a relative time of one among them. And each cold start
 * holds, set by set, the data of its own language and of the locale that set
 * formats as, no other's: a registry shared between languages would hold the
 * earlier ones' too.
 */
// Order is load-bearing: Node's own `Intl` is captured before the polyfill
// replaces it, so the capture is a side-effect import ahead of the polyfill.
import './setup/native-intl';
import '@galanov-and-co/i18n/polyfill/react-native';

import type * as I18n from '@galanov-and-co/i18n';
import { DATA_SETS, getLanguage, PROBED, resolveFormatLocale } from '@galanov-and-co/i18n/registry';
import { fireEvent, renderRouter, screen } from 'expo-router/testing-library';
import { readdirSync, statSync } from 'node:fs';
import path from 'node:path';

import { loadCatalog } from '@/utils/i18n/catalogs';
import { USER_FACING_LOCALES } from '@/utils/i18n/locales';
import type { Locale } from '@/utils/i18n/locales';
import type * as Provider from '@/utils/i18n/provider';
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

/**
 * Every string the rendered tree shows less the sheet rows' own names. A row is
 * a node whose test ID is in `rows`, the drawn radios' `language-<tag>` IDs; its
 * own name is the `Text` inside it whose `accessibilityLanguage` is `<tag>`.
 * Each node left out is pushed to `dropped`.
 */
function shownCopy(
  node: unknown,
  rows: ReadonlySet<string>,
  dropped: unknown[] = [],
  row?: string,
): string[] {
  if (typeof node === 'string') return [node];
  if (Array.isArray(node)) return node.flatMap((child) => shownCopy(child, rows, dropped, row));
  if (node === null || typeof node !== 'object' || !('children' in node)) return [];
  const props = ('props' in node ? node.props : {}) as Record<string, unknown>;
  if (row !== undefined && props['accessibilityLanguage'] === row) {
    dropped.push(node);
    return [];
  }
  const id = props['testID'];
  const tag = typeof id === 'string' && rows.has(id) ? id.slice('language-'.length) : row;
  return shownCopy(node.children, rows, dropped, tag);
}

describe('routes in en-XA', () => {
  beforeEach(() => {
    mockStored = { language: 'en-XA' };
  });

  it('finds the routes', () => {
    expect(routes()).toEqual(['/']);
  });

  it.each(routes())('%s shows only pseudo-localized copy', async (url) => {
    await renderRouter(APP, { initialUrl: url });
    const text = shown(screen.toJSON()).join('\n');
    const english = englishWords.filter((word) => new RegExp(`\\b${word}\\b`, 'u').test(text));
    expect(english).toEqual([]);
    expect(text).toMatch(/⁣⁣\[/);
  });

  it('shows only pseudo-localized copy on the home screen with the language sheet open', async () => {
    await renderRouter(APP, { initialUrl: '/' });
    await fireEvent.press(screen.getByTestId('language-trigger'));
    expect(screen.getByTestId('language-sheet')).toBeTruthy();
    const rows = (): Set<string> =>
      new Set(
        screen
          .queryAllByRole('radio')
          .map((radio) => String(radio.props['testID']))
          .filter((id) => id.startsWith('language-')),
      );
    const english = (): string[] => {
      const text = shownCopy(screen.toJSON(), rows()).join('\n');
      return englishWords.filter((word) => new RegExp(`\\b${word}\\b`, 'u').test(text));
    };
    // Each node left out is a drawn row's own-name `Text`, in row order.
    const dropped: unknown[] = [];
    shownCopy(screen.toJSON(), rows(), dropped);
    const radios = screen.queryAllByRole('radio');
    expect(radios.length).toBeGreaterThan(0);
    expect(dropped).toHaveLength(radios.length);
    expect(
      dropped.map((node) => [(node as { type?: unknown }).type, shown(node).join('').trim()]),
    ).toEqual(
      radios.map((radio) => [
        'Text',
        getLanguage(String(radio.props['testID']).slice('language-'.length))?.nativeName,
      ]),
    );
    expect(english()).toEqual([]);
    // The empty status too: a search that matches nothing.
    await fireEvent.changeText(screen.getByTestId('language-search'), 'zzz');
    expect(english()).toEqual([]);
    expect(screen.getByTestId('language-status')).toHaveTextContent(/⁣⁣\[/);
    expect(screen.getByTestId('language-search').props['placeholder']).toMatch(/⁣⁣\[/);
    expect(screen.getByTestId('language-search').props['accessibilityLabel']).toMatch(/⁣⁣\[/);
  });

  it('switches to en-XA from a cold language/en-XA link and keeps it', async () => {
    mockStored = {};
    await renderRouter(APP, { initialUrl: '/language/en-XA' });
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

/** The engine data probe: formatted output, digits included, never `supportedLocalesOf` alone. */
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

/** The FormatJS class that holds each data set. */
const APIS = {
  plural: 'PluralRules',
  number: 'NumberFormat',
  date: 'DateTimeFormat',
  relativeTime: 'RelativeTimeFormat',
  list: 'ListFormat',
} as const satisfies Record<(typeof DATA_SETS)[number], keyof typeof Intl>;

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
  /** Each call that threw, of the startup, the sets' classes and the package's formatters. */
  readonly threw: string[];
  /** Each locale a set's FormatJS class holds data for, as `<set> <locale>`. */
  readonly registered: string[];
}

/**
 * A cold start in `tag`: a fresh polyfill, package and provider, in a module
 * registry of their own, started as the app starts, by `activate`, and holding
 * the data that registers for `tag` and nothing an earlier language left.
 */
function coldStart(tag: string): ColdStart {
  let start: ColdStart | undefined;
  jest.isolateModules(() => {
    /* eslint-disable @typescript-eslint/no-require-imports -- a registry per language needs `require` */
    require('@galanov-and-co/i18n/polyfill/react-native');
    const { activate } = require('@/utils/i18n/provider') as typeof Provider;
    const i18n = require('@galanov-and-co/i18n') as typeof I18n;
    /* eslint-enable @typescript-eslint/no-require-imports */
    const started = attempt(() => {
      activate(tag as Locale);
      return '';
    });
    const printed = probe(Intl, tag);
    const calls = { activate: started, ...printed };
    for (const [name, call] of Object.entries(formatters(i18n, tag))) {
      Object.assign(calls, { [name]: attempt(call) });
    }
    start = {
      printed,
      threw: Object.entries(calls)
        .filter(([, out]) => out.startsWith('(threw'))
        .map(([name, out]) => `${tag} ${name}: ${out}`),
      registered: DATA_SETS.flatMap((set) =>
        Object.keys((Intl[APIS[set]] as { localeData?: object }).localeData ?? {}).map(
          (locale) => `${set} ${locale}`,
        ),
      ),
    };
  });
  if (start === undefined) throw new Error(`${tag} was not probed`);
  return start;
}

/**
 * The languages whose data a cold start in `tag` may hold in `set`: its own
 * and that of the locale the set formats as, each also as FormatJS
 * canonicalizes it (`kmr` is `ku`), and in the plural set `und`, CLDR root's
 * rules, and the plural rules of every locale another set formats as, which
 * its `NumberFormat` and `RelativeTimeFormat` select a plural form by (`ht`
 * formats as `fr`).
 */
function ownLanguages(tag: string, set: (typeof DATA_SETS)[number]): Set<string> {
  const tags =
    set === 'plural'
      ? [tag, ...DATA_SETS.map((each) => resolveFormatLocale(tag, each))]
      : [tag, resolveFormatLocale(tag, set)];
  const language = (each: string): string => each.split('-')[0] ?? each;
  return new Set([
    ...(set === 'plural' ? ['und'] : []),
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

  it('throws at no startup, in no set and in no formatter of any shipped language', () => {
    expect(starts.size).toBe(USER_FACING_LOCALES.length);
    expect([...starts.values()].flatMap((start) => start.threw)).toEqual([]);
  });

  it('holds, at a cold start in each language, each set’s own data and no other’s', () => {
    const foreign: string[] = [];
    let held = 0;
    for (const [tag, { registered }] of starts) {
      held += registered.length;
      for (const entry of registered) {
        const [set, locale = ''] = entry.split(' ') as [(typeof DATA_SETS)[number], string?];
        if (!ownLanguages(tag, set).has(locale.split('-')[0] ?? '')) {
          foreign.push(`${tag}: ${entry}`);
        }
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
        for (const engine of ['hermes-ios', 'hermes-android'] as const) {
          if (usable !== capabilities[engine][set]) {
            differ.push(
              `${tag} ${set}: ${engine} ${String(capabilities[engine][set])}, probe ${String(usable)} (${app[set]} / ${reference[set]})`,
            );
          }
        }
      }
    }
    expect(differ).toEqual([]);
    expect(judged).toBeGreaterThan(0);
  });
});
