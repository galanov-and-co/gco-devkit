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
 * registry's committed `hermes-ios` capability; a set that throws is not
 * usable. A runtime upgrade that adds or drops data turns it red. Only where
 * the registry measured Node itself as usable is Node a reference; the collator
 * is native on Hermes, not the polyfill, so jest cannot probe it.
 */
// Order is load-bearing: Node's own `Intl` is captured before the polyfill
// replaces it, so the capture is a side-effect import ahead of the polyfill.
import './setup/native-intl';
import '@galanov-and-co/i18n/polyfill/react-native';

import { getLanguage, PROBED } from '@galanov-and-co/i18n/registry';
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

/**
 * The polyfill's output for `tag` at a cold start in it: a fresh polyfill, in a
 * module registry of its own, holding the data `loadIntlData` registers for
 * `tag` and nothing an earlier language left.
 */
function probeAlone(tag: string): Probe {
  let printed: Probe | undefined;
  jest.isolateModules(() => {
    /* eslint-disable @typescript-eslint/no-require-imports -- a registry per language needs `require` */
    require('@galanov-and-co/i18n/polyfill/react-native');
    const { loadIntlData } = require('@/utils/i18n/intl-data') as {
      loadIntlData: (locale: string) => void;
    };
    /* eslint-enable @typescript-eslint/no-require-imports */
    loadIntlData(tag);
    printed = probe(Intl, tag);
  });
  if (printed === undefined) throw new Error(`${tag} was not probed`);
  return printed;
}

describe('Intl capabilities on Hermes', () => {
  it('runs against the Node build the registry measured', () => {
    const node = PROBED.find((row) => row.engine === 'node');
    expect(node?.build).toContain(`ICU ${process.versions['icu']}`);
  });

  it('matches the registry for every shipped language', () => {
    const differ: string[] = [];
    let judged = 0;
    for (const tag of USER_FACING_LOCALES) {
      const capabilities = getLanguage(tag)?.capabilities;
      if (capabilities === undefined) throw new Error(`${tag} is not in the registry`);
      const app = probeAlone(tag);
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
