/**
 * A Worker's add-on languages print every kept option set as 3.1.0 did (gco-devkit#853): `writeFormatData`'s workerd
 * date data, kept to `KEPT_DATE_OPTIONS`, with no time-zone data, against each language's whole data with FormatJS's
 * golden time-zone data (`kept-dates-reference-child.ts`), in the narrow cases of `kept-dates-cases.ts`. Outside UTC
 * the one difference is the zone's name, which is the engine's offset label in the Worker. One test per group of
 * languages, each in its own reference process, as each takes seconds.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { DateTimeFormat } from '@formatjs/intl-datetimeformat';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { writeFormatData } from '../../src/build/format-data.js';
import { formatDataSets } from '../../src/registry/format-data-sets.js';
import { LANGUAGES } from '../../src/registry/languages.js';
import { dropFormatData, registerFormatData } from '../../src/shared/format-data.js';
import type { FormatData, FormatJsClass } from '../../src/shared/format-data.js';
import { getDateTimeFormat } from '../../src/shared/format/date.js';
import { KEPT_DATE_OPTIONS } from '../../src/shared/format/kept-dates.js';
import { toLocaleTag } from '../../src/shared/locale.js';
import { WALK_TIMEOUT_MS } from '../timeouts.ts';
import { keptCases, printed } from './kept-dates-cases.ts';
import type { KeptCase } from './kept-dates-cases.ts';

const CHILD = fileURLToPath(new URL('./kept-dates-reference-child.ts', import.meta.url));
/** The languages whose date set formats through FormatJS in a Worker: 102. */
const CODES = LANGUAGES.map((l) => l.code).filter((code) => formatDataSets(code, 'workerd').includes('date'));
/** Languages per test: each took 1.4–1.7 s on a 10-core machine, and up to 8.7 s at a load average of 32. */
const GROUP = 17;
const GROUPS = Array.from({ length: Math.ceil(CODES.length / GROUP) }, (_, index) => CODES.slice(index * GROUP, (index + 1) * GROUP));
/**
 * Formatted at every instant in every zone: Armenian, Nepali digits, and Pashto, right to left. A Worker formats a
 * zone's wall time as UTC whatever the language, so the other languages' patterns are tried in UTC; the change's
 * evidence (gco-devkit#854) formatted every language in every zone (`keptCases`'s wide cases).
 */
const DEEP = ['hy', 'ne', 'ps'];

const dir = mkdtempSync(path.join(tmpdir(), 'i18n-kept-dates-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
beforeAll(() => {
  expect(CODES).toHaveLength(102);
  expect(writeFormatData(CODES, 'workerd', dir)).toHaveLength(CODES.length);
}, WALK_TIMEOUT_MS);

interface Compared {
  cases: KeptCase[];
  worker: { text: string; labels: string[] }[];
  reference: string[];
}

/** `codes`' cases, as a Worker prints them, one language loaded at a time, and as the reference process does. */
function compare(codes: readonly string[], deep: readonly string[]): Compared {
  const worker = codes.flatMap((code) => {
    const data = JSON.parse(readFileSync(path.join(dir, `${code}.json`), 'utf8')) as FormatData;
    registerFormatData(code, { date: data.date ?? [] }, { date: DateTimeFormat as unknown as FormatJsClass });
    expect(Object.keys((DateTimeFormat as unknown as { tzData: object }).tzData)).toEqual([]);
    const printings = keptCases([code], KEPT_DATE_OPTIONS, deep).map((c) => printed(getDateTimeFormat(toLocaleTag(c.code), { ...c.options, timeZone: c.zone }), c));
    dropFormatData(code);
    return printings;
  });
  const input = JSON.stringify({ codes, deep, wide: false });
  const reference = JSON.parse(execFileSync(process.execPath, [CHILD], { input, encoding: 'utf8', maxBuffer: 2 ** 30 })) as string[];
  return { cases: keptCases(codes, KEPT_DATE_OPTIONS, deep), worker, reference };
}

/** The cases whose printing differs from the reference's, at most ten, each with both printings. */
function differing({ cases, worker, reference }: Compared, keep: (c: KeptCase) => boolean): string[] {
  expect(reference).toHaveLength(cases.length);
  expect(worker).toHaveLength(cases.length);
  const found: string[] = [];
  cases.forEach((c, index) => {
    if (!keep(c) || worker[index]?.text === reference[index] || found.length >= 10) return;
    found.push(`${c.code} ${JSON.stringify(c.options)} ${c.zone} ${String(c.at)}: ${String(worker[index]?.text)} ≠ ${String(reference[index])}`);
  });
  return found;
}

describe('every kept option set, in every add-on language', () => {
  it.each(GROUPS.map((codes) => [codes.join(' '), codes] as const))(
    'formats as 3.1.0 in UTC, zone names included: %s',
    (_, codes) => {
      expect(differing(compare(codes, []), (c) => c.zone === 'UTC')).toEqual([]);
    },
    WALK_TIMEOUT_MS,
  );
});

describe('every kept option set, in Armenian, Nepali and Pashto', () => {
  const labelFormats = new Map<string, Intl.DateTimeFormat>();
  /** The engine's offset label for `zone` at `at`: what the Worker prints in a zone name's place. */
  function offsetLabel(zone: string, at: number): string {
    const format = labelFormats.get(zone) ?? new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'shortOffset' });
    labelFormats.set(zone, format);
    return format.formatToParts(at).find((part) => part.type === 'timeZoneName')?.value ?? '';
  }
  let compared: Compared = { cases: [], worker: [], reference: [] };
  beforeAll(() => {
    compared = compare(DEEP, DEEP);
  }, WALK_TIMEOUT_MS);

  it('formats as 3.1.0 in six other zones, around their transitions, and in ranges across them, but for the zone’s name', () => {
    expect(differing(compared, (c) => c.zone !== 'UTC')).toEqual([]);
  });

  it('prints the engine’s offset label wherever 3.1.0 printed a zone’s name outside UTC', () => {
    const wrong: string[] = [];
    compared.cases.forEach((c, index) => {
      if (c.zone === 'UTC') return;
      const expected = [offsetLabel(c.zone, c.at), ...(c.end === undefined ? [] : [offsetLabel(c.zone, c.end)])];
      for (const label of compared.worker[index]?.labels ?? []) if (!expected.includes(label) && wrong.length < 10) wrong.push(`${c.code} ${c.zone} ${label}`);
    });
    expect(wrong).toEqual([]);
    expect(compared.worker.filter((w, index) => compared.cases[index]?.zone !== 'UTC' && w.labels.length > 0).length).toBeGreaterThan(0);
  });
});
