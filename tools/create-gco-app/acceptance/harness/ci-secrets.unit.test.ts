/**
 * UNIT — `secretsMapProblems`, the rule structure (d) applies to a caller's explicit
 * `secrets:` map into a fleet-routed reusable (`portfolio/rules/secrets.md` §4).
 *
 * The callee side of every case is inlined: no rendered scaffold carries a
 * callee to mutate, because `interfaceFor` reads devkit's own
 * `.github/workflows/`. A required secret left unmapped is therefore proved
 * here, not by a scenario mutation.
 */

import { describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';
import { declaredSecretsOf, secretsMapProblems } from './ci-secrets.js';
import { extractInterface } from './reusable-contract.js';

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

describe('declaredSecretsOf', () => {
  // The path structure (d) takes: a callee's YAML → `extractInterface` (what
  // `interfaceFor` runs on the file) → `declaredSecretsOf` → `secretsMapProblems`.
  const CALLEE = `
on:
  workflow_call:
    secrets:
      REQUIRED_ONE:
        required: true
      OPTIONAL_ONE:
        required: false
      DEFAULTED_ONE:
        description: no required key, so GitHub treats it as optional
`;

  it('carries each declared secret with its required flag from on.workflow_call.secrets', () => {
    expect(declaredSecretsOf(extractInterface(parseYaml(CALLEE)))).toEqual([
      { name: 'REQUIRED_ONE', required: true },
      { name: 'OPTIONAL_ONE', required: false },
      { name: 'DEFAULTED_ONE', required: false },
    ]);
  });

  it('feeds the map rule: only the required secret is reported when nothing is mapped', () => {
    expect(
      secretsMapProblems({
        declared: declaredSecretsOf(extractInterface(parseYaml(CALLEE))),
        mapped: new Set(),
      }),
    ).toEqual(["declared secret 'REQUIRED_ONE' is not mapped"]);
  });

  it('gives no secrets for an unresolved callee or one that declares none', () => {
    expect(declaredSecretsOf(undefined)).toEqual([]);
    expect(
      declaredSecretsOf(extractInterface(parseYaml('on:\n  workflow_call: {}\n'))),
    ).toEqual([]);
  });
});
