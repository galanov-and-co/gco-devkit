import { describe, expect, it } from 'vitest';

import { assertNoFallback, noI18nFallback } from './no-fallback.ts';

describe('no i18n fallback', () => {
  it('passes a config without one', () => {
    expect(() => assertNoFallback({})).not.toThrow();
    expect(() => assertNoFallback(undefined)).not.toThrow();
  });

  it('refuses a fallback, naming its languages', () => {
    expect(() => assertNoFallback({ fallback: { fr: 'en' } })).toThrow(
      'i18n.fallback is not allowed (fr)',
    );
  });

  it('runs on the config Astro resolved', () => {
    const hook = noI18nFallback().hooks['astro:config:done'] as unknown as (options: {
      config: { i18n: { fallback?: Record<string, string> } };
    }) => void;
    expect(() => hook({ config: { i18n: {} } })).not.toThrow();
    expect(() => hook({ config: { i18n: { fallback: { de: 'en' } } } })).toThrow('(de)');
  });
});
