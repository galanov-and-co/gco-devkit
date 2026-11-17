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

import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  ALL_CAPABILITIES,
  CAPABILITIES_ENV,
  evaluateCapabilityGate,
  GATE_REASON_PLACEHOLDER,
  normalizeGateReasons,
  parseDeclaredCapabilities,
  browsersInstalled,
  browsersPlanCommand,
  DIND_PROBE_IMAGE,
  dindProbeCommand,
  dindVisible,
  planInstallLocations,
  probeCommand,
  probeCommandKey,
  scaffoldPlaywrightVersion,
  type ProbeRunner,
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
  it('probes docker-dind and browsers by a check, not by the daemon probe', () => {
    // A reachable daemon shows neither: the fleet's DinD sidecar sees only the paths bound into it, and Playwright's
    // Chromium is a host install the daemon knows nothing about.
    expect(() => probeCommand('docker-dind')).toThrow(/check/);
    expect(() => probeCommand('browsers')).toThrow(/check/);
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

const scratchDirs: string[] = [];
afterAll(() => {
  for (const dir of scratchDirs) rmSync(dir, { recursive: true, force: true });
});

/** A scratch directory for one test, removed after the file. */
function scratch(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'cga-capabilities-unit-'));
  scratchDirs.push(dir);
  return dir;
}

describe('dindVisible', () => {
  /** A daemon that mounts `-v <host>:/probe` and answers `cat /probe/marker` from the host's file. */
  const sharingDaemon: ProbeRunner = (command) => {
    const mount = command[command.indexOf('-v') + 1]!;
    const hostDir = mount.slice(0, mount.indexOf(':/probe'));
    return readFileSync(path.join(hostDir, 'marker'), 'utf8') + '\n';
  };

  it('is true when the container reads back the marker written on the host', () => {
    expect(dindVisible(sharingDaemon, scratch())).toBe(true);
  });

  it('is false when the daemon does not see the host path', () => {
    // A DinD sidecar without the bind: the mount resolves to an empty directory in the daemon's own filesystem.
    expect(dindVisible(() => undefined, scratch())).toBe(false);
  });

  it('is false when the container prints something other than the marker', () => {
    expect(dindVisible(() => 'some-other-token\n', scratch())).toBe(false);
  });

  it('runs the pinned image over a read-only bind of a directory under the base, and removes it', () => {
    const base = scratch();
    let seen: readonly string[] = [];
    dindVisible((command) => {
      seen = command;
      return undefined;
    }, base);
    const mount = seen[seen.indexOf('-v') + 1]!;
    expect(path.dirname(mount.slice(0, mount.indexOf(':/probe')))).toBe(base);
    expect(seen).toEqual(dindProbeCommand(mount.slice(0, mount.indexOf(':/probe'))));
    expect(seen).toContain(DIND_PROBE_IMAGE);
    expect(mount.endsWith(':/probe:ro')).toBe(true);
    expect(readdirSync(base)).toEqual([]);
  });

  it('is false, not a throw, when the base cannot be written', () => {
    expect(dindVisible(sharingDaemon, path.join(scratch(), 'missing'))).toBe(false);
  });
});

describe('browsersInstalled', () => {
  /** Two install dirs, each with or without Playwright's completion marker, and a plan naming them. */
  function host(complete: readonly boolean[]): { plan: string } {
    const root = scratch();
    const lines = complete.map((done, i) => {
      const dir = path.join(root, `component-${i}`);
      mkdirSync(dir);
      if (done) writeFileSync(path.join(dir, 'INSTALLATION_COMPLETE'), '');
      return `Chrome for Testing ${i}\n  Install location:    ${dir}\n  Download url:        https://example.invalid/${i}.zip\n`;
    });
    return { plan: lines.join('\n') };
  }

  it('is true when every planned location holds the completion marker', () => {
    const { plan } = host([true, true]);
    expect(browsersInstalled(() => plan, '1.2.3')).toBe(true);
  });

  it('is false when one location lacks the completion marker', () => {
    const { plan } = host([true, false]);
    expect(browsersInstalled(() => plan, '1.2.3')).toBe(false);
  });

  it('is false when the plan command fails', () => {
    expect(browsersInstalled(() => undefined, '1.2.3')).toBe(false);
  });

  it('is false when the plan names no location', () => {
    expect(browsersInstalled(() => 'nothing to do\n', '1.2.3')).toBe(false);
  });

  it('asks the given Playwright version for a dry run of Chromium', () => {
    let seen: readonly string[] = [];
    browsersInstalled((command) => {
      seen = command;
      return undefined;
    }, '1.2.3');
    expect(seen).toEqual(browsersPlanCommand('1.2.3'));
    expect(seen).toEqual(['npx', '--yes', 'playwright@1.2.3', 'install', '--dry-run', 'chromium']);
  });

  it('reads each install location from the plan', () => {
    expect(
      planInstallLocations(
        'a\n  Install location:    /x/chromium-1\nb\n Install location: /y z/ffmpeg \n',
      ),
    ).toEqual(['/x/chromium-1', '/y z/ffmpeg']);
  });
});

describe('scaffoldPlaywrightVersion', () => {
  it('reads the exact @playwright/test the scaffold catalog pins', () => {
    expect(scaffoldPlaywrightVersion()).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it('refuses a range or a missing entry', () => {
    const dir = scratch();
    const ranged = path.join(dir, 'ranged.yaml');
    writeFileSync(ranged, "catalog:\n  '@playwright/test': ^1.2.3\n");
    expect(() => scaffoldPlaywrightVersion(ranged)).toThrow(/not an exact version/);
    const missing = path.join(dir, 'missing.yaml');
    writeFileSync(missing, 'catalog: {}\n');
    expect(() => scaffoldPlaywrightVersion(missing)).toThrow(/not an exact version/);
  });
});
