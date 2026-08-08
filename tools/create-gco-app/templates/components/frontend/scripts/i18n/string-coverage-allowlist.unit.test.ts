/**
 * The 5.6 MITIGATION, executed rather than described.
 *
 * The string-coverage sweep and `local/no-hardcoded-user-string` enforce the same
 * property at two levels and keep TWO INDEPENDENT exception lists. Nothing
 * compares them, and they will drift — that is recorded as a cost in
 * `./string-coverage-allowlist.ts` rather than argued away.
 *
 * What bounds it is this: both lists start EMPTY of shared entries and agreeing.
 * The template ships zero `no-hardcoded-user-string` disables, so the first
 * divergence is a deliberate act by a named author rather than an inherited
 * condition — and an allowlist entry that exists BECAUSE of a disable must cite
 * that disable site in its reason, which is reviewable only while the starting
 * point is zero.
 *
 * This is not a comparison gate and does not pretend to be one.
 */

import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { STRING_COVERAGE_ALLOWLIST } from './string-coverage-allowlist.ts';
import { validateAllowlist } from './string-coverage.ts';

/** The markup dialects the ESLint rule visits, plus the Eta forms of each. */
const SOURCE_EXTENSIONS = ['.astro', '.svelte', '.tsx', '.jsx', '.ts', '.eta'];

const SRC = path.join(import.meta.dirname, '../../src');

/**
 * An actual DISABLE DIRECTIVE, not a mention of the rule.
 *
 * `src/pages/<defaultLocale>/index.astro` discusses this rule at length in a
 * comment explaining why the site name is read from config rather than written
 * as a literal — the opposite of a disable, and a substring match on the rule
 * name reports it. The pattern is proven against a real directive below, so it
 * cannot rot into something that matches nothing and passes for free.
 */
const DISABLE_DIRECTIVE = /eslint-disable(?:-next-line|-line)?[^\n]*\bno-hardcoded-user-string\b/u;

async function sourceFiles(dir: string): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const absolute = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      found.push(...(await sourceFiles(absolute)));
      continue;
    }
    if (SOURCE_EXTENSIONS.some((extension) => entry.name.endsWith(extension))) found.push(absolute);
  }
  return found;
}

describe('the two exception lists start empty and agreeing', () => {
  it('uses a pattern that actually matches a disable directive', () => {
    // The instrument, proven before its verdict is believed: an "asserts nothing
    // is present" check whose pattern matches nothing is permanently green.
    expect(
      DISABLE_DIRECTIVE.test('// eslint-disable-next-line local/no-hardcoded-user-string -- brand'),
    ).toBe(true);
    expect(DISABLE_DIRECTIVE.test('/* eslint-disable no-hardcoded-user-string */')).toBe(true);
    // And it does NOT match the template's own explanation of the rule.
    expect(
      DISABLE_DIRECTIVE.test('// `local/no-hardcoded-user-string` sees the RENDERED page'),
    ).toBe(false);
  });

  it('ships ZERO `no-hardcoded-user-string` disables, over a non-empty file set', async () => {
    const files = await sourceFiles(SRC);
    // THE DENOMINATOR. "No file contains X" is satisfied for free by an empty
    // set, and a glob that stopped matching looks exactly like a clean result.
    expect(files.length).toBeGreaterThan(20);

    const offenders: string[] = [];
    for (const file of files) {
      const source = await readFile(file, 'utf-8');
      if (DISABLE_DIRECTIVE.test(source)) offenders.push(path.relative(SRC, file));
    }
    expect(
      offenders,
      'a disable here does not allowlist the rendered string in the string-coverage sweep — ' +
        'add the matching allowlist entry and cite this site in its reason',
    ).toEqual([]);
  });

  it('carries no allowlist entry citing a disable site that does not exist', () => {
    // The convention is: an entry that exists BECAUSE of a disable names the
    // site. While the count above is zero, no entry may claim one.
    const citing = STRING_COVERAGE_ALLOWLIST.filter((entry) =>
      entry.reason.includes('eslint-disable'),
    );
    expect(citing).toEqual([]);
  });

  /**
   * THE PRECONDITION ESCAPE, bounded by an arity — the shape `GUARDED_STEPS` and
   * `T3_ROWS` already use in this repository.
   *
   * `requires` excuses an entry from the dead-entry check while the surface it
   * exempts cannot exist on a project of this shape. That is the ONE hole in a
   * rule whose whole value is that a stale exemption fails, so which entries may
   * take it is pinned here rather than left to whoever writes the next one: an
   * entry that quietly acquires `requires` would go uncounted-dead on every
   * single-market project, and the sweep would stay green.
   *
   * Registered by SELECTOR + LOCUS, which is what identifies an entry — the
   * reason prose is not stable enough to key on.
   */
  const REGISTERED_PRECONDITIONS: readonly { selector: string; attribute: string; why: string }[] =
    [
      {
        selector: 'a[hreflang]',
        attribute: '#text',
        why:
          'the locale switcher is mounted only above ONE user-facing locale, so a default ' +
          'scaffold — one market plus the pseudo-locale — emits no endonym for this entry to ' +
          'match. Without the escape the sweep reports a dead entry and exits 1 on every new ' +
          'project; with it, the entry is reported inapplicable and counted',
      },
    ];

  it('lets exactly the registered entries carry a precondition', () => {
    const carrying = STRING_COVERAGE_ALLOWLIST.filter((entry) => entry.requires !== undefined).map(
      (entry) => `${entry.selector}|${entry.attribute ?? '(any locus)'}`,
    );
    const registered = REGISTERED_PRECONDITIONS.map(
      (entry) => `${entry.selector}|${entry.attribute}`,
    );

    // Denominators, both sides. An empty allowlist would satisfy the equality by
    // vacuity, and an empty registry would turn this into "nothing may have one",
    // which is a different rule than the one intended.
    expect(STRING_COVERAGE_ALLOWLIST.length).toBeGreaterThan(0);
    expect(registered.length).toBeGreaterThan(0);
    // …and DISCRIMINATING: most entries carry no precondition, so a rule that
    // matched every entry would satisfy the equality while asserting nothing.
    expect(registered.length).toBeLessThan(STRING_COVERAGE_ALLOWLIST.length);

    expect(
      carrying.sort(),
      'an allowlist entry took the `requires` escape from the dead-entry check without ' +
        'being registered here — or a registered one dropped it. The escape exists for a ' +
        'surface that CANNOT exist on some project shapes; anything else must fail when it ' +
        'stops matching.',
    ).toEqual(registered.sort());

    for (const entry of REGISTERED_PRECONDITIONS) {
      expect(entry.why.length, `${entry.selector}: no justification`).toBeGreaterThan(30);
    }
  });

  it('keeps the committed allowlist reviewable', () => {
    expect(() => validateAllowlist(STRING_COVERAGE_ALLOWLIST)).not.toThrow();
    for (const entry of STRING_COVERAGE_ALLOWLIST) {
      // Long enough to be a reason rather than a label. Measured against the
      // shortest entry actually committed, not chosen for roundness.
      expect(entry.reason.length, `\`${entry.selector}\``).toBeGreaterThan(30);
    }
  });
});
