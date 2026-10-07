/**
 * The correctness suite, ported from S6 (`spike/runtime/test/correctness.test.mjs`), in a form every engine runs:
 * it imports only the runtime (`src/shared`), no Node, and returns each case's actual and expected output for the
 * harness to compare. Node (`correctness.integration.test.ts`), workerd (`correctness.workers.test.ts`), Chromium
 * (`correctness.engines.test.ts`) and Hermes (the scratch app, results.md) run it on a plan built by `plan.ts`.
 *
 * Expected output is the engine's own `Intl`, at the locale the registry resolves each data set to (Phase 5's
 * `resolveFormatLocale`), with every interpolated value between FSI and PDI; where the app loads a set's FormatJS
 * data in that runtime (D13's option B), the suite registers the plan's data through `registerFormatData`, as
 * the runtime's loader does, and expects FormatJS's own output, computed in Node by `plan.ts`.
 */
import { DateTimeFormat } from '@formatjs/intl-datetimeformat';
import ListFormat from '@formatjs/intl-listformat';
import { NumberFormat } from '@formatjs/intl-numberformat';

import { registerFormatData } from '../../src/shared/format-data.js';
import type { FormatData, FormatJsClass } from '../../src/shared/format-data.js';
import { formatList } from '../../src/shared/format/list.js';
import { createT } from '../../src/shared/t.js';
import type { CompiledCatalog, T } from '../../src/shared/t.js';
import { formattersFor } from '../../src/shared/formatters.js';
import { toLocaleTag } from '../../src/shared/locale.js';
import { stripIsolates } from '../../src/shared/t.js';
import { toAsciiDigits } from '../../src/shared/digits.js';

/** A set formatted through FormatJS data the app loads: its locale and FormatJS's output there, from Node. */
export interface Loaded {
  readonly locale: string;
  readonly expected: string;
}

/**
 * One registry language: the locale each set formats with natively here, or the set's loaded FormatJS case, or none
 * where the engine has a gap nothing loads.
 */
export interface LanguageCase {
  readonly code: string;
  readonly number?: string | Loaded;
  readonly date?: string | Loaded;
  /** The data the runtime's loader registers for the language, per set. */
  readonly formatData?: FormatData;
  /** `he` only: (iii)'s list of two Latin items, pinned per path. */
  readonly list?: Loaded;
  /**
   * `other`: the registry's always-other rule. Otherwise the language's own plural probe, compiled for it, the
   * tag its rules are the engine's under (`locale`) and its plural locale (`unclaimed`, decisions.md PD-140), the
   * reference in an engine that does not claim `locale`. An engine that does not claim `locale` where no plural
   * locale is named fails the language's `plural claim` case: it would select with its default locale.
   */
  readonly plural?: 'other' | { readonly locale: string; readonly unclaimed?: string; readonly catalog: CompiledCatalog };
}

export interface CorrectnessPlan {
  /** `ENGLISH` compiled by `./build`. */
  readonly en: CompiledCatalog;
  readonly languages: readonly LanguageCase[];
}

export interface CaseResult {
  readonly name: string;
  readonly actual: string;
  readonly expected: string;
}

/** The English messages the fixed cases and the per-language number, date and always-other cases format. */
export const ENGLISH = {
  plural: '{count, plural, =0 {no minutes} one {# minute} other {# minutes}}',
  ordinal: '{n, selectordinal, one {#st} two {#nd} few {#rd} other {#th}}',
  select: '{who, select, owner {You own it} other {{who} owns it}}',
  nested: '{count, plural, one {{name} has # tale} other {{name} has # tales}}',
  tagged: 'Read the <terms>Terms & Conditions</terms>, {name}.',
  twoTags: '<b>{name}</b> agreed to the <terms>terms</terms>',
  bang: '{name}!',
  twoArgs: '{a} and {b}',
  plain: 'Nothing to fill in',
  number: '{n, number}',
  date: '{d, date, long}',
  medium: '{when, date, medium}',
  short: '{when, time, short}',
  percent: '{n, number, percent}',
  integer: '{n, number, integer}',
  probe: '{count, plural, one {ONE} other {OTHER}}',
  probeOrdinal: '{n, selectordinal, one {ONE} other {OTHER}}',
} as const;

/** The per-language plural probe: each category the language selects prints its own name. */
export const pluralProbe = (categories: readonly string[]): string =>
  `{count, plural, ${categories.map((c) => `${c} {${c}}`).join(' ')}}`;

