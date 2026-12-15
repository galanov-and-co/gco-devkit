/**
 * The probe's own controls: an engine that claims a language and prints root's
 * or English data is never judged usable, and the `cldr` writer marks a
 * language whose CLDR month names are root's placeholders as lacking dates.
 */
import { readFileSync } from 'node:fs';
import { Script, createContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

import { cldrFlags, cldrFromSnapshot } from '../../scripts/probe/cldr.ts';
import type { CldrSnapshot } from '../../scripts/probe/cldr.ts';
import { runFake, runNode } from '../../scripts/probe/engines.ts';
import {
  CALENDAR_INSTANT,
  CALENDAR_OPTIONS,
  assembleCalendars,
  assembleRun,
  calendarCodes,
  calendarsArguments,
  calendarsProbe,
  judgeArguments,
  judgeRuns,
  keptAnswers,
  runArguments,
  withPlatform,
} from '../../scripts/probe/hermes-app.ts';
import type { Answer, CalendarAnswer, CalendarSample, HermesRun } from '../../scripts/probe/hermes-app.ts';
import { USABLE, buildInputs, judge } from '../../scripts/probe/judge.ts';
import { calendarDates, CLDR_SNAPSHOT, REGISTRY_YAML, registryCodes, serializeCommittedProbe, writeProbe } from '../../scripts/registry-probe.ts';
import type { ProbeResult } from '../../scripts/registry-probe.ts';
import { CAPABILITY_SETS, ENGINES } from '../../src/registry/sets.js';
import type { Engine } from '../../src/registry/sets.js';

const snapshot = JSON.parse(readFileSync(CLDR_SNAPSHOT, 'utf8')) as CldrSnapshot;
const cldr = cldrFromSnapshot(snapshot);
const { codes, scripts } = registryCodes(readFileSync(REGISTRY_YAML, 'utf8'));
const { inputs } = buildInputs(codes, scripts, cldr);
const node = runNode(codes, inputs);
const nodeJudged = judge(node.raw, codes, { cldr, reference: node.raw });

/** Codes whose data for `set` Node prints as CLDR's own, non-root data. */
const ownInNode = (set: 'date' | 'number' | 'list'): string[] => codes.filter((c) => nodeJudged[c]?.[set].verdict === 'own');

/** Probing every registry language takes about 1 s here and 10 s on a loaded CI runner. */
const PROBE_TIMEOUT_MS = 60_000;

describe('a fake engine claiming every language', () => {
  it('is never judged usable where it prints the root date pattern for a language with its own dates', () => {
    const fake = runFake('root', codes, inputs);
    expect(fake.raw.languages['de']?.date.out).toBe('2026 M01 15');
    const judged = judge(fake.raw, codes, { cldr, reference: node.raw });
    const own = ownInNode('date');
    expect(own.length).toBeGreaterThan(100);
    for (const code of own) expect(judged[code]?.date.verdict, code).toBe('rootFallback');
  }, PROBE_TIMEOUT_MS);

  it('is never judged usable where it prints English for a language with its own data', () => {
    const fake = runFake('english', codes, inputs);
    const judged = judge(fake.raw, codes, { cldr, reference: node.raw });
    for (const set of ['date', 'list'] as const) {
      // A language whose own CLDR data prints as English's (ug's list is "A, B, and C") is English's twin here.
      const english = JSON.stringify(node.raw.languages['en']?.[set].out);
      const differs = (c: string): boolean => JSON.stringify(node.raw.languages[c]?.[set].out) !== english;
      for (const code of ownInNode(set).filter(differs)) {
        const verdict = judged[code]?.[set].verdict;
        expect(verdict !== undefined && USABLE.has(verdict), `${code}.${set} judged ${String(verdict)}`).toBe(false);
      }
    }
  }, PROBE_TIMEOUT_MS);
});

describe('a set the engine does not claim (decisions.md PD-139)', () => {
  it('is hostDefault, never usable, though the output equals CLDR’s', () => {
    const de = node.raw.languages['de'];
    if (de === undefined) throw new Error('no de output');
    expect(CAPABILITY_SETS.map((set) => nodeJudged['de']?.[set].verdict)).toEqual(['own', 'own', 'own', 'own', 'own', 'cldrRoot']);
    const unclaimed = Object.fromEntries(CAPABILITY_SETS.map((set) => [set, { ...de[set], claimed: false }])) as unknown as typeof de;
    const judged = judge({ ...node.raw, languages: { ...node.raw.languages, de: unclaimed } }, codes, { cldr, reference: node.raw });
    expect(CAPABILITY_SETS.map((set) => judged['de']?.[set].verdict)).toEqual(CAPABILITY_SETS.map(() => 'hostDefault'));
    expect(USABLE.has('hostDefault')).toBe(false);
  });

  it('is what Node gives ny’s number, which it formats with its default locale', () => {
    expect(node.raw.languages['ny']?.number.claimed).toBe(false);
    expect(nodeJudged['ny']?.number.verdict).toBe('hostDefault');
  });

  it('judges a collation the reference does not claim against root order, not the reference’s default locale', () => {
    // sv's order differs from root's. A reference that printed it without claiming sv printed its default locale's.
    const sv = node.raw.languages['sv'];
    if (sv === undefined) throw new Error('no sv output');
    expect(sv.collator.order).not.toBe(sv.collator.rootOrder);
    expect(nodeJudged['sv']?.collator.verdict).toBe('own');
    const reference = { ...node.raw, languages: { ...node.raw.languages, sv: { ...sv, collator: { ...sv.collator, claimed: false } } } };
    const rootOrdered = { ...node.raw, languages: { ...node.raw.languages, sv: { ...sv, collator: { ...sv.collator, order: sv.collator.rootOrder } } } };
    expect(judge(rootOrdered, codes, { cldr, reference: node.raw })['sv']?.collator.verdict).toBe('rootFallback');
    expect(judge(rootOrdered, codes, { cldr, reference })['sv']?.collator.verdict).toBe('cldrRoot');
  });
});

describe('a claimed set whose output moves with the default locale (decisions.md PD-141)', () => {
  const de = node.raw.languages['de'];
  if (de === undefined) throw new Error('no de output');
  /** Node's run as if under another default locale, with de's `set` printing something else there. */
  const secondWith = (set: (typeof CAPABILITY_SETS)[number] | null): typeof node.raw => ({
    ...node.raw,
    defaultLocale: 'ar-EG',
    languages: set === null ? node.raw.languages : { ...node.raw.languages, de: { ...de, [set]: { ...de[set], host: 'moved' } } },
  });

  it('carries a host sample for every set of every language', () => {
    for (const code of codes) for (const set of CAPABILITY_SETS) expect(typeof node.raw.languages[code]?.[set].host, `${code}.${set}`).toBe('string');
  });

  it('keeps its verdict where the second run prints the same', () => {
    expect(judge(node.raw, codes, { cldr, reference: node.raw, second: secondWith(null) })).toEqual(nodeJudged);
  });

  it.each(CAPABILITY_SETS)('is hostDefault, never usable, where the second run prints another %s', (set) => {
    const judged = judge(node.raw, codes, { cldr, reference: node.raw, second: secondWith(set) });
    expect(USABLE.has(nodeJudged['de']?.[set].verdict ?? 'hostDefault')).toBe(true);
    expect(judged['de']?.[set].verdict).toBe('hostDefault');
    // That set alone: every other verdict stands.
    expect({ ...judged, de: { ...judged['de'], [set]: nodeJudged['de']?.[set] } }).toEqual(nodeJudged);
  });

  it('leaves a set the engine does not claim hostDefault whatever the second run prints', () => {
    expect(node.raw.languages['ny']?.number.claimed).toBe(false);
    expect(judge(node.raw, codes, { cldr, reference: node.raw, second: secondWith('number') })['ny']?.number.verdict).toBe('hostDefault');
  });

  it('refuses a second run under the same default locale, or another region of its language, which measures little', () => {
    const own = node.raw.defaultLocale;
    const language = own.split('-')[0] ?? own;
    for (const other of [own, `${language}-ZZ`, language]) {
      expect(() => judge(node.raw, codes, { cldr, reference: node.raw, second: { ...node.raw, defaultLocale: other } })).toThrow(
        `the runs had the default locales ${own} and ${other}, one language; the second run must start under another`,
      );
    }
    // Arabic regions are one language: an ar-SA host with the ar-EG second default is refused.
    expect(() => judge({ ...node.raw, defaultLocale: 'ar-SA' }, codes, { cldr, reference: node.raw, second: secondWith(null) })).toThrow(/ar-SA and ar-EG, one language/);
  });
});

describe('the digits an engine prints', () => {
  it('are judged: Latin digits where CLDR gives a language native ones are not usable', () => {
    expect(nodeJudged['bn']?.number.verdict).toBe('own');
    const bn = node.raw.languages['bn'];
    if (bn === undefined) throw new Error('no bn output');
    const bengali = '০১২৩৪৫৬৭৮৯';
    const latin = [...bn.number.out].map((ch) => (bengali.includes(ch) ? String(bengali.indexOf(ch)) : ch)).join('');
    expect(latin).toMatch(/^[0-9,.]+$/);
    const raw = { ...node.raw, languages: { ...node.raw.languages, bn: { ...bn, number: { ...bn.number, out: latin } } } };
    const verdict = judge(raw, codes, { cldr, reference: node.raw })['bn']?.number.verdict;
    expect(verdict !== undefined && USABLE.has(verdict)).toBe(false);
  });

  it('are judged in root’s day pattern too: mni-Mtei in Bengali digits is a mismatch, in its own it is root’s', () => {
    const mni = node.raw.languages['mni-Mtei'];
    if (mni === undefined) throw new Error('no mni-Mtei output');
    const day = (out: string): string | undefined => {
      const languages = { ...node.raw.languages, 'mni-Mtei': { ...mni, relativeTime: { ...mni.relativeTime, out } } };
      return judge({ ...node.raw, languages }, codes, { cldr, reference: node.raw })['mni-Mtei']?.relativeTime.verdict;
    };
    expect(mni.relativeTime.out).toBe('+৩ d');
    expect(day('+৩ d')).toBe('mismatch');
    expect(day('+꯳ d')).toBe('cldrRoot');
  });

  it('are judged in a date too: mni-Mtei’s root pattern is its own only in its default digits', () => {
    const mni = node.raw.languages['mni-Mtei'];
    if (mni === undefined) throw new Error('no mni-Mtei output');
    const date = (out: string): string | undefined => {
      const languages = { ...node.raw.languages, 'mni-Mtei': { ...mni, date: { ...mni.date, claimed: true, out } } };
      return judge({ ...node.raw, languages }, codes, { cldr, reference: node.raw })['mni-Mtei']?.date.verdict;
    };
    expect(date('꯲꯰꯲꯶ M01 ꯱꯵')).toBe('own');
    expect(date('২০২৬ M01 ১৫')).toBe('rootFallback');
    expect(date('2026 M01 15')).toBe('rootFallback');
  });
});

describe('Hebrew’s list before a Latin item', () => {
  it('is its own as ICU writes it, with the hyphen, and a mismatch as CLDR’s pattern filled in, which FormatJS prints', () => {
    const he = node.raw.languages['he'];
    if (he === undefined) throw new Error('no he output');
    const list = (out: [string, string]): string | undefined => {
      const languages = { ...node.raw.languages, he: { ...he, list: { ...he.list, out } } };
      return judge({ ...node.raw, languages }, codes, { cldr, reference: node.raw })['he']?.list.verdict;
    };
    expect(he.list.out).toEqual(['A ו-B', 'A, B ו-C']);
    expect(list(['A ו-B', 'A, B ו-C'])).toBe('own');
    expect(list(['A וB', 'A, B וC'])).toBe('mismatch');
  });
});

describe('a format-data set held to the pinned FormatJS', () => {
  /** Node's run with `de`'s output for `set` replaced: what a FormatJS that prints otherwise would print. */
  const formatjsWith = (set: 'number' | 'date' | 'relativeTime' | 'list', claimed: boolean, out: unknown): typeof node.raw => {
    const de = node.raw.languages['de'];
    if (de === undefined) throw new Error('no de output');
    return { ...node.raw, languages: { ...node.raw.languages, de: { ...de, [set]: { ...de[set], claimed, out } } } };
  };
  const other = { number: '1', date: '2', relativeTime: '3', list: ['4', '5'] } as const;

  it('keeps every verdict where FormatJS prints what the engine prints', () => {
    expect(judge(node.raw, codes, { cldr, reference: node.raw, formatjs: node.raw })).toEqual(nodeJudged);
  });

  it.each(['number', 'date', 'relativeTime', 'list'] as const)('is a mismatch where FormatJS prints another %s, and only that set', (set) => {
    expect(nodeJudged['de']?.[set].verdict).toBe('own');
    const judged = judge(node.raw, codes, { cldr, reference: node.raw, formatjs: formatjsWith(set, true, other[set]) });
    expect(judged['de']?.[set].verdict).toBe('mismatch');
    expect({ ...judged, de: { ...judged['de'], [set]: nodeJudged['de']?.[set] } }).toEqual(nodeJudged);
  });

  it('keeps its verdict where FormatJS does not claim the language for the set', () => {
    expect(judge(node.raw, codes, { cldr, reference: node.raw, formatjs: formatjsWith('date', false, '2') })).toEqual(nodeJudged);
  });

  it('judges against CLDR alone the date set of a language whose date locale DATE_CALENDARS names', () => {
    // FormatJS prints only the Gregorian calendar, so fa's dates keep the engine's Persian calendar wherever its
    // Gregorian sample matches CLDR; de's date set, with no calendar named, is still held to FormatJS.
    const other = (code: string): typeof node.raw => {
      const l = node.raw.languages[code];
      if (l === undefined) throw new Error(`no ${code} output`);
      return { ...node.raw, languages: { ...node.raw.languages, [code]: { ...l, date: { ...l.date, claimed: true, out: '2' } } } };
    };
    expect(nodeJudged['fa']?.date.verdict).toBe('own');
    const fa = judge(node.raw, codes, { cldr, reference: node.raw, formatjs: other('fa'), calendarDates: new Set(['fa']) });
    expect(fa['fa']?.date).toEqual(nodeJudged['fa']?.date);
    const de = judge(node.raw, codes, { cldr, reference: node.raw, formatjs: other('de'), calendarDates: new Set(['fa']) });
    expect(de['de']?.date.verdict).toBe('mismatch');
    // The exception covers fa's date set alone: its list, which FormatJS prints otherwise here, is still held to it.
    const l = node.raw.languages['fa'];
    if (l === undefined) throw new Error('no fa output');
    const faList = { ...node.raw, languages: { ...node.raw.languages, fa: { ...l, list: { ...l.list, claimed: true, out: ['4', '5'] as const } } } };
    const list = judge(node.raw, codes, { cldr, reference: node.raw, formatjs: faList, calendarDates: new Set(['fa']) });
    expect(list['fa']?.list.verdict).toBe('mismatch');
  });

  it('names fa, azb, ps and th for the calendar exception, from DATE_CALENDARS through each date locale', () => {
    expect([...calendarDates(codes)].sort()).toEqual(['azb', 'fa', 'ps', 'th']);
  });

  it('folds U+202F in a date, as the CLDR comparison does', () => {
    const de = node.raw.languages['de'];
    const spaced = (de?.date.out ?? '').replace(/ /g, ' ');
    expect(spaced).not.toBe(de?.date.out);
    expect(judge(node.raw, codes, { cldr, reference: node.raw, formatjs: formatjsWith('date', true, spaced) })).toEqual(nodeJudged);
  });
});

describe("the month-name rule (decisions.md PD-52's exception)", () => {
  const PLACEHOLDERS = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [String(i + 1), `M${String(i + 1).padStart(2, '0')}`]));
  const de = snapshot.codes['de'];
  if (de?.locale === null || de === undefined) throw new Error('the snapshot has no de');
  /** A fixture language: German's data, with root's month names. */
  const fixture: CldrSnapshot = {
    ...snapshot,
    codes: {
      ...snapshot.codes,
      qaa: { ...de, localeName: 'qaa', locale: { ...de.locale, cldrLocale: 'qaa', months: [PLACEHOLDERS, PLACEHOLDERS, PLACEHOLDERS, PLACEHOLDERS] } },
    },
  };

  it('marks date missing for a language whose month names are M01–M12, and nothing else', () => {
    expect(cldrFlags(cldrFromSnapshot(fixture), 'qaa')).toEqual({
      plural: true,
      number: true,
      date: false,
      relativeTime: true,
      list: true,
    });
    expect(cldrFlags(cldr, 'de').date).toBe(true);
  });

  it('marks it on one placeholder in any of the four contexts', () => {
    const one = { ...de.locale, months: [de.locale?.months[0] ?? {}, de.locale?.months[1] ?? {}, de.locale?.months[2] ?? {}, { ...de.locale?.months[3], '7': 'M07' }] };
    const snap: CldrSnapshot = { ...snapshot, codes: { ...snapshot.codes, qaa: { ...de, localeName: 'qaa', locale: one as NonNullable<typeof de.locale> } } };
    expect(cldrFlags(cldrFromSnapshot(snap), 'qaa').date).toBe(false);
  });

  it('is what the writer puts in the registry', () => {
    const yamlText = [
      'languages:',
      '  - code: qaa',
      '    name: Fixture',
      '    native_name: Fixture',
      '    tier: 3',
      '    script: Latn',
      '    direction: ltr',
      '    glotlid: qaa_Latn',
      '    lid: on',
      'pseudo: []',
      'excluded: []',
      '',
    ].join('\n');
    const results = new Map<Engine, ProbeResult>(
      ENGINES.map((engine) => [
        engine,
        {
          engine,
          build: `${engine} fixture`,
          measuredAt: '2026-09-28T00:00:00.000Z',
          verdicts: { qaa: Object.fromEntries(CAPABILITY_SETS.map((set) => [set, 'own'])) },
        } as unknown as ProbeResult,
      ]),
    );
    const written = parse(writeProbe(yamlText, cldrFromSnapshot(fixture), results)) as {
      languages: { cldr: Record<string, boolean> }[];
    };
    expect(written.languages[0]?.cldr).toEqual({ plural: true, number: true, date: false, relativeTime: true, list: true });
  });
});

