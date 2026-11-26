/**
 * The month-name exception's control (decisions.md PD-52) in Node: a fixture registry with `ny`'s `cldr.date` set
 * true, and `ny`'s own CLDR 48 date data (`ny-own-date.ts`) where the pinned FormatJS has none, so it loads, prints
 * "2026 M01 15", and the root-pattern assert throws naming `ny` and `date`. The exception itself (`ny`'s date is its
 * proxy's, and nothing throws) is in `root-pattern.integration.test.ts`.
 */
import { describe, expect, it, vi } from 'vitest';

import type * as CarriedDataModule from '../../src/build/carried-data.js';
import { loadFormatData } from '../../src/build/format-data.js';
import { formatDataSets } from '../../src/registry/format-data-sets.js';
import type * as FormatGeneratedModule from '../../src/registry/format.generated.js';
import { formatDate } from '../../src/shared/format/date.js';
import { toLocaleTag } from '../../src/shared/locale.js';
import { DATE_OPTIONS, DAY } from './cases.ts';
import { NY_OWN_DATE_FILE } from './ny-own-date.ts';

vi.mock('../../src/registry/format.generated.js', async (importOriginal) => {
  const actual = await importOriginal<typeof FormatGeneratedModule>();
  const ny = actual.FORMAT_PROXIES['ny'];
  // Bit 2 is `date` (DATA_SETS order): clearing it says CLDR has ny's own date.
  return { ...actual, FORMAT_PROXIES: { ...actual.FORMAT_PROXIES, ny: [ny?.[0] ?? null, (ny?.[1] ?? 0) & ~4] } };
});

// The fixture as if the package carried it: `readPayload` reads a carried file where the install has none.
vi.mock('../../src/build/carried-data.js', async (importOriginal) => {
  const actual = await importOriginal<typeof CarriedDataModule>();
  return {
    ...actual,
    carriedDataFile: (pkg: string, code: string) =>
      pkg === '@formatjs/intl-datetimeformat' && code === 'ny' ? NY_OWN_DATE_FILE : actual.carriedDataFile(pkg, code),
  };
});

describe('ny’s date in Node, with its own CLDR date data (the fixture registry)', () => {
  it('loads ny’s own date data, which prints the root pattern, and the assert throws naming ny and date', async () => {
    expect(formatDataSets('ny', 'node')).toContain('date');
    await expect(loadFormatData('ny')).rejects.toThrow('ny: the date set prints the ICU root pattern "2026 M01 15"');
    expect(formatDate(DAY, toLocaleTag('ny'), DATE_OPTIONS)).toMatch(/M01/);
  });
});