const FSI = '⁨';
const PDI = '⁩';
const iso = (s: string): string => `${FSI}${s}${PDI}`;
export const DAY = new Date(Date.UTC(2026, 0, 15, 12));
export const NUMBER = 1234567.891;
export const DATE_OPTIONS = { dateStyle: 'long', timeZone: 'UTC' } as const;
const LIST_ITEMS = ['A', 'B'];

const CLASSES = {
  number: NumberFormat as unknown as FormatJsClass,
  date: DateTimeFormat as unknown as FormatJsClass,
  list: ListFormat as unknown as FormatJsClass,
};
const COUNTS = [0, 1, 2, 3, 5, 6, 11, 21, 100, 1000000, 1.5];
const XSS = '<img src=x onerror="alert(1)">';

type Loose = ((key: string, params?: object) => string) & {
  html(key: string, params?: object, tags?: Record<string, (inner: string) => string>): string;
};

function tFor(code: string, catalog: CompiledCatalog): Loose {
  const locale = toLocaleTag(code);
  return createT(catalog, { locale, formatters: formattersFor(locale), timeZone: 'UTC' }) as T as unknown as Loose;
}

/** The thrown error's name, or `returned` when the call did not throw. */
function thrown(call: () => unknown): string {
  try {
    call();
    return 'returned';
  } catch (error) {
    return (error as Error).name;
  }
}

const codePoints = (s: string): string => [...s].map((c) => c.codePointAt(0)?.toString(16)).join(' ');

function fixedCases(en: Loose): CaseResult[] {
  const n = (x: number): string => iso(String(x));
  const intl = (options: Intl.DateTimeFormatOptions): string =>
    new Intl.DateTimeFormat('en', { ...options, timeZone: 'UTC' }).format(DAY);
  const cases: [string, string, string][] = [
    ['en plural =0', en('plural', { count: 0 }), 'no minutes'],
    ['en plural one', en('plural', { count: 1 }), `${n(1)} minute`],
    ['en plural other', en('plural', { count: 5 }), `${n(5)} minutes`],
    ...[1, 2, 3, 4, 11, 21, 22, 103].map((x): [string, string, string] => {
      const suffix = x % 10 === 1 && x % 100 !== 11 ? 'st' : x % 10 === 2 && x % 100 !== 12 ? 'nd' : x % 10 === 3 && x % 100 !== 13 ? 'rd' : 'th';
      return [`en ordinal ${x}`, en('ordinal', { n: x }), `${n(x)}${suffix}`];
    }),
    ['en select owner', en('select', { who: 'owner' }), 'You own it'],
    ['en select other', en('select', { who: 'Ada' }), `${iso('Ada')} owns it`],
    ['en nested', en('nested', { count: 2, name: 'Ada' }), `${iso('Ada')} has ${n(2)} tales`],
    ['en date medium', en('medium', { when: DAY }), iso(intl({ dateStyle: 'medium' }))],
    ['en time short', en('short', { when: DAY }), iso(intl({ timeStyle: 'short' }))],
    ['en percent', en('percent', { n: 0.25 }), iso(new Intl.NumberFormat('en', { style: 'percent' }).format(0.25))],
    ['en integer', en('integer', { n: 3.7 }), iso('4')],
    // Q2: an argument is isolated; a message without one is its catalog text, byte for byte.
    ['isolation', codePoints(en('bang', { name: 'Bob (admin)' })), codePoints('⁨Bob (admin)⁩!')],
    ['isolation control: no argument', codePoints(en('plain')), codePoints(ENGLISH.plain)],
    ['stripIsolates', codePoints(stripIsolates(en('twoArgs', { a: 'x', b: 'y' }))), codePoints('x and y')],
    ['stripIsolates: four code points', String([...en('twoArgs', { a: 'x', b: 'y' })].length - 4), String([...'x and y'].length)],
    ['toAsciiDigits', toAsciiDigits('۱۲۳٤٥٦'), '123456'],
    ['toAsciiDigits control', toAsciiDigits('abc'), 'abc'],
    [
      't.html escapes a parameter',
      en.html('tagged', { name: XSS }, { terms: (s) => `<a href="/terms">${s}</a>` }),
      `Read the <a href="/terms">Terms &amp; Conditions</a>, ${iso('&lt;img src=x onerror=&quot;alert(1)&quot;&gt;')}.`,
    ],
    [
      't.html escapes inside a tag',
      en.html('twoTags', { name: '<x>' }, { b: (s) => `<b>${s}</b>`, terms: (s) => `<u>${s}</u>` }),
      `<b>${iso('&lt;x&gt;')}</b> agreed to the <u>terms</u>`,
    ],
    ['t keeps a tag’s words as text', en('tagged', { name: 'Ada' }), `Read the Terms & Conditions, ${iso('Ada')}.`],
    ['unmapped tag', thrown(() => en.html('tagged', { name: 'A' })), 'UnmappedTagError'],
    ['missing key', thrown(() => en('no.such.key')), 'MissingMessageError'],
    ['missing key, html', thrown(() => en.html('no.such.key')), 'MissingMessageError'],
    ['missing parameter', thrown(() => en('select', {})), 'MissingParamError'],
    ['missing parameter inside a branch', thrown(() => en('nested', { count: 2 })), 'MissingParamError'],
    ['control: probe selects one under English', en('probe', { count: 1 }), 'ONE'],
    ['control: ordinal probe selects one under English', en('probeOrdinal', { n: 1 }), 'ONE'],
  ];
  return cases.map(([name, actual, expected]) => ({ name, actual, expected }));
}

