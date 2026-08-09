/**
 * Catalog key-set parity (`portfolio/rules/i18n.md` §3): every non-default catalog
 * carries EXACTLY the default locale's key set — no missing keys, no orphans.
 *
 * A missing key is a blank string or a raw message key on screen in one language
 * only; an orphan is dead weight a translator was paid for. Neither shows up in
 * a typecheck, and neither shows up in a run of the app in the default locale —
 * which is the only locale most runs use.
 *
 * Catalogs are read FROM DISK rather than imported, so the gate covers whatever
 * locales the project actually ships: adding `messages/de.json` puts it under
 * the gate with no edit here. The declaration is read from `locales.ts`, which
 * has no imports, so this test never boots the message runtime.
 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { DEFAULT_LOCALE, SUPPORTED_LOCALES } from '@/utils/i18n/locales';

const MESSAGES_DIR = path.resolve(__dirname, '../messages');

function catalogTags(): string[] {
  return readdirSync(MESSAGES_DIR)
    .filter((name) => name.endsWith('.json'))
    .map((name) => name.slice(0, -'.json'.length))
    .sort();
}

function keysOf(tag: string): string[] {
  const raw = readFileSync(path.join(MESSAGES_DIR, `${tag}.json`), 'utf-8');
  return Object.keys(JSON.parse(raw) as Record<string, unknown>).sort();
}

describe('message catalogs', () => {
  it('ships exactly one catalog per supported locale', () => {
    // The manifest is the single source of truth, and `SUPPORTED_LOCALES` is its
    // user-facing view — mobile excludes the pseudo-locale entirely, so this
    // compares against the view, not against the whole declared list. A catalog
    // with no supported locale, or a supported locale with no catalog, is the
    // same drift `gco-doctor --rule i18n` reports against `.gco.spec.json`.
    expect(catalogTags()).toEqual([...SUPPORTED_LOCALES].sort());
  });

  it('has a non-empty default catalog', () => {
    // Without this, every parity assertion below is satisfied by two empty
    // objects and the whole file passes vacuously.
    expect(catalogTags()).toContain(DEFAULT_LOCALE);
    expect(keysOf(DEFAULT_LOCALE).length).toBeGreaterThan(0);
  });

  it('gives every non-default catalog exactly the default key set', () => {
    const expected = keysOf(DEFAULT_LOCALE);
    const compared: string[] = [];
    for (const tag of catalogTags()) {
      if (tag === DEFAULT_LOCALE) continue;
      // Equality, not `toContain`: a superset passes a "no missing keys" check
      // while carrying orphans, and a subset passes a "no orphans" one.
      expect({ tag, keys: keysOf(tag) }).toEqual({ tag, keys: expected });
      compared.push(tag);
    }
    // In the single-MARKET default this loop body runs ZERO times — mobile's
    // user-facing view of `['en', 'en-XA']` is exactly `['en']` — so a green
    // result here says nothing about parity — read it as "not yet load-bearing",
    // not as "parity holds". Pinning the compared set to the declaration keeps
    // that honest from the second market on: a loop that silently stops
    // comparing (a catalog no longer read, a `continue` that swallows every tag)
    // then fails instead of passing.
    expect(compared.sort()).toEqual(
      SUPPORTED_LOCALES.filter((tag) => tag !== DEFAULT_LOCALE).sort(),
    );
  });
});
