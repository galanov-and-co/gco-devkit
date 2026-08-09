import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import { resolveLocaleFlags } from './locales.js';
import { checkPseudoLocaleBounds } from './pseudo-locale.js';

/**
 * Written out rather than imported from `pseudo-locale.ts`. Every expectation
 * below would otherwise read the constant the code under test composes the tag
 * from, and a mutation that changed it would move both sides together.
 */
const PSEUDO = 'en-XA';

describe('resolveLocaleFlags — defaults', () => {
  it('returns the default declaration when neither flag is given', () => {
    expect(resolveLocaleFlags({})).toEqual({
      defaultLocale: 'en',
      locales: ['en', PSEUDO],
    });
  });

  it('makes a lone --default-locale the only locale', () => {
    expect(resolveLocaleFlags({ defaultLocale: 'de' })).toEqual({
      defaultLocale: 'de',
      locales: ['de'],
    });
  });

  it('takes the first --locale as the default when no --default-locale is given', () => {
    expect(resolveLocaleFlags({ locales: ['de', 'en'] })).toEqual({
      defaultLocale: 'de',
      locales: ['de', 'en'],
    });
  });

  it('preserves the order the --locale flags were passed in', () => {
    expect(
      resolveLocaleFlags({ defaultLocale: 'en', locales: ['pt-BR', 'en', 'de'] }).locales,
    ).toEqual(['pt-BR', 'en', 'de', PSEUDO]);
  });
});

describe('resolveLocaleFlags — BCP 47 validation', () => {
  // The expected list is spelled out per tag rather than derived, because the
  // pseudo-locale rides on `en` and on nothing else: a lone `de` resolves a `de`
  // default, which §1's bounds refuse to pair with `en-XA`.
  it.each([
    ['en', ['en', PSEUDO]],
    ['de', ['de']],
    ['pt-BR', ['pt-BR']],
    ['de-CH', ['de-CH']],
    ['zh-Hant-TW', ['zh-Hant-TW']],
  ])('accepts %s', (tag, expected) => {
    expect(resolveLocaleFlags({ locales: [tag] }).locales).toEqual(expected);
  });

  it('canonicalizes casing so a tag has one spelling in the manifest', () => {
    expect(resolveLocaleFlags({ locales: ['pt-br', 'ZH-hant-tw'] }).locales).toEqual([
      'pt-BR',
      'zh-Hant-TW',
    ]);
  });

  it.each(['english', 'en_US', 'e', '', 'de--CH'])(
    'rejects the malformed tag %j',
    (tag) => {
      expect(() => resolveLocaleFlags({ locales: [tag] })).toThrow(
        /not a valid BCP 47 locale tag/,
      );
    },
  );

  // Canonical BCP 47, and the flag used to accept it — which would have made the
  // catalog filename `messages/en-US-u-ca-buddhist.json`. A calendar preference
  // is not a market, so the stricter shape wins here and in the doctor rule.
  it.each(['en-US-u-ca-buddhist', 'de-DE-u-co-phonebk', 'en-t-de'])(
    'rejects the Unicode extension sequence %j',
    (tag) => {
      expect(() => resolveLocaleFlags({ locales: [tag] })).toThrow(
        /not a valid BCP 47 locale tag/,
      );
    },
  );

  it('rejects a malformed --default-locale', () => {
    expect(() => resolveLocaleFlags({ defaultLocale: 'Deutsch' })).toThrow(
      /not a valid BCP 47 locale tag/,
    );
  });
});

describe('resolveLocaleFlags — guards', () => {
  it('rejects a duplicate --locale rather than silently deduplicating', () => {
    expect(() => resolveLocaleFlags({ locales: ['en', 'de', 'en'] })).toThrow(
      /Duplicate locale "en"/,
    );
  });

  it('detects a duplicate that differs only in casing', () => {
    expect(() => resolveLocaleFlags({ locales: ['pt-BR', 'pt-br'] })).toThrow(
      /Duplicate locale "pt-BR"/,
    );
  });

  it('rejects a --default-locale absent from --locale', () => {
    expect(() =>
      resolveLocaleFlags({ defaultLocale: 'fr', locales: ['en', 'de'] }),
    ).toThrow(/--default-locale "fr" is not among the --locale values \(en, de\)/);
  });

  it('accepts a --default-locale that is a member, in any position', () => {
    expect(resolveLocaleFlags({ defaultLocale: 'de', locales: ['en', 'de'] })).toEqual({
      defaultLocale: 'de',
      locales: ['en', 'de'],
    });
  });

  it('matches the default against the canonicalized locale list', () => {
    expect(resolveLocaleFlags({ defaultLocale: 'pt-br', locales: ['en', 'pt-BR'] })).toEqual({
      defaultLocale: 'pt-BR',
      locales: ['en', 'pt-BR'],
    });
  });
});

