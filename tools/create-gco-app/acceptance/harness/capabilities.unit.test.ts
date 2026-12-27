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

import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import {
  ALL_CAPABILITIES,
  CAPABILITIES_ENV,
  evaluateCapabilityGate,
  GATE_REASON_PLACEHOLDER,
  normalizeGateReasons,
  parseDeclaredCapabilities,
  parseSharedVerdicts,
  PROBE_ONCE_ENV,
  PROBE_VERDICTS_ENV,
  shareProbeVerdicts,
  type ProbeVerdict,
  browsersInstalled,
  browsersPlanCommand,
  DIND_PROBE_IMAGE,
  dindProbeCommand,
  dindVisible,
  mountCovering,
  runProbeCommand,
  planInstallLocations,
  probeCommand,
  probeCommandKey,
  scaffoldPlaywrightVersion,
  type ProbeOutcome,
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

  it("carries each absent capability's cause from the probe, so the log says why", () => {
    const withCause: CapabilityEnvironment = {
      ...env(['docker-dind'], ['node', 'pnpm', 'go', 'docker', 'browsers']),
      cause: (cap) => (cap === 'docker-dind' ? 'marker in /t/x: `docker run …` exited 1' : undefined),
    };
    expect(() => evaluateCapabilityGate(RUN, 'run', withCause)).toThrow(
      'why "docker-dind" is absent: marker in /t/x: `docker run …` exited 1',
    );
    expect(() => evaluateCapabilityGate(RUN, 'run', env(['docker-dind'], ['node']))).toThrow(
      'why "docker-dind" is absent: (the probe gave no cause)',
    );
  });

  it('says a capability could not be probed, not that it is absent, when its check could not run', () => {
    const unprobed: CapabilityEnvironment = {
      ...env(['docker-dind', 'go'], ['node', 'pnpm', 'go', 'docker', 'browsers']),
      cause: () => 'the pull failed',
      unprobed: (cap) => cap === 'docker-dind',
    };
    expect(() => evaluateCapabilityGate(RUN, 'run', unprobed)).toThrow(
      /but COULD NOT BE PROBED on this host[^]*why "docker-dind" could not be probed: the pull failed/,
    );
    // With another capability truly absent, the headline says so and each cause keeps its own word.
    const mixed = { ...unprobed, present: (cap: Capability) => cap !== 'docker-dind' && cap !== 'go' };
    expect(() => evaluateCapabilityGate(RUN, 'run', mixed)).toThrow(
      /but ABSENT on this host[^]*why "go" is absent[^]*why "docker-dind" could not be probed/,
    );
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
    // blanket — the reporter cannot see WHY a test skipped.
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

describe('runProbeCommand', () => {
  const node = process.execPath;

  it('returns stdout on exit 0', () => {
    expect(runProbeCommand([node, '-e', 'process.stdout.write("hi")'], { timeoutMs: 20_000 })).toEqual({
      ok: true,
      stdout: 'hi',
    });
  });

  it('runs in the given folder', () => {
    const cwd = realpathSync(tmpdir());
    const command = [node, '-e', 'process.stdout.write(process.cwd())'] as const;
    expect(runProbeCommand(command, { timeoutMs: 20_000, cwd })).toEqual({ ok: true, stdout: cwd });
  });

  it('names the exit code and quotes stderr on a non-zero exit', () => {
    const out = runProbeCommand(
      [node, '-e', 'process.stderr.write("cat: can\'t open\\n  /probe/marker"); process.exit(3)'],
      { timeoutMs: 20_000 },
    );
    expect(out.ok).toBe(false);
    expect(!out.ok && out.cause).toMatch(/ exited 3 after \d+ ms; stderr: cat: can't open \/probe\/marker$/);
  });

  it('says (empty) when a failing command wrote no stderr', () => {
    const out = runProbeCommand([node, '-e', 'process.exit(1)'], { timeoutMs: 20_000 });
    expect(!out.ok && out.cause).toMatch(/ exited 1 after \d+ ms; stderr: \(empty\)$/);
  });

  it('names a timeout and its budget', () => {
    const out = runProbeCommand([node, '-e', 'setTimeout(() => {}, 30_000)'], { timeoutMs: 300 });
    expect(!out.ok && out.cause).toMatch(/ timed out after \d+ ms \(budget 300 ms\)/);
  });

  it('names a binary that cannot run', () => {
    const out = runProbeCommand(['cga-no-such-binary-for-probe'], { timeoutMs: 20_000 });
    expect(!out.ok && out.cause).toMatch(/^`cga-no-such-binary-for-probe` could not run: .*ENOENT/);
  });
});

describe('mountCovering', () => {
  // Two lines of a fleet job container's table: its overlay root, and the host directory bound at TMPDIR.
  const table = [
    '600 500 0:51 / / rw,relatime master:1 - overlay overlay rw,lowerdir=/x',
    '612 600 8:1 /data/gco/runner-1/tmp /tmp/runner\\0401 rw,relatime - ext4 /dev/sda1 rw',
    '',
  ].join('\n');

  it('names the bind a path under it lies on, with the host directory it binds', () => {
    expect(mountCovering(table, '/tmp/runner 1/cga-dind-probe-abc')).toBe(
      '/tmp/runner 1 (ext4 /dev/sda1 root /data/gco/runner-1/tmp)',
    );
  });

  it('names the root filesystem for a path no bind covers', () => {
    expect(mountCovering(table, '/tmp/runner 10/x')).toBe('/ (overlay overlay)');
  });

  it('takes the later of two mounts on one point, as the kernel stacks them', () => {
    const stacked = `${table}700 612 0:60 / /tmp/runner\\0401 rw - tmpfs tmpfs rw\n`;
    expect(mountCovering(stacked, '/tmp/runner 1/x')).toBe('/tmp/runner 1 (tmpfs tmpfs)');
  });
});

describe('dindVisible', () => {
  /** A daemon that already holds the image and answers its `docker run` as `daemon` does. */
  const holding =
    (daemon: ProbeRunner): ProbeRunner =>
    (command, options) =>
      command[1] === 'image' ? { ok: true, stdout: 'sha256:0\n' } : daemon(command, options);
  /** A daemon that mounts `-v <host>:/probe` and answers `cat /probe/marker` from the host's file. */
  const sharingDaemon: ProbeRunner = holding((command) => {
    const mount = command[command.indexOf('-v') + 1]!;
    const hostDir = mount.slice(0, mount.indexOf(':/probe'));
    return { ok: true, stdout: readFileSync(path.join(hostDir, 'marker'), 'utf8') + '\n' };
  });
  const failing =
    (cause: string): ProbeRunner =>
    holding((): ProbeOutcome => ({ ok: false, cause }));
  const table = '600 500 0:51 / / rw - overlay overlay rw\n';

  it('is present when the container reads back the marker written on the host', () => {
    expect(dindVisible(sharingDaemon, scratch(), { mountinfo: table })).toEqual({ present: true });
  });

  it('is absent when the daemon does not see the host path, naming the dir, its mount and the exit', () => {
    // A DinD sidecar without the bind: the mount resolves to an empty directory in the daemon's own filesystem.
    const base = scratch();
    const verdict = dindVisible(failing("`docker run …` exited 1 after 900 ms; stderr: cat: can't open"), base, { mountinfo: table });
    expect(verdict.present).toBe(false);
    expect(verdict.cause).toMatch(
      new RegExp(`^marker in ${base}/cga-dind-probe-\\w+, on mount / \\(overlay overlay\\): \`docker run …\` exited 1 `),
    );
  });

  it('is absent on a timeout, carrying the runner\'s cause', () => {
    const verdict = dindVisible(failing('`docker run …` timed out after 120001 ms (budget 120000 ms)'), scratch(), { mountinfo: table });
    expect(verdict.cause).toContain('timed out after 120001 ms (budget 120000 ms)');
  });

  it('leaves the mount out where there is no mount table', () => {
    const verdict = dindVisible(failing('x'), scratch(), { mountinfo: null });
    expect(verdict.cause).toMatch(/^marker in \S+: x$/);
  });

  it('is absent when the container prints something other than the marker, quoting it', () => {
    const verdict = dindVisible(holding(() => ({ ok: true, stdout: 'some-other-token\n' })), scratch(), { mountinfo: table });
    expect(verdict.present).toBe(false);
    expect(verdict.cause).toMatch(/: the container printed "some-other-token", not the marker's token$/);
  });

  it('runs the pinned image over a read-only bind of a directory under the base, and removes it', () => {
    const base = scratch();
    let seen: readonly string[] = [];
    dindVisible(
      holding((command) => {
        seen = command;
        return { ok: false, cause: 'x' };
      }),
      base,
      { mountinfo: table },
    );
    const mount = seen[seen.indexOf('-v') + 1]!;
    expect(path.dirname(mount.slice(0, mount.indexOf(':/probe')))).toBe(base);
    expect(seen).toEqual(dindProbeCommand(mount.slice(0, mount.indexOf(':/probe'))));
    expect(seen).toContain(DIND_PROBE_IMAGE);
    expect(mount.endsWith(':/probe:ro')).toBe(true);
    expect(readdirSync(base)).toEqual([]);
  });

  it('is absent, not a throw, when the base cannot be written, naming the base', () => {
    const base = path.join(scratch(), 'missing');
    const verdict = dindVisible(sharingDaemon, base, { mountinfo: table });
    expect(verdict.present).toBe(false);
    expect(verdict.cause).toMatch(new RegExp(`^could not write the marker under ${base}: ENOENT`));
  });

  /** A daemon without the image: its first `failures` pulls fail, then `sharingDaemon` answers. */
  const pulling = (failures: number, inspectCause = '`docker image inspect …` exited 1; stderr: No such image: x') => {
    const pulls: number[] = [];
    const sleeps: number[] = [];
    const daemon: ProbeRunner = (command, options) => {
      if (command[1] === 'image') return { ok: false, cause: inspectCause };
      if (command[1] !== 'pull') return sharingDaemon(command, options);
      pulls.push(options.timeoutMs);
      return pulls.length <= failures ? { ok: false, cause: `pull ${String(pulls.length)} refused` } : { ok: true, stdout: '' };
    };
    return { pulls, sleeps, probe: () => dindVisible(daemon, scratch(), { mountinfo: table, sleep: (ms) => sleeps.push(ms) }) };
  };

  it('pulls a missing image apart from the run, retrying a refused pull after a pause', () => {
    const fresh = pulling(2);
    expect(fresh.probe()).toEqual({ present: true });
    expect(fresh.pulls).toEqual([300_000, 300_000, 300_000]);
    expect(fresh.sleeps).toEqual([20_000, 60_000]);
  });

  it('says it could not probe when every pull fails, not that the mount is invisible', () => {
    const refused = pulling(3);
    expect(refused.probe()).toEqual({
      present: false,
      cause: 'pulling the probe image failed 3 times, the last: pull 3 refused',
      unprobed: true,
    });
  });

  it('neither pulls nor waits when the daemon does not answer', () => {
    const down = pulling(0, 'Cannot connect to the Docker daemon');
    expect(down.probe()).toEqual({ present: false, cause: 'Cannot connect to the Docker daemon' });
    expect([down.pulls, down.sleeps]).toEqual([[], []]);
  });
});

describe('browsersInstalled', () => {
  /** Two install dirs, each with or without Playwright's completion marker, and a plan naming them. */
  function host(complete: readonly boolean[]): { plan: ProbeOutcome; dirs: string[] } {
    const root = scratch();
    const dirs: string[] = [];
    const lines = complete.map((done, i) => {
      const dir = path.join(root, `component-${i}`);
      mkdirSync(dir);
      dirs.push(dir);
      if (done) writeFileSync(path.join(dir, 'INSTALLATION_COMPLETE'), '');
      return `Chrome for Testing ${i}\n  Install location:    ${dir}\n  Download url:        https://example.invalid/${i}.zip\n`;
    });
    return { plan: { ok: true, stdout: lines.join('\n') }, dirs };
  }

  it('is present when every planned location holds the completion marker', () => {
    const { plan } = host([true, true]);
    expect(browsersInstalled(() => plan, '1.2.3')).toEqual({ present: true });
  });

  it('is absent when one location lacks the completion marker, naming it', () => {
    const { plan, dirs } = host([true, false]);
    expect(browsersInstalled(() => plan, '1.2.3')).toEqual({
      present: false,
      cause: `no INSTALLATION_COMPLETE in ${dirs[1]!}`,
    });
  });

  it('is absent when the plan command fails, with its cause', () => {
    expect(browsersInstalled(() => ({ ok: false, cause: 'npx exited 1' }), '1.2.3')).toEqual({
      present: false,
      cause: 'npx exited 1',
    });
  });

  it('is absent when the plan names no location', () => {
    expect(browsersInstalled(() => ({ ok: true, stdout: 'nothing to do\n' }), '1.2.3').present).toBe(false);
  });

  it('asks the given Playwright version for a dry run of Chromium', () => {
    let seen: readonly string[] = [];
    browsersInstalled((command) => {
      seen = command;
      return { ok: false, cause: 'x' };
    }, '1.2.3');
    expect(seen).toEqual(browsersPlanCommand('1.2.3'));
    expect(seen).toEqual(['npx', '--yes', 'playwright@1.2.3', 'install', '--dry-run', 'chromium']);
  });

  it('asks from the temporary folder, where npx finds no hoisted copy of the same version', () => {
    let folder: string | undefined;
    browsersInstalled((_, { cwd }) => {
      folder = cwd;
      return { ok: false, cause: 'x' };
    }, '1.2.3');
    expect(folder).toBe(tmpdir());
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

describe('verdicts shared with the forks (gco-devkit#1340)', () => {
  const present = Object.fromEntries(ALL_CAPABILITIES.map((c) => [c, { present: true }]));

  it('reads an unset value as nothing shared', () => {
    expect(parseSharedVerdicts(undefined)).toBeUndefined();
  });

  it('reads a verdict for every capability, an absent one with its cause', () => {
    const verdicts = parseSharedVerdicts(
      JSON.stringify({
        ...present,
        docker: { present: false, cause: '`docker info` exited 1' },
        'docker-dind': { present: false, cause: 'the pull failed', unprobed: true },
      }),
    );
    expect(verdicts?.get('node')).toEqual({ present: true });
    expect(verdicts?.get('docker')).toEqual({ present: false, cause: '`docker info` exited 1' });
    expect(verdicts?.get('docker-dind')).toEqual({ present: false, cause: 'the pull failed', unprobed: true });
  });

  it.each([
    ['not JSON', '{', /not JSON/],
    ['an array', '[]', /not an object of verdicts/],
    ['an unknown capability', JSON.stringify({ ...present, gpu: { present: true } }), /unknown capability gpu/],
    ['a missing capability', JSON.stringify({ ...present, go: undefined }), /go has no valid verdict/],
    ['an absent verdict with no cause', JSON.stringify({ ...present, go: { present: false } }), /go has no valid verdict/],
    ['a present verdict marked unprobed', JSON.stringify({ ...present, go: { present: true, unprobed: true } }), /go has no valid verdict/],
    ['a present flag that is not a boolean', JSON.stringify({ ...present, go: { present: 'yes' } }), /go has no valid verdict/],
  ])('refuses %s rather than reading it as present or absent', (_label, raw, message) => {
    expect(() => parseSharedVerdicts(raw)).toThrow(message);
  });

  it('probes each capability once and writes the verdicts, only when the run asks for it', () => {
    const probed: Capability[] = [];
    const verdictOf = (c: Capability): ProbeVerdict => {
      probed.push(c);
      return c === 'go' ? { present: false, cause: 'no go' } : { present: true };
    };
    const env: NodeJS.ProcessEnv = { [PROBE_ONCE_ENV]: '1' };
    expect(shareProbeVerdicts(env, verdictOf)).toBe(true);
    expect(probed).toEqual([...ALL_CAPABILITIES]);
    expect(parseSharedVerdicts(env[PROBE_VERDICTS_ENV])?.get('go')).toEqual({ present: false, cause: 'no go' });

    // Already shared: the config evaluated twice probes nothing again.
    expect(shareProbeVerdicts(env, verdictOf)).toBe(false);
    expect(probed).toHaveLength(ALL_CAPABILITIES.length);

    const executing: NodeJS.ProcessEnv = {};
    expect(shareProbeVerdicts(executing, verdictOf)).toBe(false);
    expect(executing[PROBE_VERDICTS_ENV]).toBeUndefined();
    expect(probed).toHaveLength(ALL_CAPABILITIES.length);
  });

  it('answers a gate in a fresh module from the inherited verdicts, without probing', async () => {
    // A fork's view: the verdicts say Docker is absent, whatever this host has. Reading them, not probing, is what
    // gives the shared cause back; a probe would name `docker info` or a container run instead. A fresh module
    // instance reads the env as a fork's first import does.
    const docker = { present: false, cause: 'shared by the main process', unprobed: true };
    const verdicts = JSON.stringify({ ...present, docker });
    vi.stubEnv(PROBE_VERDICTS_ENV, verdicts);
    vi.resetModules();
    try {
      const fresh = await import('./capabilities.js');
      expect(fresh.has('docker')).toBe(false);
      expect(fresh.hostCapabilityEnvironment().cause?.('docker')).toBe('shared by the main process');
      expect(fresh.hostCapabilityEnvironment().unprobed?.('docker')).toBe(true);
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });
});
