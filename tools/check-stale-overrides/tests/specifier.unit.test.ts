/**
 * The two `parseMinVersion` bugs gco-devkit#191 records, one test each, and the
 * override-key grammar gco-devkit#342 turns on.
 *
 * #191's bugs were silent: a specifier that failed to parse and a key that
 * failed to match dropped the entry from the report without a word, so a live
 * override read as absent and an unused one read as absent too.
 *
 * #342's bug is not silent, it is confident. `overrideKeyToPackageName` reduced
 * every key to a bare package name, which threw away the two things that decide
 * which edges an override reaches — the version range and the parent — and it
 * treated any `>` as the parent delimiter, so `js-yaml@>=3.0.0` parsed to the
 * package name `=3.0.0`, matched nothing, reported NOT USED, and `--apply`
 * deleted a live CVE floor. `parseOverrideKey` replaces it with pnpm's own
 * grammar, read out of pnpm 11.15.1's shipped `dist/pnpm.mjs`:
 *
 *  - `DELIMITER_REGEX = /[^ |@]>/` (:164511) — the parent delimiter is a `>` NOT
 *    preceded by a space, `|` or `@`.
 *  - `parseWantedDependency` (:164411) splits the version at `indexOf('@', 1)`,
 *    so a leading `@` is the scope marker and the FIRST `@` after it separates.
 *  - `markConvergeOverride` (:164466) makes `name@` (empty range) a distinct
 *    convergence mode, and rejects it on either side of a `parent>child` key.
 */

import { describe, expect, it } from 'vitest';

import { parseMinVersion, parseOverrideKey } from '../src/specifier.js';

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

  it('returns null for the removal form, which deletes the edge rather than flooring it', () => {
    // pnpm's `newBareSpecifier === "-"` (dist/pnpm.mjs:173802) deletes the
    // dependency from the manifest. There is no floor to compare against.
    expect(parseMinVersion('-')).toBeNull();
  });
});

/**
 * The seven cases `overrideKeyToPackageName` covered, re-asserted against the
 * parser that replaced it — same inputs, richer answers. None is dropped.
 */
describe('parseOverrideKey — the cases the old reducer covered', () => {
  it('leaves a bare name alone', () => {
    expect(parseOverrideKey('js-yaml')).toEqual({ kind: 'bare', name: 'js-yaml' });
  });

  it('keeps an exact version suffix as the key range instead of discarding it', () => {
    expect(parseOverrideKey('js-yaml@4.3.0')).toEqual({
      kind: 'name-range',
      name: 'js-yaml',
      range: '4.3.0',
    });
  });

  it('keeps a partial version suffix', () => {
    expect(parseOverrideKey('js-yaml@4')).toEqual({
      kind: 'name-range',
      name: 'js-yaml',
      range: '4',
    });
  });

  it('guards a scoped name with no version suffix', () => {
    expect(parseOverrideKey('@galanov-and-co/i18n')).toEqual({
      kind: 'bare',
      name: '@galanov-and-co/i18n',
    });
  });

  it('splits a scoped name after the scope, not at the scope marker', () => {
    expect(parseOverrideKey('@react-native/jest-preset@0.86.2')).toEqual({
      kind: 'name-range',
      name: '@react-native/jest-preset',
      range: '0.86.2',
    });
  });

  it('names the child of a parent>child selector, and marks it undecidable', () => {
    const parsed = parseOverrideKey('react-native-css-interop>tailwindcss');
    expect(parsed.kind).toBe('opaque');
    expect(parsed).toMatchObject({ name: 'tailwindcss' });
  });

  it('names the child of a parent>child selector carrying a version', () => {
    const parsed = parseOverrideKey('orval@8.23.0>js-yaml@4.3.0');
    expect(parsed.kind).toBe('opaque');
    expect(parsed).toMatchObject({ name: 'js-yaml' });
  });
});

