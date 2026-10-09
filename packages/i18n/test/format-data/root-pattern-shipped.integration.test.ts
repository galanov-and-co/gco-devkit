/**
 * The root-pattern guarantee for every language a product ships through FormatJS dates (step 13.14's S6 diagnosis):
 * the assert reads each one's registered month names instead of constructing a `DateTimeFormat`, and a probe of each
 * agrees that none prints the ICU root pattern. Its own file, so no other test has registered or asserted a language.
 */
import { DateTimeFormat } from '@formatjs/intl-datetimeformat';
import { describe, expect, it } from 'vitest';

import { readFormatData } from '../../src/build/format-data.js';
import { formatDataSets } from '../../src/registry/format-data-sets.js';
import { resolveFormatLocale } from '../../src/registry/format-locale.js';
import { LANGUAGES } from '../../src/registry/languages.js';
import { registerFormatData } from '../../src/shared/format-data.js';
import type { FormatJsClass } from '../../src/shared/format-data.js';
import { toLocaleTag } from '../../src/shared/locale.js';
import { assertNoRootPattern } from '../../src/shared/root-pattern.js';
import { DAY } from './cases.ts';
import { WALK_TIMEOUT_MS } from '../timeouts.ts';

const PROBE_OPTIONS = { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' } as const;

describe('the root-pattern assert over every language whose workerd date formats through FormatJS', () => {
  it(
    'passes each without constructing a DateTimeFormat, and a probe of each prints no root pattern',
    () => {
      const shipped = LANGUAGES.map((l) => l.code).filter((code) => formatDataSets(code, 'workerd').includes('date'));
      expect(shipped).toHaveLength(102);
      let constructed = 0;
      const Class = new Proxy(DateTimeFormat, {
        construct(target, args, newTarget) {
          constructed += 1;
          return Reflect.construct(target, args, newTarget) as object;
        },
      }) as unknown as FormatJsClass;
      const printed: Record<string, string> = {};
      for (const code of shipped) {
        registerFormatData(code, readFormatData(code, ['date']), { date: Class });
        assertNoRootPattern(toLocaleTag(code));
        printed[code] = new DateTimeFormat(resolveFormatLocale(code, 'date'), PROBE_OPTIONS).format(DAY);
      }
      expect(constructed).toBe(0);
      expect(Object.keys(printed)).toHaveLength(102);
      expect(Object.entries(printed).filter(([, date]) => /M\d\d/.test(date))).toEqual([]);
    },
    WALK_TIMEOUT_MS,
  );
});
