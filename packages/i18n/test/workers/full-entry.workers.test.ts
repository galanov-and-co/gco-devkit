/**
 * `./workers`, the entry that carries the FormatJS classes, formats a language workerd lacks data for as it did
 * before `./workers/lean` existed: `ne` (Tier 1) and `haw`, every set, pinned as printed at gco-devkit 4652c66f.
 */
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';

import { formatDataSets } from '../../src/registry/format-data-sets.js';
import { formatDate } from '../../src/shared/format/date.js';
import { formatList } from '../../src/shared/format/list.js';
import { formatNumber } from '../../src/shared/format/number.js';
import { formatRelativeTime } from '../../src/shared/format/relative-time.js';
import { toLocaleTag } from '../../src/shared/locale.js';
import { catalogFor } from '../../src/workers/index.js';
import { DATE_OPTIONS, DAY, HAW_DATE, NUMBER } from '../format-data/cases.ts';

const PINNED = {
  ne: { title: 'Welcome to the library', number: '१२,३४,५६७.८९१', date: '२०२६ जनवरी १५', relativeTime: '३ दिनमा', list: 'A, B र C' },
  haw: { title: 'Welcome to the library', number: '1,234,567.891', date: HAW_DATE, relativeTime: '+3 d', list: 'A, B, C' },
};

describe('the ./workers entry', () => {
  it.each(Object.entries(PINNED))('formats %s, which loads format data in workerd, byte for byte as before', async (code, pinned) => {
    const tag = toLocaleTag(code);
    expect(formatDataSets(code, 'workerd')).not.toEqual([]);
    const t = (await catalogFor(env, tag, { mode: 'production' })) as unknown as (key: string) => string;
    expect({
      title: t('title'),
      number: formatNumber(NUMBER, tag),
      date: formatDate(DAY, tag, DATE_OPTIONS),
      relativeTime: formatRelativeTime({ value: 3, unit: 'day' }, tag),
      list: formatList(['A', 'B', 'C'], tag),
    }).toEqual(pinned);
  });
});