describe('a Hermes record', () => {
  const run = (defaultLocale: string, measuredAt: string): HermesRun => ({
    engine: 'hermes-ios',
    build: node.build,
    measuredAt,
    wallMs: 1,
    raw: { ...node.raw, defaultLocale },
    registered: {},
    formatjs: { '@formatjs/intl-locale': '5.5.3' },
  });
  const first = run('en-TH', '2026-01-15T10:00:00.000Z');
  const second = run('ar-EG', '2026-01-15T10:09:00.000Z');

  it('is measured when the later of its two runs ended on the device, however often it is judged', () => {
    const judged = judgeRuns(first, second, cldr);
    expect(judged.measuredAt).toBe('2026-01-15T10:09:00.000Z');
    expect(judgeRuns(second, first, cldr).measuredAt).toBe('2026-01-15T10:09:00.000Z');
    expect(JSON.stringify(judgeRuns(first, second, cldr))).toBe(JSON.stringify(judged));
  }, PROBE_TIMEOUT_MS);

  it('names the FormatJS its two runs were on, and is refused from runs on two', () => {
    const judged = judgeRuns(first, second, cldr);
    const committed = JSON.parse(serializeCommittedProbe(judged)) as { formatjs?: unknown };
    expect(committed.formatjs).toEqual({ '@formatjs/intl-locale': '5.5.3' });
    const moved = { ...second, formatjs: { '@formatjs/intl-locale': '5.5.4' } };
    expect(() => judgeRuns(first, moved, cldr)).toThrow(/5\.5\.3.* is not .*5\.5\.4/);
  }, PROBE_TIMEOUT_MS);

  it('is refused from a run that does not say when it ended', () => {
    const undated = { ...first, measuredAt: undefined } as unknown as HermesRun;
    expect(() => judgeRuns(undated, second, cldr)).toThrow(/measuredAt/);
  }, PROBE_TIMEOUT_MS);
});