function languageCases(language: LanguageCase, en: CompiledCatalog): CaseResult[] {
  const out: CaseResult[] = [];
  const t = tFor(language.code, en);
  const push = (name: string, actual: string, expected: string): void => {
    out.push({ name: `${language.code} ${name}`, actual, expected });
  };
  const { number, date, list } = language;
  if (typeof number === 'string') {
    push(`number (${number})`, t('number', { n: NUMBER }), iso(new Intl.NumberFormat(number).format(NUMBER)));
  } else if (number !== undefined) {
    push(`number (${number.locale}, FormatJS)`, t('number', { n: NUMBER }), iso(number.expected));
  }
  if (typeof date === 'string') {
    push(`date (${date})`, t('date', { d: DAY }), iso(new Intl.DateTimeFormat(date, DATE_OPTIONS).format(DAY)));
  } else if (date !== undefined) {
    push(`date (${date.locale}, FormatJS)`, t('date', { d: DAY }), iso(date.expected));
  }
  if (list !== undefined) {
    const path = language.formatData?.list === undefined ? 'native' : 'FormatJS';
    push(`list (${list.locale}, ${path})`, formatList(LIST_ITEMS, toLocaleTag(language.code)), list.expected);
  }
  const plural = language.plural;
  if (plural === 'other') {
    for (const count of COUNTS) {
      push(`plural ${count} (always other)`, t('probe', { count }), 'OTHER');
      push(`ordinal ${count} (always other)`, t('probeOrdinal', { n: count }), 'OTHER');
    }
  } else if (plural !== undefined) {
    const own = tFor(language.code, plural.catalog);
    // The engine the suite runs in decides, not the committed record the plan was built from: WebKit's record is
    // macOS's, and Playwright's Linux WebKit does not claim every language that record claims (decisions.md PD-70).
    const claimed = Intl.PluralRules.supportedLocalesOf([plural.locale], { localeMatcher: 'lookup' }).length > 0;
    if (!claimed && plural.unclaimed === undefined) {
      // The plan holds the language's plural rules to be this engine's, and the engine would select with its default
      // locale, as the runtime does: the two agree whatever the default is, so the claim itself is the case.
      push(`plural claim (${plural.locale})`, 'not claimed', 'claimed');
    } else {
      const locale = claimed ? plural.locale : (plural.unclaimed ?? plural.locale);
      const rules = new Intl.PluralRules(locale);
      for (const count of COUNTS) push(`plural ${count} (${locale})`, own('plural', { count }), rules.select(count));
    }
  }
  return out;
}

/**
 * Every case's actual and expected output in this engine, after registering each language's loaded data as the
 * runtime's loader does. A registration that throws is a case of its own, named for the language.
 */
export function runCorrectness(plan: CorrectnessPlan): CaseResult[] {
  const results = fixedCases(tFor('en', plan.en));
  for (const { code, formatData } of plan.languages) {
    if (formatData === undefined) continue;
    const registered = (() => {
      try {
        registerFormatData(code, formatData, CLASSES);
        return 'registered';
      } catch (error) {
        return `${(error as Error).name}: ${(error as Error).message}`;
      }
    })();
    results.push({ name: `${code} format data`, actual: registered, expected: 'registered' });
  }
  for (const language of plan.languages) results.push(...languageCases(language, plan.en));
  return results;
}
