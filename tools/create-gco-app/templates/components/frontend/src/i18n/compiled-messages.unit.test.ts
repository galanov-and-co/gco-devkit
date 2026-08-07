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

/** The default locale's catalog, minus the `$schema` pointer the format carries. */
const catalog = Object.fromEntries(
  Object.entries(
    JSON.parse(
      readFileSync(
        path.resolve(import.meta.dirname, '..', '..', 'messages', `${DEFAULT_LOCALE}.json`),
        'utf-8',
      ),
    ) as Record<string, unknown>,
  ).filter(([key]) => !key.startsWith('$')),
);

/** Catalog keys. */
const catalogKeys = Object.keys(catalog);

/** `{name}` — the placeholder syntax `portfolio/rules/i18n.md` §3 fixes the catalog to. */
const PLACEHOLDER = /\{(\w+)\}/g;

/** Every catalog key carrying at least one placeholder, with those placeholders' names. */
const interpolatedKeys = catalogKeys
  .map((key) => ({
    key,
    inputs: [...String(catalog[key]).matchAll(PLACEHOLDER)].map((match) => match[1] ?? ''),
  }))
  .filter((entry) => entry.inputs.length > 0);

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

  it('has at least one interpolated message to resolve', () => {
    // Denominator for the case below. A catalog with no placeholders left in it
    // would make that assertion pass over an empty loop, which is exactly the
    // shape of a guard that quietly stops guarding.
    expect(interpolatedKeys.length).toBeGreaterThan(0);
  });

  /**
   * Placeholders actually SUBSTITUTE, through the runtime the app mounts.
   *
   * `portfolio/rules/i18n.md` §3 fixes the catalog at single-brace `{name}` and pairs
   * that with a test resolving an interpolated message through the real
   * instance — because the delimiter failure is silent in both directions. The
   * assertions above cannot see it: they check that a function EXISTS per key,
   * so a runtime that returned `"{title} — preview image"` verbatim passes every
   * one of them, and so do `astro build`, `astro check` and `seo:check`. What
   * ships is a page whose `og:image:alt` reads literally `{title}`.
   *
   * The realistic way in is writing `{{title}}` — the mobile runtime's default
   * delimiter, and the catalogs are meant to be portable between the two.
   * Paraglide treats those braces as text, emits a zero-argument function, and
   * says nothing.
   *
   * Driven off the catalog rather than off one named key, so a message added
   * later is covered the day it is added.
   */
  it('substitutes every placeholder its catalog declares', () => {
    for (const { key, inputs } of interpolatedKeys) {
      const resolve = messages[key];
      expect(typeof resolve, `no compiled message for catalog key "${key}"`).toBe('function');

      const sentinels = Object.fromEntries(
        inputs.map((input) => [input, `sentinel-${input}-value`]),
      );
      const resolved = resolve?.(sentinels) ?? '';

      for (const input of inputs) {
        expect(resolved, `"${key}" dropped its "${input}" argument`).toContain(sentinels[input]);
        expect(resolved, `"${key}" left "{${input}}" unsubstituted`).not.toContain(`{${input}}`);
      }
    }
  });
});
