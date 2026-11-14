/**
 * Unit coverage for the declared-capability contract.
 *
 * The contract exists because a capability gate that skips is indistinguishable
 * from one that passed: with Docker stopped, a `run-` run reported green having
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
  GATE_REASON_PLACEHOLDER,
  normalizeGateReasons,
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

const RUN: readonly Capability[] = [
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
    const gate = evaluateCapabilityGate(RUN, 'run', env(RUN, RUN));
    expect(gate.skip).toBe(false);
    expect(gate.missing).toEqual([]);
    expect(gate.reason).toBe('run prerequisites met');
  });

  it('THROWS when a declared capability is absent', () => {
    expect(() =>
      evaluateCapabilityGate(RUN, 'run', env(['docker'], ['node', 'pnpm', 'go'])),
    ).toThrow(/DECLARED in GCO_ACCEPTANCE_CAPS but ABSENT/);
  });

  it('names the absent capability, its label, and the way out', () => {
    let message = '';
    try {
      evaluateCapabilityGate(RUN, 'run', env(['docker'], ['node', 'pnpm', 'go']));
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toContain('"docker"');
    expect(message).toContain('Docker daemon (running)');
    expect(message).toContain('run requires');
    expect(message).toContain('declared: docker');
  });

  it('skips — with a visible reason — when the absent capability is undeclared', () => {
    const gate = evaluateCapabilityGate(RUN, 'run', env(['go'], ['node', 'pnpm', 'go']));
    expect(gate.skip).toBe(true);
    expect(gate.missing).toEqual(['docker', 'docker-dind', 'browsers']);
    expect(gate.reason).toContain('SKIP run: missing capability');
    expect(gate.reason).toContain('Docker daemon (running)');
  });

  it('throws even when only one of several absent capabilities is declared', () => {
    expect(() =>
      evaluateCapabilityGate(RUN, 'run', env(['browsers'], ['node', 'pnpm'])),
    ).toThrow(/"browsers"/);
  });

  it('declaring a capability the gate does not require changes nothing', () => {
    const gate = evaluateCapabilityGate(['node'], 'structure', env(['docker'], ['node']));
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

describe('normalizeGateReasons', () => {
  // Every wording a gate gives, met and skipped, for a tier and the ad-hoc form.
  const reasons = [
    evaluateCapabilityGate(RUN, 'run', env([], RUN)).reason,
    evaluateCapabilityGate(RUN, 'run', env([], ['node', 'pnpm'])).reason,
    evaluateCapabilityGate(RUN, 'run', env([], [])).reason,
    evaluateCapabilityGate(['go'], '', env([], ['go'])).reason,
    evaluateCapabilityGate(['go'], '', env([], [])).reason,
    evaluateCapabilityGate([...ALL_CAPABILITIES], '', env([], [])).reason,
  ];

  it('titles a test the same whatever this host has', () => {
    for (const reason of reasons) {
      expect(normalizeGateReasons(`make build passes [positive] (${reason})`)).toBe(
        `make build passes [positive] (${GATE_REASON_PLACEHOLDER})`,
      );
      expect(normalizeGateReasons(`${reason} — the block is present`)).toBe(
        `${GATE_REASON_PLACEHOLDER} — the block is present`,
      );
    }
  });

  it('leaves a title with no gate reason as it is', () => {
    const title = 'protects edge/d1/main/migrations (Docker daemon (running) aside)';
    expect(normalizeGateReasons(title)).toBe(title);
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
