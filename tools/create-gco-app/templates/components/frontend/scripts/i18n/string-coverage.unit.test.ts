/**
 * The string-coverage sweep's PROPERTY, over plain data.
 *
 * DOM-free, like its subject: every case here is a decision the predicate makes,
 * so none of them needs a parser or a build. The extraction is covered
 * separately by `./string-coverage-scan.unit.test.ts`, which runs inside a
 * generated project because its subject imports `jsdom`.
 */

import { describe, expect, it } from 'vitest';

import { STRING_COVERAGE_ALLOWLIST } from './string-coverage-allowlist.ts';
import type { AllowlistEntry, CoverageInput, CoveredLocus } from './string-coverage.ts';
import {
  COPY_BEARING_META,
  NON_COPY_META,
  USER_FACING_ATTRIBUTES,
  bracketResidue,
  coverage,
  COVERAGE_REMEDIES,
  formatReport,
  isBracketed,
  residueHasLetters,
  validateAllowlist,
} from './string-coverage.ts';

function locus(overrides: Partial<CoveredLocus> = {}): CoveredLocus {
  return {
    file: 'en-XA/index.html',
    element: 'p (#1)',
    attribute: '#text',
    value: '[Ýöûŕ áþþļîçáţîöñ · · ]',
    kind: 'text',
    allowlistMatches: [],
    ...overrides,
  };
}

function input(overrides: Partial<CoverageInput> = {}): CoverageInput {
  return {
    pseudoTag: 'en-XA',
    documents: 3,
    pseudoDocuments: 1,
    loci: [locus()],
    unclassifiedMetas: [],
    metasSeen: 2,
    metasCopyBearing: 1,
    metasNonCopy: 1,
    allowlist: [],
    // Two markets: the default for these fixtures, so an entry with a
    // `locale-switcher` precondition is APPLICABLE unless a test says otherwise.
    userFacingLocales: 2,
    ...overrides,
  };
}

describe('the bracket residue', () => {
  it('strips every bracketed run, not only the first', () => {
    expect(bracketResidue('[a] and [b]')).toBe(' and ');
  });

  it('accepts a COMPOSED value, which is the shape the template actually emits', () => {
    // Svelte's `{label}: {count}` renders `[Çöûñţ ·]: 0` — bracket-delimited in
    // part, with a letter-free remainder. A "starts with `[`" rule would pass it
    // and a "whole value is bracketed" rule would fail it; both would be wrong.
    expect(residueHasLetters('[Çöûñţ ·]: 0')).toBe(false);
    expect(isBracketed('[Çöûñţ ·]: 0')).toBe(true);
  });

  it('reports a PARTIALLY hardcoded value, which is the defect', () => {
    expect(residueHasLetters('[Çöûñţ ·]: 0 items')).toBe(true);
    expect(bracketResidue('[Çöûñţ ·]: 0 items').trim()).toBe(': 0 items');
  });

  it('leaves numbers alone, so `Intl`-formatted values need no allowlist entry', () => {
    expect(residueHasLetters('1 234,56')).toBe(false);
    expect(residueHasLetters('12/08/2026')).toBe(false);
  });

  it('is FAIL-CLOSED on an unterminated bracket run', () => {
    // A truncated `[` is a transform defect, and swallowing the rest of the
    // value would hide exactly the strings that defect produced.
    expect(bracketResidue('[unterminated run')).toBe('[unterminated run');
    expect(residueHasLetters('[unterminated run')).toBe(true);
  });
});

describe('the covered-surface classification', () => {
  it('is the five attributes the rule names, pinned here as a literal', () => {
    // This is a pin on THIS set, not a comparison: the rule lives in
    // `packages/eslint-rules`, which does not exist in a generated project,
    // where this file also runs. The cross-file comparison is devkit-side, at
    // `acceptance/tests/devkit-user-facing-attributes.unit.test.ts`.
    expect([...USER_FACING_ATTRIBUTES].sort()).toEqual([
      'alt',
      'aria-label',
      'label',
      'placeholder',
      'title',
    ]);
  });

  it('puts every <meta> in exactly one bucket, each with a reason', () => {
    const copy = Object.keys(COPY_BEARING_META);
    const machine = Object.keys(NON_COPY_META);
    expect(copy.length).toBeGreaterThan(0);
    expect(machine.length).toBeGreaterThan(0);
    expect(copy.filter((name) => Object.hasOwn(NON_COPY_META, name))).toEqual([]);
    for (const reason of [...Object.values(COPY_BEARING_META), ...Object.values(NON_COPY_META)]) {
      expect(reason.trim()).not.toBe('');
    }
  });
});

