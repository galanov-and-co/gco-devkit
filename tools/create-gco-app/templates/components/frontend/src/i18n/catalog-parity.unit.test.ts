/**
 * Every declared frontend catalog has exactly the default catalog's key set.
 *
 * Paraglide quietly falls back to the base locale for a missing key, so a
 * typecheck and build both pass while one locale renders another locale's copy.
 * Read the files rather than importing generated runtime output: this checks
 * every locale the project actually declares, including one added later.
 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { DEFAULT_LOCALE, LOCALES } from '@/i18n/locales.ts';

const MESSAGES_DIR = path.resolve(import.meta.dirname, '..', '..', 'messages');

function catalogTags(): string[] {
  return readdirSync(MESSAGES_DIR)
    .filter((name) => name.endsWith('.json'))
    .map((name) => name.slice(0, -'.json'.length))
    .sort();
}

function keysOf(tag: string): string[] {
  const raw = readFileSync(path.join(MESSAGES_DIR, `${tag}.json`), 'utf-8');
  return Object.keys(JSON.parse(raw) as Record<string, unknown>)
    .filter((key) => !key.startsWith('$'))
    .sort();
}

describe('frontend message catalogs', () => {
  it('ships exactly one catalog per declared locale', () => {
    expect(catalogTags()).toEqual([...LOCALES].sort());
  });

  it('has a non-empty default catalog', () => {
    expect(catalogTags()).toContain(DEFAULT_LOCALE);
    expect(keysOf(DEFAULT_LOCALE).length).toBeGreaterThan(0);
  });

  it('gives every non-default catalog exactly the default key set', () => {
    const expected = keysOf(DEFAULT_LOCALE);
    const compared: string[] = [];

    for (const tag of catalogTags()) {
      if (tag === DEFAULT_LOCALE) continue;
      expect({ tag, keys: keysOf(tag) }).toEqual({ tag, keys: expected });
      compared.push(tag);
    }

    expect(compared.sort()).toEqual(LOCALES.filter((tag) => tag !== DEFAULT_LOCALE).sort());
  });
});