/**
 * A pseudo-locale is never REQUESTED. `portfolio/rules/i18n.md` §1 permits one in the
 * manifest and bounds it; the scaffolder is what emits it under those bounds.
 *
 * The refusal is at the shared `canonicalize`, so it covers BOTH flags and every
 * one of `resolveLocaleFlags`'s return paths. The message must name the reason:
 * a raw "not a valid BCP 47 locale tag" would be wrong — `en-XA` is perfectly
 * well-formed and `canonicalizeLocaleTag` accepts it — and would send the user
 * hunting for a typo that is not there.
 */
describe('resolveLocaleFlags — the pseudo-locale is not requestable', () => {
  it.each(['en-XA', 'ar-XB', 'fr-QM', 'pt-AA', 'es-ZZ', 'de-XA'])(
    'refuses --locale %s with a named message',
    (tag) => {
      expect(() => resolveLocaleFlags({ locales: [tag] })).toThrow(/is a pseudo-locale/);
    },
  );

  it.each(['en-XA', 'ar-XB', 'fr-QM', 'pt-AA', 'es-ZZ'])(
    'refuses --default-locale %s with a named message',
    (tag) => {
      expect(() => resolveLocaleFlags({ defaultLocale: tag })).toThrow(/is a pseudo-locale/);
    },
  );

  it('refuses a pseudo-locale alongside market locales', () => {
    expect(() => resolveLocaleFlags({ locales: ['en', 'de', 'en-XA'] })).toThrow(
      /"en-XA" is a pseudo-locale/,
    );
  });

  // The refusal names the pseudo-locale, not a malformed tag — the two send the
  // reader to different places.
  it('does not report a pseudo-locale as malformed', () => {
    expect(() => resolveLocaleFlags({ locales: ['en-XA'] })).not.toThrow(
      /not a valid BCP 47 locale tag/,
    );
  });

  // The accepting side: a market locale whose region is NOT private-use still
  // resolves, so the guard is a filter rather than a wall.
  it.each(['pt-BR', 'de-CH', 'en-US', 'zh-Hant-TW'])('still accepts the market locale %s', (tag) => {
    expect(resolveLocaleFlags({ locales: ['en', tag] })).toEqual({
      defaultLocale: 'en',
      locales: ['en', tag, PSEUDO],
    });
  });
});

/**
 * The scaffolder is what declares the pseudo-locale, and `resolveLocaleFlags` is
 * where it does it — every one of its four return paths produces a declaration
 * the scaffolder authored.
 *
 * Two bounds carry the whole design and each is asserted on its own:
 *
 *  - **(a) Only an `en` default gets one.** A non-`en` default is existing,
 *    supported behaviour; it must keep scaffolding and must gain no
 *    pseudo-locale, or the manifest it writes is one §1, the T1 guard and
 *    `gco-doctor` all reject.
 *  - **(c) Appended, never prepended.** Negotiation takes the FIRST
 *    language-subtag match in declaration order, so `en-XA` ahead of `en` would
 *    send every `en-*` header to the pseudo-locale. Order — not the default
 *    bound — is what makes the common case safe.
 */
