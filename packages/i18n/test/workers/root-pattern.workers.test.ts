/**
 * The root-pattern assert on workerd's own date data (phase-7-cldr-data.md step 7): with nothing registered, the
 * seven languages workerd 2026-08-15 prints the ICU root pattern for each throw, naming the language and set; a
 * language whose date workerd ships does not. Its own file, so its isolate holds no registered data.
 */
import { describe, expect, it } from 'vitest';

import { I18nError } from '../../src/shared/errors.js';
import { toLocaleTag } from '../../src/shared/locale.js';
import { assertNoRootPattern } from '../../src/shared/root-pattern.js';

describe('the root-pattern assert on workerd’s native date data', () => {
  it.each(['az', 'kk', 'pa', 'uz', 'bs', 'sd', 'kok'])('throws for %s', (code) => {
    expect(() => assertNoRootPattern(toLocaleTag(code))).toThrow(I18nError);
    expect(() => assertNoRootPattern(toLocaleTag(code))).toThrow(
      new RegExp(`^${code}: the date set prints the ICU root pattern "[^"]*M01[^"]*", so this runtime lacks the language's date data$`),
    );
  });

  it('passes de (control)', () => {
    expect(() => assertNoRootPattern(toLocaleTag('de'))).not.toThrow();
  });
});
