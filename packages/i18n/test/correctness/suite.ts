/**
 * The correctness suite, ported from S6 (`spike/runtime/test/correctness.test.mjs`), in a form every engine runs:
 * it imports only the runtime (`src/shared`), no Node, and returns each case's actual and expected output for the
 * harness to compare. Node (`correctness.integration.test.ts`), workerd (`correctness.workers.test.ts`), Chromium
 * (`correctness.engines.test.ts`) and Hermes (the scratch app, results.md) run it on a plan built by `plan.ts`.
 *
 * Expected output is the engine's own `Intl`, at the locale the registry resolves each data set to (Phase 5's
 * `resolveFormatLocale`), with every interpolated value between FSI and PDI.
 */
import { createT } from '../../src/shared/t.js';
import type { CompiledCatalog, T } from '../../src/shared/t.js';
import { formattersFor } from '../../src/shared/formatters.js';
import { toLocaleTag } from '../../src/shared/locale.js';
import { stripIsolates } from '../../src/shared/t.js';
import { toAsciiDigits } from '../../src/shared/digits.js';

/** One registry language: the locale each set formats with here, or none where the engine has a gap. */
export interface LanguageCase {
  readonly code: string;
  readonly number?: string;
  readonly date?: string;
  /** `other`: the registry's always-other rule. Otherwise the language's own plural probe, compiled for it. */
  readonly plural?: 'other' | { readonly locale: string; readonly catalog: CompiledCatalog };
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
const DAY = new Date(Date.UTC(2026, 0, 15, 12));
const NUMBER = 1234567.891;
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
  if (language.number !== undefined) {
    push(`number (${language.number})`, t('number', { n: NUMBER }), iso(new Intl.NumberFormat(language.number).format(NUMBER)));
  }
  if (language.date !== undefined) {
    const expected = new Intl.DateTimeFormat(language.date, { dateStyle: 'long', timeZone: 'UTC' }).format(DAY);
    push(`date (${language.date})`, t('date', { d: DAY }), iso(expected));
  }
  const plural = language.plural;
  if (plural === 'other') {
    for (const count of COUNTS) {
      push(`plural ${count} (always other)`, t('probe', { count }), 'OTHER');
      push(`ordinal ${count} (always other)`, t('probeOrdinal', { n: count }), 'OTHER');
    }
  } else if (plural !== undefined) {
    const own = tFor(language.code, plural.catalog);
    const rules = new Intl.PluralRules(plural.locale);
    for (const count of COUNTS) push(`plural ${count} (${plural.locale})`, own('plural', { count }), rules.select(count));
  }
  return out;
}

/** Every case's actual and expected output in this engine. */
export function runCorrectness(plan: CorrectnessPlan): CaseResult[] {
  const results = fixedCases(tFor('en', plan.en));
  for (const language of plan.languages) results.push(...languageCases(language, plan.en));
  return results;
}
