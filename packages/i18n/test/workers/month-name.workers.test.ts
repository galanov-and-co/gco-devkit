/**
 * The month-name exception's control (decisions.md PD-52) in the fixture Worker: a fixture registry with `ny`'s
 * `cldr.date` set true, and `ny`'s own CLDR date data served at `/_i18n/intl/ny.json`, so `catalogFor` loads it; it
 * prints "2026 M01 15", and the root-pattern assert throws naming `ny` and `date`. The exception itself is in
 * `format-data.workers.test.ts`.
 */
import { env } from 'cloudflare:workers';
import { describe, expect, inject, it, vi } from 'vitest';

import { formatDataSets } from '../../src/registry/format-data-sets.js';
import type * as FormatGeneratedModule from '../../src/registry/format.generated.js';
import { toLocaleTag } from '../../src/shared/locale.js';
import type { AssetsEnv } from '../../src/workers/catalog-for.js';
import { catalogFor } from '../../src/workers/index.js';

vi.mock('../../src/registry/format.generated.js', async (importOriginal) => {
  const actual = await importOriginal<typeof FormatGeneratedModule>();
  const ny = actual.FORMAT_PROXIES['ny'];
  // Bit 2 is `date` (DATA_SETS order): clearing it says CLDR has ny's own date.
  return { ...actual, FORMAT_PROXIES: { ...actual.FORMAT_PROXIES, ny: [ny?.[0] ?? null, (ny?.[1] ?? 0) & ~4] } };
});

describe('ny’s date in workerd, with its own CLDR date data (the fixture registry)', () => {
  it('loads ny’s own date data, which prints the root pattern, and catalogFor throws naming ny and date', async () => {
    expect(formatDataSets('ny', 'workerd')).toContain('date');
    const served: AssetsEnv = {
      ASSETS: {
        fetch: (request) =>
          new URL(request.url).pathname === '/_i18n/intl/ny.json'
            ? Promise.resolve(Response.json(inject('assets').nyOwnDate))
            : env.ASSETS.fetch(request),
      },
    };
    await expect(catalogFor(served, toLocaleTag('ny'), { mode: 'production' })).rejects.toThrow(
      'ny: the date set prints the ICU root pattern "2026 M01 15"',
    );
  });
});
