/**
 * Unit coverage for the declared-capability contract.
 *
 * The contract exists because a capability gate that skips is indistinguishable
 * from one that passed: with Docker stopped, a `t3-` run reported green having
 * executed nothing. Its two halves pull in opposite directions — a DECLARED
 * capability that is absent must fail the run, while an UNDECLARED one must be
 * allowed to skip — so both are asserted here, along with the derived allow list
 * that keeps the reporter consistent with the gates.
 *
 * Gate evaluation is exercised through `evaluateCapabilityGate` with an injected
 * environment: the real `requireTier` reads cached `execFileSync` probes, so a
 * test that went through it would assert whatever this host happens to have.
 */

import { describe, expect, it } from 'vitest';
import {
  ALL_CAPABILITIES,
  CAPABILITIES_ENV,
  evaluateCapabilityGate,
  parseDeclaredCapabilities,
  probeCommand,
  probeCommandKey,
  skipAllowList,
  type Capability,
  type CapabilityEnvironment,
} from './capabilities.js';

/** An environment where `present` lists exactly the available capabilities. */
function env(
  declared: readonly Capability[],
  present: readonly Capability[],
): CapabilityEnvironment {
  return {
    declared: new Set(declared),
    present: (cap) => present.includes(cap),
  };
}

const T3: readonly Capability[] = [
  'node',
  'pnpm',
  'go',
  'docker',
  'docker-dind',
  'browsers',
];

describe('parseDeclaredCapabilities', () => {
  it('parses a comma-separated list, tolerating whitespace and empties', () => {
    expect([...parseDeclaredCapabilities(' docker , go ,,')]).toEqual([
      'docker',
      'go',
    ]);
  });

  it('treats an unset or empty value as declaring nothing', () => {
    expect(parseDeclaredCapabilities(undefined).size).toBe(0);
    expect(parseDeclaredCapabilities('').size).toBe(0);
  });

  it('throws on an unknown id rather than silently un-declaring it', () => {
    expect(() => parseDeclaredCapabilities('docker,dokcer')).toThrow(
      /unknown capability "dokcer"/,
    );
    expect(() => parseDeclaredCapabilities('docker,dokcer')).toThrow(
      CAPABILITIES_ENV,
    );
  });

  it('accepts every id the probe table defines', () => {
    expect([...parseDeclaredCapabilities(ALL_CAPABILITIES.join(','))]).toEqual([
      ...ALL_CAPABILITIES,
    ]);
  });
});

describe('evaluateCapabilityGate', () => {
  it('runs when every requirement is present', () => {
    const gate = evaluateCapabilityGate(T3, 'T3', env(T3, T3));
    expect(gate.skip).toBe(false);
    expect(gate.missing).toEqual([]);
    expect(gate.reason).toBe('T3 prerequisites met');
  });

  it('THROWS when a declared capability is absent', () => {
    expect(() =>
      evaluateCapabilityGate(T3, 'T3', env(['docker'], ['node', 'pnpm', 'go'])),
    ).toThrow(/DECLARED in GCO_ACCEPTANCE_CAPS but ABSENT/);
  });

  it('names the absent capability, its label, and the way out', () => {
    let message = '';
    try {
      evaluateCapabilityGate(T3, 'T3', env(['docker'], ['node', 'pnpm', 'go']));
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toContain('"docker"');
    expect(message).toContain('Docker daemon (running)');
    expect(message).toContain('T3 requires');
    expect(message).toContain('declared: docker');
  });

  it('skips — with a visible reason — when the absent capability is undeclared', () => {
    const gate = evaluateCapabilityGate(T3, 'T3', env(['go'], ['node', 'pnpm', 'go']));
    expect(gate.skip).toBe(true);
    expect(gate.missing).toEqual(['docker', 'docker-dind', 'browsers']);
    expect(gate.reason).toContain('SKIP T3: missing capability');
    expect(gate.reason).toContain('Docker daemon (running)');
  });

  it('throws even when only one of several absent capabilities is declared', () => {
    expect(() =>
      evaluateCapabilityGate(T3, 'T3', env(['browsers'], ['node', 'pnpm'])),
    ).toThrow(/"browsers"/);
  });

  it('declaring a capability the gate does not require changes nothing', () => {
    const gate = evaluateCapabilityGate(['node'], 'T1', env(['docker'], ['node']));
    expect(gate.skip).toBe(false);
  });

  it('keeps the ad-hoc reason wording when no scope is given', () => {
    expect(evaluateCapabilityGate(['go'], '', env([], ['go'])).reason).toBe(
      'capabilities met',
    );
    expect(evaluateCapabilityGate(['go'], '', env([], [])).reason).toBe(
      'SKIP: missing capability — Go toolchain',
    );
  });
});

describe('probe commands', () => {
  it('resolves the three docker-backed capabilities through ONE command', () => {
    // `undeclaredMissingCapabilities()` runs at vitest-config load, before
    // anything collects. Three separate `docker info` spawns at a 20 s timeout
    // each is up to a minute of dead time on the default (undeclared) posture;
    // sharing the command means `commandCache` spawns once.
    const keys = (['docker', 'docker-dind', 'browsers'] as const).map((c) =>
      probeCommandKey(probeCommand(c)),
    );
    expect(new Set(keys).size).toBe(1);
    expect(keys[0]).toBe('docker info --format {{.ServerVersion}}');
  });

  it('keeps the independent toolchain probes distinct', () => {
    const keys = (['node', 'pnpm', 'go'] as const).map((c) =>
      probeCommandKey(probeCommand(c)),
    );
    expect(new Set(keys).size).toBe(3);
  });

  it('probes the docker DAEMON, not merely the CLI', () => {
    // `docker --version` exits 0 with the daemon stopped; `docker info` does not.
    expect(probeCommand('docker')).toContain('info');
  });
});

describe('skipAllowList', () => {
  it('is EMPTY when nothing is both undeclared and missing', () => {
    expect(skipAllowList([])).toEqual([]);
  });

  it('permits gated skips when a capability is undeclared and missing', () => {
    const allow = skipAllowList(['docker']);
    expect(allow).toHaveLength(1);
    // `NoUnexpectedSkips` requires BOTH globs to match; the entry is deliberately
    // blanket — the reporter cannot see WHY a test skipped (decisions.md §8).
    expect(allow[0]).toEqual({ file: '**', fullName: '*' });
  });
});