describe('validateAllowlist', () => {
  const sound: AllowlistEntry = { selector: 'h1', attribute: '#text', reason: 'the project name' };

  it('accepts the committed allowlist', () => {
    expect(STRING_COVERAGE_ALLOWLIST.length).toBeGreaterThan(0);
    expect(() => validateAllowlist(STRING_COVERAGE_ALLOWLIST)).not.toThrow();
  });

  it('rejects a wildcard selector', () => {
    expect(() => validateAllowlist([{ ...sound, selector: '*' }])).toThrow(/wildcard selector/u);
    expect(() => validateAllowlist([{ ...sound, selector: 'div *' }])).toThrow(
      /wildcard selector/u,
    );
  });

  it('rejects a wildcard attribute and an empty reason and an empty selector', () => {
    expect(() => validateAllowlist([{ ...sound, attribute: '*' }])).toThrow(/wildcard attribute/u);
    expect(() => validateAllowlist([{ ...sound, reason: '  ' }])).toThrow(/empty reason/u);
    expect(() => validateAllowlist([{ ...sound, selector: '' }])).toThrow(/empty selector/u);
  });
});

describe('the verdict', () => {
  it('is clean when every locus is bracketed', () => {
    const report = coverage(input());
    expect(report.status).toBe('clean');
    expect(report.findings).toEqual([]);
    expect(report.counts.bracketed).toBe(1);
  });

  it('reports an uncovered locus with its file, element, locus and residue', () => {
    const report = coverage(
      input({
        loci: [locus(), locus({ element: 'p (#2)', value: 'Contact support' })],
      }),
    );
    expect(report.status).toBe('uncovered');
    expect(report.findings).toHaveLength(1);
    expect(report.findings[0]?.kind).toBe('uncovered');
    expect(formatReport(report)).toContain('p (#2)');
    expect(formatReport(report)).toContain('Contact support');
    // The remedy rides on the formatted report — a finding without one makes
    // every reader rediscover the fix.
    expect(formatReport(report)).toContain(COVERAGE_REMEDIES.uncovered);
    // Not interchangeable with the unproven one, which sends the reader to
    // rebuild rather than to the catalog.
    expect(formatReport(report)).not.toContain(COVERAGE_REMEDIES.unproven);
  });

  /**
   * The precondition is the ONE escape from the dead-entry check, and it has to
   * be tested in both directions or it becomes a way to carry a dead entry.
   *
   * The surface it exists for is real: the locale switcher is mounted only above
   * one user-facing locale, so a DEFAULT scaffold — one market plus the
   * pseudo-locale — emits no `a[hreflang]` endonym at all. Without this, the
   * endonym entry is reported dead and the sweep exits 1 on every new project.
   */
  describe('an allowlist entry with an unmet precondition', () => {
    const conditional: AllowlistEntry = {
      selector: 'a[hreflang]',
      attribute: '#text',
      requires: 'locale-switcher',
      reason: 'locale endonyms in the switcher',
    };

    it('is INAPPLICABLE, not dead, at one user-facing locale', () => {
      const report = coverage(input({ allowlist: [conditional], userFacingLocales: 1 }));
      expect(report.findings.filter((f) => f.kind === 'dead-entry')).toEqual([]);
      expect(report.status).toBe('clean');
      expect(report.counts.allowlistInapplicable).toBe(1);
      // Reported, not silent: an entry that grades nothing must still be visible
      // in the counts, or "inapplicable" is indistinguishable from "not there".
      expect(formatReport(report)).toContain('1 inapplicable at 1 user-facing locale(s)');
    });

    it('is DEAD once the precondition is met and it still matches nothing', () => {
      const report = coverage(input({ allowlist: [conditional], userFacingLocales: 2 }));
      expect(report.findings.map((f) => f.kind)).toEqual(['dead-entry']);
      expect(report.status).toBe('uncovered');
      expect(report.counts.allowlistInapplicable).toBe(0);
    });

    it('does not exempt an UNCONDITIONAL entry from the dead-entry check', () => {
      // The abuse this must not enable: dropping `requires` must leave the entry
      // dead at one user-facing locale too.
      const unconditional: AllowlistEntry = {
        selector: conditional.selector,
        attribute: conditional.attribute,
        reason: conditional.reason,
      };
      const report = coverage(input({ allowlist: [unconditional], userFacingLocales: 1 }));
      expect(report.findings.map((f) => f.kind)).toEqual(['dead-entry']);
    });
  });

  it('prints no remedy on a clean report', () => {
    const report = coverage(input());
    expect(report.status).toBe('clean');
    expect(formatReport(report)).not.toContain('\u2192');
  });

  it('does not report a locus an allowlist entry matched', () => {
    const allowlist: AllowlistEntry[] = [{ selector: 'h1', reason: 'the project name' }];
    const report = coverage(
      input({
        loci: [locus(), locus({ element: 'h1 (#1)', value: 'main', allowlistMatches: [0] })],
        allowlist,
      }),
    );
    expect(report.status).toBe('clean');
    expect(report.counts.allowlisted).toBe(1);
    expect(report.counts.allowlistMatched).toBe(1);
  });

  it('FAILS a dead allowlist entry, with the denominator it was counted against', () => {
    const allowlist: AllowlistEntry[] = [{ selector: 'figcaption', reason: 'a gone surface' }];
    const report = coverage(input({ allowlist }));
    expect(report.status).toBe('uncovered');
    expect(report.findings[0]?.kind).toBe('dead-entry');
    expect(report.findings[0]?.reason).toContain('1 pseudo document(s)');
    expect(report.counts.allowlistMatched).toBe(0);
  });

  it('FAILS an unclassified <meta> rather than skipping it', () => {
    const report = coverage(
      input({
        unclassifiedMetas: [
          { file: 'en-XA/index.html', name: 'dc.subject', content: 'Quarterly earnings' },
        ],
      }),
    );
    expect(report.status).toBe('uncovered');
    expect(report.findings[0]?.kind).toBe('unclassified-meta');
    expect(report.findings[0]?.element).toContain('dc.subject');
  });
});

