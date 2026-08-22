/**
 * The two `parseMinVersion` bugs gco-devkit#191 records, one test each.
 *
 * Both were silent: a specifier that failed to parse and a key that failed to
 * match dropped the entry from the report without a word, so a live override
 * read as absent and an unused one read as absent too.
 */

import { describe, expect, it } from 'vitest';
import { overrideKeyToPackageName, parseMinVersion } from '../src/specifier.js';

describe('parseMinVersion — bug 1: /^>=(.+)$/ skipped every form the portfolio writes', () => {
  it('parses an exact pin, the form every emergency override uses', () => {
    // The old regex returned null here, so `'js-yaml@4.3.0': '4.3.1'` — the
    // real override in nightale — was dropped before it was ever judged.
    expect(parseMinVersion('4.3.1')).toBe('4.3.1');
  });

  it('parses a caret range', () => {
    expect(parseMinVersion('^4.3.1')).toBe('4.3.1');
  });

  it('parses a tilde range', () => {
    expect(parseMinVersion('~0.86.2')).toBe('0.86.2');
  });

  it('still parses the >= form the old regex handled', () => {
    expect(parseMinVersion('>=4.3.1')).toBe('4.3.1');
  });

  it('parses a partial version', () => {
    expect(parseMinVersion('4')).toBe('4.0.0');
  });

  it('returns null for a non-semver specifier, so the caller can skip it visibly', () => {
    expect(parseMinVersion('link:../local')).toBeNull();
    expect(parseMinVersion('workspace:*')).toBeNull();
    expect(parseMinVersion('')).toBeNull();
  });
});

describe('overrideKeyToPackageName — bug 2: the key is a selector, not a bare name', () => {
  it('strips an exact version suffix', () => {
    // `js-yaml@4.3.0` searched the lockfile for the needle `js-yaml@4.3.0@`,
    // which matches nothing — so a live override reported NOT USED and `--apply`
    // would have deleted it.
    expect(overrideKeyToPackageName('js-yaml@4.3.0')).toBe('js-yaml');
  });

  it('strips a partial version suffix', () => {
    expect(overrideKeyToPackageName('js-yaml@4')).toBe('js-yaml');
  });

  it('leaves a bare name alone', () => {
    expect(overrideKeyToPackageName('js-yaml')).toBe('js-yaml');
  });

  it('guards a scoped name with no version suffix', () => {
    expect(overrideKeyToPackageName('@galanov-and-co/i18n')).toBe('@galanov-and-co/i18n');
  });

  it('splits a scoped name on the LAST @, not the scope marker', () => {
    expect(overrideKeyToPackageName('@react-native/jest-preset@0.86.2')).toBe(
      '@react-native/jest-preset',
    );
  });

  it('takes the child of a parent>child selector', () => {
    expect(overrideKeyToPackageName('react-native-css-interop>tailwindcss')).toBe('tailwindcss');
  });

  it('takes the child of a parent>child selector carrying a version', () => {
    expect(overrideKeyToPackageName('orval@8.23.0>js-yaml@4.3.0')).toBe('js-yaml');
  });
});