describe('parseOverrideKey — the `>` the old reducer got wrong (gco-devkit#342)', () => {
  it('does NOT treat the `>` of a `>=` range as the parent delimiter', () => {
    // The whole defect in one line: `key.includes('>')` sliced this to `=3.0.0`,
    // which resolves nothing, so a live override reported NOT USED and --apply
    // deleted it. pnpm's delimiter is /[^ |@]>/ — this `>` follows an `@`.
    expect(parseOverrideKey('js-yaml@>=3.0.0')).toEqual({
      kind: 'name-range',
      name: 'js-yaml',
      range: '>=3.0.0',
    });
  });

  it('does not treat a `>` after a space or a pipe as the delimiter', () => {
    expect(parseOverrideKey('js-yaml@>=4.0.0 >4.2.0')).toMatchObject({
      kind: 'name-range',
      name: 'js-yaml',
    });
    expect(parseOverrideKey('js-yaml@^3.0.0 || >=4.3.1')).toMatchObject({
      kind: 'name-range',
      name: 'js-yaml',
      range: '^3.0.0 || >=4.3.1',
    });
  });

  it('does not treat a `>` straight after a pipe as the delimiter', () => {
    // The `|` half of `/[^ |@]>/` on its own. The case above has a SPACE
    // between the pipe and the `>`, so it is the space arm that carries it and
    // a parser written `/[^ @]>/` passes it — measured: that mutant survived
    // the suite this test was added to.
    expect(parseOverrideKey('js-yaml@<3||>=4')).toEqual({
      kind: 'name-range',
      name: 'js-yaml',
      range: '<3||>=4',
    });
  });

  it('finds the delimiter after a parent range that itself contains `>`', () => {
    // `a@>=1>b`: the first `>` follows an `@` and is part of the range; the
    // second follows `1` and is the real delimiter.
    const parsed = parseOverrideKey('orval@>=8>js-yaml');
    expect(parsed.kind).toBe('opaque');
    expect(parsed).toMatchObject({ name: 'js-yaml' });
  });

  it('keeps a `<` range whole', () => {
    expect(parseOverrideKey('js-yaml@<4.0.0')).toEqual({
      kind: 'name-range',
      name: 'js-yaml',
      range: '<4.0.0',
    });
  });
});

describe('parseOverrideKey — keys whose matching this tool cannot decide', () => {
  it('marks a convergence key (an empty range) opaque, naming the form', () => {
    const parsed = parseOverrideKey('js-yaml@');
    expect(parsed).toMatchObject({ kind: 'opaque', name: 'js-yaml' });
    expect(parsed.kind === 'opaque' && parsed.reason).toContain('convergence');
  });

  it('marks a key range that is not a semver range opaque, naming the equality arm', () => {
    // pnpm's isIntersectingRange (dist/pnpm.mjs:173737) falls back to a string
    // equality arm when either side is not a valid range, and the lockfile does
    // not record the dependent's declared specifier for a transitive edge.
    for (const key of ['js-yaml@latest', 'js-yaml@npm:@scoped/js-yaml@4.3.1']) {
      const parsed = parseOverrideKey(key);
      expect(parsed).toMatchObject({ kind: 'opaque', name: 'js-yaml' });
      expect(parsed.kind === 'opaque' && parsed.reason).toContain('string equality');
    }
  });

  it('marks a parent-scoped key opaque, naming the parent scoping', () => {
    const parsed = parseOverrideKey('orval@8.23.0>js-yaml');
    expect(parsed.kind === 'opaque' && parsed.reason).toContain('parent');
  });
});

describe('parseOverrideKey — malformed keys stop being silent', () => {
  it('rejects an empty key', () => {
    expect(parseOverrideKey('').kind).toBe('unparseable');
    expect(parseOverrideKey('   ').kind).toBe('unparseable');
  });

  it('rejects an empty side of a parent>child selector, as pnpm does', () => {
    // pnpm throws INVALID_CONVERGENCE_OVERRIDE / INVALID_SELECTOR here
    // (dist/pnpm.mjs:164468, :164497). The old reducer turned `>js-yaml` into a
    // plausible name and graded it.
    expect(parseOverrideKey('>js-yaml').kind).toBe('unparseable');
    expect(parseOverrideKey('orval>').kind).toBe('unparseable');
  });

  it('rejects a parent that is not a valid package name, not only a missing child', () => {
    // `orval>` above has a null CHILD, so it kills a parser that dropped the
    // child check while keeping the parent one. Nothing exercised the parent
    // limb until this case: a parent pnpm would reject, with a child it would
    // accept. Measured: the mutant that deleted the parent check survived.
    expect(parseOverrideKey('.hidden>js-yaml').kind).toBe('unparseable');
    expect(parseOverrideKey('@scope@1>js-yaml').kind).toBe('unparseable');
  });

  it('rejects a key whose name is not a valid package name', () => {
    expect(parseOverrideKey('@scope@1').kind).toBe('unparseable');
    expect(parseOverrideKey('.hidden').kind).toBe('unparseable');
  });
});
