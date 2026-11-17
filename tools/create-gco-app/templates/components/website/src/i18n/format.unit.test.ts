import { toLocaleTag } from '@galanov-and-co/i18n';
import { describe, expect, it } from 'vitest';

import {
  createComparator,
  formatCurrency,
  formatDate,
  formatDateToParts,
  formatList,
  formatNumber,
  formatRelativeTime,
} from './format.ts';

const DE = toLocaleTag('de-DE');

describe('format boundary', () => {
  it('forwards the explicit locale through every formatting re-export', () => {
    expect(formatNumber(1234.5, DE)).toBe('1.234,5');
    expect(formatCurrency({ amount: 1999, currency: 'EUR' }, DE)).toBe('19,99\u00a0€');
    expect(formatDate(0, DE, { timeZone: 'UTC', dateStyle: 'medium' })).toBe('01.01.1970');
    expect(
      formatDateToParts(0, DE, { timeZone: 'UTC' })
        .map((part) => part.value)
        .join(''),
    ).toBe('1.1.1970');
    expect(formatList(['eins', 'zwei'], DE)).toBe('eins und zwei');
    expect(formatRelativeTime({ value: -1, unit: 'day' }, DE)).toBe('vor 1 Tag');
    expect(['z', 'ä'].sort(createComparator(DE))).toEqual(['ä', 'z']);
  });
});