describe('the Hermes driver, off the device', () => {
  const answer = (code: string, over: Partial<Answer> = {}): Answer => ({
    raw: { ...node.raw, languages: { [code]: node.raw.languages[code] } } as Answer['raw'],
    registered: { plural: [code] },
    deviceDefault: 'en-TH',
    hermes: { Build: 'Release' },
    osVersion: '26.0',
    ms: 100,
    ...over,
  });

  it('reads a run’s platform and options, and Metro’s own port where none is given', () => {
    expect(runArguments(['ios', '--app', 'com.example.app', '--out', 'run.json', '--cldr', 'cldr', '--formatjs', 'app/node_modules'])).toEqual({
      os: 'ios',
      metro: 'http://127.0.0.1:8081',
      appId: 'com.example.app',
      out: 'run.json',
      cldr: 'cldr',
      formatjs: 'app/node_modules',
      device: undefined,
    });
    expect(runArguments(['android', '--metro', 'http://127.0.0.1:9090', '--device', 'Pixel', '--app', 'a', '--out', 'o', '--cldr', 'c', '--formatjs', 'f'])).toMatchObject({
      os: 'android',
      metro: 'http://127.0.0.1:9090',
      device: 'Pixel',
    });
  });

  it('refuses a run with no platform, another platform, or a missing option', () => {
    expect(() => runArguments(['--app', 'a', '--out', 'o', '--cldr', 'c'])).toThrow('run <ios|android>');
    expect(() => runArguments(['windows', '--app', 'a', '--out', 'o', '--cldr', 'c'])).toThrow('run <ios|android>');
    expect(() => runArguments(['ios', '--out', 'o', '--cldr', 'c'])).toThrow('--app is required');
    expect(() => runArguments(['ios', '--app', 'a', '--cldr', 'c'])).toThrow('--out is required');
    expect(() => runArguments(['ios', '--app', 'a', '--out', 'o'])).toThrow('--cldr is required');
    expect(() => runArguments(['ios', '--app', 'a', '--out', 'o', '--cldr', 'c'])).toThrow('--formatjs is required');
    expect(() => runArguments(['ios', '--app', 'a', '--out', 'o', '--cldr', 'c', '--formatjs', 'f', '--device'])).toThrow('--device is required');
  });

  it('reads a judging’s two runs wherever its options stand, and refuses one run or three', () => {
    expect(judgeArguments(['--cldr', 'cldr', 'en.json', '--out', 'hermes.json', 'ar.json'])).toEqual({
      cldr: 'cldr',
      out: 'hermes.json',
      files: ['en.json', 'ar.json'],
    });
    expect(() => judgeArguments(['--cldr', 'c', '--out', 'o', 'en.json'])).toThrow('two runs');
    expect(() => judgeArguments(['--cldr', 'c', '--out', 'o', 'a.json', 'b.json', 'c.json'])).toThrow('two runs');
    expect(() => judgeArguments(['--out', 'o', 'a.json', 'b.json'])).toThrow('--cldr is required');
  });

  it('reads back the answers a stopped run kept, and none from an empty file', () => {
    const kept = keptAnswers(`${JSON.stringify(['de', answer('de')])}\n${JSON.stringify(['fr', answer('fr', { ms: 7 })])}\n`);
    expect([...kept.keys()]).toEqual(['de', 'fr']);
    expect(kept.get('fr')?.ms).toBe(7);
    expect(keptAnswers('').size).toBe(0);
  });

  it('makes one run of every code’s answer: each language’s own row, the times summed, the given end', () => {
    const probed = new Map([
      ['de', answer('de')],
      ['fr', answer('fr', { ms: 250 })],
    ]);
    const made = assembleRun({ os: 'ios', appId: 'com.example.app', measuredAt: '2026-01-15T10:00:00.000Z', formatjs: { '@formatjs/intl-locale': '5.5.3' } }, ['de', 'fr'], probed);
    expect(made.engine).toBe('hermes-ios');
    expect(made.measuredAt).toBe('2026-01-15T10:00:00.000Z');
    expect(made.formatjs).toEqual({ '@formatjs/intl-locale': '5.5.3' });
    expect(made.wallMs).toBe(350);
    expect(made.raw.registryCodes).toBe(2);
    expect(made.raw.defaultLocale).toBe('en-TH');
    expect(made.raw.languages).toEqual({ de: node.raw.languages['de'], fr: node.raw.languages['fr'] });
    expect(made.registered).toEqual({ de: { plural: ['de'] }, fr: { plural: ['fr'] } });
    expect(made.build).toContain('hermes {"Build":"Release"} on ios 26.0 (com.example.app:');
  });

  it('refuses a run with a code unanswered, two device languages, or two builds', () => {
    const one = new Map([['de', answer('de')]]);
    expect(() => assembleRun({ os: 'ios', appId: 'a', measuredAt: 'now', formatjs: {} }, ['de', 'fr'], one)).toThrow('no answer for fr');
    const moved = new Map([...one, ['fr', answer('fr', { deviceDefault: 'ar-EG' })]]);
    expect(() => assembleRun({ os: 'ios', appId: 'a', measuredAt: 'now', formatjs: {} }, ['de', 'fr'], moved)).toThrow(/the run saw .*en-TH.*ar-EG/);
    const rebuilt = new Map([...one, ['fr', answer('fr', { osVersion: '26.1' })]]);
    expect(() => assembleRun({ os: 'ios', appId: 'a', measuredAt: 'now', formatjs: {} }, ['de', 'fr'], rebuilt)).toThrow(/the run saw .*26\.0.*26\.1/);
  });
});

