/**
 * The two `pseudo-locale.ts` copies must stay byte-identical.
 *
 * `create --locale` refuses a pseudo tag, this tool's `i18n` rule bounds one
 * found in a hand-edited `.gco.spec.json`, and the T1 acceptance sweep checks
 * every scaffold's emitted manifest against the same bounds. All three must
 * decide "is this a pseudo-locale, and is this declaration within §1's bounds"
 * the same way: a declaration the CLI refuses to emit must not be one the doctor
 * accepts, and vice versa. The two tools are separately published packages with
 * no dependency between them, so the definition is duplicated — exactly like
 * `locale-tag.ts` and `manifest.ts` already are.
 *
 * Duplication without a gate is drift with extra steps. This is the gate for the
 * standalone pair. The THIRD implementation — `isPseudoLocale` inside the
 * frontend template's `locale-choices.ts` — cannot be byte-compared, because it
 * is a function inside a larger module; it gets a VALUE gate, and the count of
 * implementations is enforced, in
 * `create-gco-app/parity/pseudo-locale.unit.test.ts`.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  checkPseudoLocaleBounds,
  isPseudoLocale,
  userFacingLocales,
} from '../src/i18n/pseudo-locale.js';

const OURS = fileURLToPath(new URL('../src/i18n/pseudo-locale.ts', import.meta.url));
const THEIRS = fileURLToPath(
  new URL('../../create-gco-app/src/i18n/pseudo-locale.ts', import.meta.url),
);

describe('pseudo-locale.ts — one definition, two copies', () => {
  it('is byte-identical to create-gco-app’s copy', () => {
    const ours = readFileSync(OURS, 'utf-8');
    const theirs = readFileSync(THEIRS, 'utf-8');

    // Denominator: an unreadable/empty file would make the comparison vacuous.
    expect(ours.length).toBeGreaterThan(0);
    expect(ours).toBe(theirs);
  });
});

describe('isPseudoLocale', () => {
  it.each(['en-XA', 'ar-XB', 'fr-QM', 'pt-AA', 'es-ZZ', 'de-XA'])(
    'recognizes the private-use region in %s',
    (tag) => {
      expect(isPseudoLocale(tag)).toBe(true);
    },
  );

  it.each(['en', 'de', 'pt-BR', 'de-CH', 'zh-Hant-TW'])('leaves the market locale %s', (tag) => {
    expect(isPseudoLocale(tag)).toBe(false);
  });

  // A tag that does not parse is a MALFORMED tag, which `locale-tag.ts` reports.
  // Answering `true` here would let the pseudo-locale bounds bury that report.
  it.each(['en_US', 'English', 'pt-BR-XA', ''])(
    'treats the unparseable tag %j as not a pseudo-locale',
    (tag) => {
      expect(isPseudoLocale(tag)).toBe(false);
    },
  );
});

describe('userFacingLocales', () => {
  // No caller until Phase 3 wires the narrowing surfaces. Covered here anyway:
  // the file is byte-identical to `create-gco-app`'s, so an export tested in one
  // package and not the other is a gap that the byte gate cannot see.
  it('drops exactly the pseudo-locales, preserving declaration order', () => {
    expect(userFacingLocales(['en', 'en-XA', 'de', 'ar-XB', 'pt-BR'])).toEqual([
      'en',
      'de',
      'pt-BR',
    ]);
  });

  it('returns the list unchanged when no locale is a pseudo-locale', () => {
    expect(userFacingLocales(['en', 'de'])).toEqual(['en', 'de']);
  });

  it('does not drop a tag the predicate cannot parse', () => {
    expect(userFacingLocales(['en', 'pt-BR-XA'])).toEqual(['en', 'pt-BR-XA']);
  });
});

/**
 * Every bound seeded, plus its accepting case. A bounds function with no
 * accepting case is satisfied by one that rejects everything.
 */
describe('checkPseudoLocaleBounds', () => {
  it('accepts a well-formed en-XA declaration', () => {
    expect(checkPseudoLocaleBounds({ defaultLocale: 'en', locales: ['en', 'en-XA'] })).toEqual([]);
  });

  it('accepts a declaration with no pseudo-locale at all', () => {
    expect(checkPseudoLocaleBounds({ defaultLocale: 'de', locales: ['de', 'en'] })).toEqual([]);
  });

  it('rejects two pseudo-locales', () => {
    const codes = checkPseudoLocaleBounds({
      defaultLocale: 'en',
      locales: ['en', 'en-XA', 'de-XA'],
    }).map((v) => v.code);
    expect(codes).toContain('multiple-pseudo-locales');
  });

  // The four tags the old `endsWith('-xa')` encoding missed, all of which the
  // region range recognizes and the sanctioned-region bound then rejects.
  it.each(['ar-XB', 'fr-QM', 'pt-AA', 'es-ZZ'])('rejects the unsanctioned region in %s', (tag) => {
    const codes = checkPseudoLocaleBounds({ defaultLocale: 'en', locales: ['en', tag] }).map(
      (v) => v.code,
    );
    expect(codes).toContain('unsanctioned-pseudo-region');
  });

  it('rejects a non-en default alongside a pseudo-locale', () => {
    const codes = checkPseudoLocaleBounds({
      defaultLocale: 'de',
      locales: ['de', 'en-XA'],
    }).map((v) => v.code);
    expect(codes).toContain('non-en-default-with-pseudo-locale');
  });

  it('rejects a pseudo-locale as the default locale', () => {
    const codes = checkPseudoLocaleBounds({
      defaultLocale: 'en-XA',
      locales: ['en-XA', 'en'],
    }).map((v) => v.code);
    expect(codes).toContain('pseudo-default-locale');
  });

  // Ordering, not the default-locale bound, is what keeps `Accept-Language:
  // en-US` off the pseudo-locale: negotiation takes the FIRST language-subtag
  // match in declaration order.
  it('rejects a pseudo-locale listed before the default', () => {
    const codes = checkPseudoLocaleBounds({
      defaultLocale: 'en',
      locales: ['en-XA', 'en'],
    }).map((v) => v.code);
    expect(codes).toContain('pseudo-locale-before-default');
  });
});