describe('the self-proof, which fires BEFORE any absence is believed', () => {
  it('fails an empty tree rather than reporting it clean', () => {
    const report = coverage(input({ documents: 0, pseudoDocuments: 0, loci: [] }));
    expect(report.status).toBe('unproven');
    expect(report.message).toContain('Build first');
  });

  it('fails a build that emitted no pseudo document', () => {
    const report = coverage(input({ pseudoDocuments: 0, loci: [] }));
    expect(report.status).toBe('unproven');
    expect(report.message).toContain('no pseudo document');
  });

  it('fails a pseudo document with no covered locus at all', () => {
    const report = coverage(input({ loci: [] }));
    expect(report.status).toBe('unproven');
    expect(report.message).toContain('0 covered loci');
  });

  it('fails a catalog replaced with an ENGLISH copy — nothing is bracketed', () => {
    const report = coverage({
      ...input({ loci: [locus({ value: 'Your application is ready' })] }),
    });
    expect(report.status).toBe('unproven');
    expect(report.message).toContain('bracket-delimited');
    // And it outranks the finding it would otherwise have produced: an absence
    // verdict computed against no instrument is worse than no verdict.
    expect(report.findings.length).toBeGreaterThan(0);
  });

  it('carries every denominator in the clean message', () => {
    const message = coverage(input()).message;
    expect(message).toContain('1 covered locus(es)');
    expect(message).toContain('1 pseudo document(s) of 3 swept');
    expect(message).toContain('2 <meta content> seen');
  });
});
