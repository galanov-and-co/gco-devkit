/**
 * The two `locale-tag.ts` copies must stay byte-identical.
 *
 * `create --locale` and this tool's `i18n` rule both decide whether a locale tag
 * is well-formed, and they must decide it the same way: a tag the CLI refuses to
 * scaffold with must not be one the doctor accepts in a hand-edited manifest,
 * and vice versa. The two tools are separately published packages with no
 * dependency between them — `gco-doctor` ships one runtime dependency and taking
 * on the whole scaffolder to share one regex would be a worse trade — so the
 * definition is duplicated, exactly like `manifest.ts` already is.
 *
 * Duplication without a gate is drift with extra steps. This is the gate: it
 * fails the moment either copy is edited alone, which is the only way the two
 * definitions can come apart.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { canonicalizeLocaleTag } from '../src/i18n/locale-tag.js';

const OURS = fileURLToPath(new URL('../src/i18n/locale-tag.ts', import.meta.url));
const THEIRS = fileURLToPath(
  new URL('../../create-gco-app/src/i18n/locale-tag.ts', import.meta.url),
);

describe('locale-tag.ts — one definition, two copies', () => {
  it('is byte-identical to create-gco-app’s copy', () => {
    const ours = readFileSync(OURS, 'utf-8');
    const theirs = readFileSync(THEIRS, 'utf-8');

    // Denominator: an unreadable/empty file would make the comparison vacuous.
    expect(ours.length).toBeGreaterThan(0);
    expect(ours).toBe(theirs);
  });
});

describe('canonicalizeLocaleTag', () => {
  it.each(['en', 'de', 'pt-BR', 'de-CH', 'zh-Hant-TW'])('accepts %s unchanged', (tag) => {
    expect(canonicalizeLocaleTag(tag)).toBe(tag);
  });

  it.each([
    ['pt-br', 'pt-BR'],
    ['ZH-hant-tw', 'zh-Hant-TW'],
  ])('canonicalizes %s to %s', (raw, canonical) => {
    expect(canonicalizeLocaleTag(raw)).toBe(canonical);
  });

  // `Intl.getCanonicalLocales` passes a 4–8 letter primary subtag through
  // unchanged, so a language NAME is the typo it cannot catch on its own.
  it.each(['english', 'German', 'Deutsch'])('rejects the language name %j', (tag) => {
    expect(canonicalizeLocaleTag(tag)).toBeNull();
  });

  it.each(['en_US', 'e', '', 'de--CH', '42'])('rejects the malformed tag %j', (tag) => {
    expect(canonicalizeLocaleTag(tag)).toBeNull();
  });

  // The reconciliation: `en-US-u-ca-buddhist` IS canonical BCP 47, and the
  // scaffolder used to accept it. A catalog filename is not the place for a
  // calendar preference, so the stricter shape wins in both tools.
  it.each(['en-US-u-ca-buddhist', 'de-DE-u-co-phonebk', 'en-t-de'])(
    'rejects the Unicode extension sequence %j',
    (tag) => {
      expect(canonicalizeLocaleTag(tag)).toBeNull();
    },
  );
});
