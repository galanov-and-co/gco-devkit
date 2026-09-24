/**
 * UNIT — `secretsMapProblems`, the rule T1 (d) applies to a caller's explicit
 * `secrets:` map into a fleet-routed reusable (`portfolio/rules/secrets.md` §4).
 *
 * The callee side of every case is inlined: no rendered scaffold carries a
 * callee to mutate, because `interfaceFor` reads devkit's own
 * `.github/workflows/`. A required secret left unmapped is therefore proved
 * here, not by a scenario mutation.
 */

import { describe, expect, it } from 'vitest';
import { secretsMapProblems } from './ci-secrets.js';

describe('secretsMapProblems', () => {
  it('(i) leaves an OPTIONAL declared secret the caller does not map unreported', () => {
    expect(
      secretsMapProblems({
        declared: [
          { name: 'PACKAGES_READ_TOKEN', required: false },
          { name: 'AUTH_SECRET', required: false },
        ],
        mapped: new Set(['PACKAGES_READ_TOKEN']),
      }),
    ).toEqual([]);
  });

  it('(ii) reports a REQUIRED declared secret the caller does not map', () => {
    expect(
      secretsMapProblems({
        declared: [
          { name: 'PACKAGES_READ_TOKEN', required: false },
          { name: 'X', required: true },
        ],
        mapped: new Set(['PACKAGES_READ_TOKEN']),
      }),
    ).toEqual(["declared secret 'X' is not mapped"]);
  });

  it('(iii) reports a mapped secret the callee does not declare', () => {
    expect(
      secretsMapProblems({
        declared: [{ name: 'PACKAGES_READ_TOKEN', required: false }],
        mapped: new Set(['PACKAGES_READ_TOKEN', 'X']),
      }),
    ).toEqual(["maps 'X', which the callee does not declare"]);
  });

  it('accepts a map that supplies every required and some optional secrets', () => {
    expect(
      secretsMapProblems({
        declared: [
          { name: 'A', required: true },
          { name: 'B', required: false },
          { name: 'C', required: false },
        ],
        mapped: new Set(['A', 'B']),
      }),
    ).toEqual([]);
  });
});