describe('resolveLocaleFlags — the pseudo-locale is emitted, bounded', () => {
  /** Every return path, with the declaration each produces. */
  const PATHS: readonly (readonly [string, Parameters<typeof resolveLocaleFlags>[0]])[] = [
    ['neither flag', {}],
    ['--locale only', { locales: ['en', 'de'] }],
    ['--default-locale only', { defaultLocale: 'en' }],
    ['both flags', { defaultLocale: 'en', locales: ['de', 'en'] }],
  ];

  it.each(PATHS)('%s: an `en` default gets the pseudo-locale, LAST', (_label, flags) => {
    const resolved = resolveLocaleFlags(flags);
    expect(resolved.defaultLocale).toBe('en');
    expect(resolved.locales.at(-1)).toBe(PSEUDO);
    // Appended after the default, not merely last in a list that might not hold
    // the default at all.
    expect(resolved.locales.indexOf(PSEUDO)).toBeGreaterThan(resolved.locales.indexOf('en'));
    expect(resolved.locales.filter((tag) => tag === PSEUDO)).toHaveLength(1);
  });

  /**
   * The denominator, DERIVED from the subject rather than restated.
   *
   * `PATHS` claims to cover every one of `resolveLocaleFlags`'s return paths, and
   * a hard-coded `toHaveLength(4)` cannot tell "the table covers them all" from
   * "the table has four rows". A FIFTH return path added to the resolver would
   * leave this table silently under-covering — the stale-enumeration failure, in
   * the test whose whole claim is exhaustiveness.
   *
   * So the count is read out of the resolver's own source — and the PREMISE that
   * makes counting helper call sites equal to counting return paths is asserted
   * rather than stated. Both halves are needed and they fail on different
   * mutations: a fifth return THROUGH the helper is caught by the table-length
   * equality, and a fifth return that BYPASSES it is caught by the
   * every-return-goes-through-the-helper equality. Only the second is dangerous —
   * it is a scaffolder-authored declaration carrying no pseudo-locale — and it
   * was green here until that equality was added.
   */
  it('covers every return path the resolver actually has', async () => {
    const source = await readFile(
      path.join(import.meta.dirname, 'locales.ts'),
      'utf-8',
    );
    // To END OF FILE, not to end of function: `resolveLocaleFlags` is the last
    // export in `locales.ts`, so the two coincide. If something is ever appended
    // after it, its `return`s land in this slice and the equality below fails —
    // loudly and in the safe direction, rather than under-counting.
    const body = source.slice(source.indexOf('export function resolveLocaleFlags'));
    // EVERY return in the function, and — separately — the ones that go through
    // the emission helper.
    const allReturns = [...body.matchAll(/\breturn\b/g)].length;
    const throughHelper = [...body.matchAll(/return withScaffoldedPseudoLocale\(/g)].length;

    // Denominator on the derivation itself: a regex that stopped matching would
    // report zero and make the equalities below trivially satisfiable by an empty
    // table.
    expect(
      throughHelper,
      'no `return withScaffoldedPseudoLocale(` in resolveLocaleFlags — either the resolver was ' +
        'restructured or this derivation can no longer see its return paths',
    ).toBeGreaterThan(0);

    // THE PREMISE, asserted rather than assumed. The count above is only a count
    // of RETURN PATHS because every return in this function goes through the
    // helper — and a return that BYPASSES it is the shape that matters most: it
    // is a scaffolder-authored declaration carrying no pseudo-locale, and it
    // moves neither side of the equality below, so the whole derivation would go
    // quiet on exactly the defect it exists for. Measured: a fifth return added
    // under a guard no fixture exercises, returning the config directly, left
    // this file green before this line existed.
    expect(
      allReturns,
      `resolveLocaleFlags has ${allReturns} return statement(s) but only ${throughHelper} go ` +
        'through `withScaffoldedPseudoLocale`. A return that bypasses it emits a ' +
        'scaffolder-authored declaration with NO pseudo-locale, and no row below would notice.',
    ).toBe(throughHelper);

    expect(
      PATHS.length,
      `resolveLocaleFlags has ${throughHelper} return path(s) and this table has ${PATHS.length} ` +
        'row(s). Every path must have one, or the emission is unproven on the paths nobody listed.',
    ).toBe(throughHelper);

    expect(PATHS.every(([, flags]) => resolveLocaleFlags(flags).locales.includes(PSEUDO))).toBe(
      true,
    );
  });

  it.each([
    ['a lone non-`en` --default-locale', { defaultLocale: 'de' }],
    ['a --locale list whose first entry is not `en`', { locales: ['de', 'en'] }],
    ['both flags with a non-`en` default', { defaultLocale: 'de', locales: ['en', 'de'] }],
  ])('%s scaffolds and gets NO pseudo-locale', (_label, flags) => {
    const resolved = resolveLocaleFlags(flags);
    expect(resolved.defaultLocale).not.toBe('en');
    expect(resolved.locales).not.toContain(PSEUDO);
    // Denominator: a path that threw would satisfy `not.toContain` vacuously if
    // it were wrapped, and would fail the run here instead — which is the point.
    expect(resolved.locales.length).toBeGreaterThan(0);
  });

  // The emission gate IS `checkPseudoLocaleBounds`, so this cannot drift from
  // §1: any declaration the resolver produces is one the bounds accept.
  const BOUNDS_TABLE: readonly (readonly [string, Parameters<typeof resolveLocaleFlags>[0]])[] = [
    ...PATHS,
    ['non-`en` default', { defaultLocale: 'de' }],
    ['three markets, `en` default', { defaultLocale: 'en', locales: ['en', 'de', 'pt-BR'] }],
  ];

  it.each(BOUNDS_TABLE)('%s: the declaration satisfies §1’s bounds', (_label, flags) => {
    expect(checkPseudoLocaleBounds(resolveLocaleFlags(flags))).toEqual([]);
  });
});