describe('the Hermes calendars command, off the device', () => {
  const instant = Date.parse(CALENDAR_INSTANT);
  /** What Node prints for `locale`, as a device sample. */
  const sample = (locale: string, options: Intl.DateTimeFormatOptions): CalendarSample => {
    const format = new Intl.DateTimeFormat(locale, options);
    return { options, format: format.format(instant), parts: format.formatToParts(instant) };
  };
  const LOCALES: Readonly<Record<string, string>> = { th: 'th-u-ca-buddhist', fa: 'fa-u-ca-persian', ps: 'ps-u-ca-persian', azb: 'fa-u-ca-persian' };
  /** Each language's answer, from a runtime the app started in that language. */
  const answers = (locales: Record<string, string> = LOCALES, osVersion = '26.5'): Map<string, CalendarAnswer> =>
    new Map(
      Object.entries(locales).map(([code, locale]) => [
        code,
        { hermes: { 'OSS Release Version': '260318099.0.5' }, osVersion, samples: CALENDAR_OPTIONS.map((options) => sample(locale, options)) },
      ]),
    );
  const at = { os: 'ios', appId: 'com.example.app', measuredAt: '2026-01-15T10:00:00.000Z' };

  it('reads its platform and options, the package’s record where no --out is given', () => {
    expect(calendarsArguments(['android', '--app', 'com.example.app'])).toMatchObject({ os: 'android', appId: 'com.example.app', metro: 'http://127.0.0.1:8081', device: undefined });
    expect(calendarsArguments(['ios', '--app', 'a']).out).toMatch(/registry\/probe\/hermes-calendars\.json$/u);
    expect(() => calendarsArguments(['windows', '--app', 'a'])).toThrow('calendars <ios|android>');
    expect(() => calendarsArguments(['ios'])).toThrow('--app is required');
  });

  it('samples th, fa, ps and azb', () => {
    expect(calendarCodes().sort()).toEqual(['azb', 'fa', 'ps', 'th']);
  });

  it('records each language’s date locale, calendar and samples, and the build, from years in the calendar', () => {
    const { platform, wrong } = assembleCalendars(at, calendarCodes(), answers());
    expect(wrong).toEqual([]);
    expect(platform.languages['azb']).toMatchObject({ locale: 'fa', calendar: 'persian' });
    expect(platform.languages['th']?.samples).toHaveLength(CALENDAR_OPTIONS.length);
    expect(platform.build).toBe(
      'hermes {"OSS Release Version":"260318099.0.5"} on ios 26.5 (com.example.app: ./react-native entry, the package\'s formatDate and formatDateToParts)',
    );
  });

  it('judges a Gregorian year wrong, and a language with no samples', () => {
    const { wrong } = assembleCalendars(at, calendarCodes(), answers({ th: 'th-u-ca-gregory', fa: 'fa-u-ca-gregory', azb: 'fa-u-ca-persian' }));
    expect(wrong.map((line) => line.split(' ')[0]).sort()).toEqual(['fa', 'fa', 'ps:', 'th', 'th']);
    expect(wrong.find((line) => line.startsWith('th '))).toMatch(/not the buddhist year 2569$/u);
  });

  it('refuses answers from two builds', () => {
    const moved = new Map([...answers(), ['fa', [...answers({ fa: LOCALES['fa']! }, '26.6').values()][0]!]]);
    expect(() => assembleCalendars(at, calendarCodes(), moved)).toThrow(/the run saw .*26\.5.*26\.6/);
  });

  it('reads Android’s yearName as the year', () => {
    const named = answers();
    const fa = named.get('fa')!;
    named.set('fa', { ...fa, samples: fa.samples.map((s) => ({ ...s, parts: s.parts.map((part) => (part.type === 'year' ? { ...part, type: 'yearName' } : part)) })) });
    expect(assembleCalendars(at, calendarCodes(), named).wrong).toEqual([]);
  });

  it('writes one platform in place of its own and keeps the other', () => {
    const ios = assembleCalendars(at, calendarCodes(), answers()).platform;
    const android = { ...ios, build: 'android' };
    const both = withPlatform(withPlatform(undefined, 'ios', ios), 'android', android);
    expect(Object.keys(both.platforms).sort()).toEqual(['android', 'ios']);
    expect(withPlatform(both, 'ios', { ...ios, build: 'again' }).platforms).toEqual({ ios: { ...ios, build: 'again' }, android });
    expect(withPlatform({ instant: '2025-01-01T00:00:00.000Z', platforms: { android } }, 'ios', ios).platforms).toEqual({ ios });
  });

  describe('in the app’s runtime, its modules a stand-in for Metro’s', () => {
    interface Module {
      readonly verboseName: string;
      readonly exports: unknown;
    }
    const DATES = 'node_modules/@galanov-and-co/i18n/dist/shared/format/date.js';
    /** The languages whose data the app's loader registered, in order. */
    const loaded: string[] = [];
    /** Prints `printed` once the started language's data is registered, and throws before, as FormatJS does. */
    const dates = {
      formatDate: () => {
        if (loaded.length === 0) throw new Error('Missing locale data');
        return 'printed';
      },
      formatDateToParts: () => [{ type: 'year', value: '2569' }],
    };
    /** The app's modules, the app having started in `starts`; `date` holds the date modules found. */
    const appModules = (starts: string, date: readonly unknown[]): Module[] => [
      { verboseName: 'src/utils/i18n/intl-data.ts', exports: { loadIntlData: (locale: string) => loaded.push(locale) } },
      { verboseName: 'src/utils/i18n/storage.ts', exports: { readStored: () => ({ language: starts }) } },
      { verboseName: 'src/utils/i18n/resolve.ts', exports: { resolveLanguage: (stored: string) => stored } },
      { verboseName: 'src/utils/i18n/provider.tsx', exports: { deviceTags: () => [] } },
      { verboseName: 'src/utils/i18n/mode.ts', exports: { MODE: 'production' } },
      { verboseName: 'Libraries/Utilities/Platform.ios.js', exports: { default: { Version: '26.5' } } },
      ...date.map((exports) => ({ verboseName: DATES, exports })),
    ];
    /** The probe for `code`, run in a realm whose `__r` holds `modules`. */
    const probeIn = (code: string, modules: readonly Module[]): CalendarAnswer => {
      const table = new Map(modules.map((m, id) => [id, { verboseName: m.verboseName, isInitialized: true }]));
      const require = Object.assign((id: number) => modules[id]?.exports, { getModules: () => table });
      const context = createContext({ __r: require, HermesInternal: { getRuntimeProperties: () => ({ 'OSS Release Version': 'x' }) } });
      return JSON.parse(new Script(calendarsProbe('ios', code)).runInContext(context) as string) as CalendarAnswer;
    };

    it('samples the language the app started in, in every option set, its data loaded first', () => {
      loaded.length = 0;
      const answer = probeIn('th', appModules('th', [dates]));
      expect(loaded).toEqual(['th']);
      expect(answer.osVersion).toBe('26.5');
      expect(answer.samples.map(({ options }) => options)).toEqual(CALENDAR_OPTIONS);
      expect(answer.samples[0]).toMatchObject({ format: 'printed', parts: [{ type: 'year', value: '2569' }] });
    });

    it('throws where the app started in another language', () => {
      expect(() => probeIn('th', appModules('fa', [dates]))).toThrow('the app starts in fa, not th');
    });

    it('throws where the app holds no date module, or two, never an empty pass', () => {
      expect(() => probeIn('th', appModules('th', []))).toThrow('the app holds 0 modules');
      expect(() => probeIn('th', appModules('th', [dates, dates]))).toThrow('the app holds 2 modules');
    });

    it('throws where the date module lacks formatDate or formatDateToParts', () => {
      expect(() => probeIn('th', appModules('th', [{ formatDate: dates.formatDate }]))).toThrow('exports no formatDate or formatDateToParts');
      expect(() => probeIn('th', appModules('th', [{ formatDateToParts: dates.formatDateToParts }]))).toThrow('exports no formatDate or formatDateToParts');
    });
  });
});
