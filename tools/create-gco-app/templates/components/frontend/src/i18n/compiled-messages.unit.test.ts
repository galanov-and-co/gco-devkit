/**
 * The catalogs actually reach the compiled runtime.
 *
 * ## The failure this exists for
 *
 * Paraglide is a compiler, and its compiler is quiet. Give it a
 * `project.inlang/settings.json` with no `modules` entry, or with the plugin's
 * settings key misspelled — `plugin.inlang.messageFormat` is easy to get wrong,
 * and `@inlang/plugin-icu-messageformat-1` wants
 * `plugin.inlang.icu-messageformat-1` — and it prints
 * "Successfully compiled inlang project", exits 0, and emits **zero message
 * functions**. Measured, not assumed. `astro build` then succeeds, `astro check`
 * is clean, and the site ships with every string missing or falling back.
 *
 * The exit code cannot tell that apart from success. A COUNT can, which is why
 * the first assertion is a count and not a spot check of one key.
 *
 * ## What it does not cover
 *
 * Whether a non-default locale's catalog has the same keys — that is catalog
 * parity, a separate gate, and the only detector of an untranslated locale.
 * Paraglide silently falls back to the base locale for a missing key, with a
 * green build and a clean `astro check`.
 *
 * Requires `src/paraglide/` to exist. `pnpm i18n:compile` builds it and
 * `prepare` runs that after every install.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { DEFAULT_LOCALE } from '@/i18n/locales.ts';
import { m } from '@/paraglide/messages.js';

/** The compiled message functions, keyed by catalog key. */
const messages = m as unknown as Record<string, (inputs?: Record<string, unknown>) => string>;

/** Catalog keys, minus the `$schema` pointer the format carries. */
const catalogKeys = Object.keys(
  JSON.parse(
    readFileSync(
      path.resolve(import.meta.dirname, '..', '..', 'messages', `${DEFAULT_LOCALE}.json`),
      'utf-8',
    ),
  ) as Record<string, unknown>,
).filter((key) => !key.startsWith('$'));

describe('the compiled message runtime', () => {
  it('has more than zero message functions', () => {
    expect(Object.keys(messages).length).toBeGreaterThan(0);
  });

  it('was compiled from a catalog that has keys', () => {
    // Denominator: without this, an empty catalog would make every assertion
    // below vacuously true.
    expect(catalogKeys.length).toBeGreaterThan(0);
  });

  it('exposes a function for every key in the default catalog', () => {
    for (const key of catalogKeys) {
      expect(typeof messages[key], `no compiled message for catalog key "${key}"`).toBe('function');
    }
  });

  it('exposes no function that no catalog key declares', () => {
    // A stale `src/paraglide/` outliving a deleted key looks like a working
    // build until the key is referenced again.
    expect(Object.keys(messages).sort()).toEqual([...catalogKeys].sort());
  });
});
