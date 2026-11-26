/**
 * A format_locale with a `-u-nu-` key (mni-Mtei → en-u-nu-mtei, decision 78) registers its data under the locale
 * without the key: FormatJS matches a locale by its language and reads `nu` from the tag, and a `-u-` locale among its
 * available locales breaks its matcher for every later formatter of the class. Its own file, so no other test has
 * registered a language with these classes.
 */
import { DateTimeFormat } from '@formatjs/intl-datetimeformat';
import ListFormat from '@formatjs/intl-listformat';
import { NumberFormat } from '@formatjs/intl-numberformat';
import RelativeTimeFormat from '@formatjs/intl-relativetimeformat';
import { describe, expect, it } from 'vitest';

import { readFormatData } from '../../src/build/format-data.js';
import { formatDataSets } from '../../src/registry/format-data-sets.js';
import { formatDate } from '../../src/shared/format/date.js';
import { formatList } from '../../src/shared/format/list.js';
import { formatNumber } from '../../src/shared/format/number.js';
import { formatRelativeTime } from '../../src/shared/format/relative-time.js';
import { dropFormatData, registerFormatData } from '../../src/shared/format-data.js';
import type { FormatJsClass } from '../../src/shared/format-data.js';
import { toLocaleTag } from '../../src/shared/locale.js';
import { WALK_TIMEOUT_MS } from '../timeouts.ts';
import { DAY } from './cases.ts';

const CLASSES = {
  number: NumberFormat as unknown as FormatJsClass,
  date: DateTimeFormat as unknown as FormatJsClass,
  relativeTime: RelativeTimeFormat as unknown as FormatJsClass,
  list: ListFormat as unknown as FormatJsClass,
};
const register = (code: string): void => registerFormatData(code, readFormatData(code, formatDataSets(code, 'workerd')), CLASSES);
const printed = (code: string): string[] => {
  const tag = toLocaleTag(code);
  return [
    formatNumber(1234.5, tag),
    formatDate(DAY, tag, { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' }),
    formatRelativeTime({ value: 3, unit: 'day' }, tag),
    formatList(['a', 'b', 'c'], tag),
  ];
};

describe('a format_locale with a -u-nu- key', () => {
  it(
    'formats in Meetei digits, and every language registered after it still formats in each set, before and after it is dropped',
    () => {
      register('mni-Mtei');
      const meetei = printed('mni-Mtei');
      expect(meetei[0]).toMatch(/[꯰-꯹]/u);
      expect(meetei[1]).toMatch(/[꯰-꯹]/u);
      register('hy');
      expect(printed('hy')).toHaveLength(4);
      dropFormatData('mni-Mtei');
      register('ig');
      expect(printed('ig')).toHaveLength(4);
      expect(printed('hy')).toHaveLength(4);
    },
    WALK_TIMEOUT_MS,
  );
});
