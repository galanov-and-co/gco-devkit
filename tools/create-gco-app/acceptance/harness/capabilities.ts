/**
 * Tier + capability matrix for the acceptance suite.
 *
 * A *tier* governs how much of the positive and negative phases runs; a
 * *capability* is an external prerequisite (a tool/daemon being present).
 *
 * ── The declared-capability contract ─────────────────────────────────────────
 * A skip is only honest when the host was never expected to have the
 * capability. A run therefore DECLARES what it expects, in `GCO_ACCEPTANCE_CAPS`
 * (comma-separated capability ids, e.g. `GCO_ACCEPTANCE_CAPS=docker,go`):
 *
 *  - a DECLARED capability that is absent ⇒ the gate THROWS. Skipping would let
 *    a Docker-less host report green having executed nothing;
 *  - an UNDECLARED capability that is absent ⇒ a VISIBLE skip with a reason,
 *    and `skipAllowList()` (read by `vitest.acceptance.config.ts`) permits it
 *    for the `NoUnexpectedSkips` reporter.
 *
 * Declaring nothing is the permissive default: every capability gate may skip.
 * Declaring everything you expect is the posture a real run should take.
 *
 * The allow list is DERIVED in the vitest config, not emitted from the gate:
 * the reporter takes `allow` in its constructor in the main process while the
 * gates run in forked workers with no channel back. This module probes with
 * plain `execFileSync` and imports nothing from vitest, so the config can
 * import it directly.
 *
 * Usage in a test file:
 *
 *   import { requireTier, Tier } from '../harness/capabilities.js';
 *
 *   describe('worker build [build]', () => {
 *     const gate = requireTier(Tier.Build);
 *     it.skipIf(gate.skip)(gate.reason ?? 'runs', async () => { ... });
 *   });
 *
 * Capability detection is cached for the lifetime of the vitest process —
 * each probe runs at most once.
 */

import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { SkipAllowEntry } from '@galanov-and-co/vitest-no-skips';
import { parse as parseYaml } from 'yaml';
import { suiteBase } from './suite-base.js';

/** The three cost tiers. Every tier always generates. */
export enum Tier {
  /** Structural — seconds, no install. */
  Structure = 'structure',
  /** Install + typecheck — minutes. Needs Node/pnpm + Go. */
  Build = 'build',
  /** Full execution — slow. Needs Go + Docker (incl. DinD) + browsers. */
  Run = 'run',
}

/** Named external capabilities a tier may require. */
export type Capability = 'node' | 'pnpm' | 'go' | 'docker' | 'docker-dind' | 'browsers';

/**
 * What one probe command did: its stdout on exit 0, otherwise why it failed, in words a log reader can act on (the
 * exit code and stderr, a timeout, a missing binary).
 */
export type ProbeOutcome =
  | { readonly ok: true; readonly stdout: string }
  | { readonly ok: false; readonly cause: string };

/** Runs one probe command. Injectable so the checks unit-test without a daemon. */
export type ProbeRunner = (
  command: readonly [string, ...string[]],
  options: { readonly timeoutMs: number; readonly cwd?: string },
) => ProbeOutcome;

/** A check's answer: whether the capability is present and, when it is not, why. */
export interface ProbeVerdict {
  readonly present: boolean;
  /** Why the capability reads absent: what the check did and what it saw. Set whenever `present` is false. */
  readonly cause?: string;
  /** True when the check could not run, so `present: false` says nothing about the capability. */
  readonly unprobed?: true;
}

interface CapabilityProbe {
  readonly id: Capability;
  /** Human-readable name for skip reasons. */
  readonly label: string;
  /**
   * A command whose exit 0 means "available", declared as data so probes sharing a command are visibly the same
   * probe and share one spawn through `commandCache`; or a check that reads what its commands print.
   */
  readonly probe: readonly [string, ...string[]] | ((run: ProbeRunner) => ProbeVerdict);
}

/** Memo keyed by the command itself, so probes sharing one share its result. */
const commandCache = new Map<string, ProbeVerdict>();

/** Cache key for a probe command — exported so the sharing is unit-assertable. */
export function probeCommandKey(command: readonly string[]): string {
  return command.join(' ');
}

/** The default timeout of a probe command. */
const PROBE_TIMEOUT_MS = 20_000;

/** The most of a failed command's stderr a cause quotes. */
const STDERR_QUOTE_CHARS = 600;

/** One line of a command's stderr for a cause: whitespace collapsed, the tail kept when it is long. */
function quoteStderr(stderr: string): string {
  const flat = stderr.replaceAll(/\s+/g, ' ').trim();
  if (flat.length === 0) return '(empty)';
  return flat.length > STDERR_QUOTE_CHARS ? `…${flat.slice(-STDERR_QUOTE_CHARS)}` : flat;
}

/** The real runner: `execFileSync`, stdout and stderr captured, every failure described. */
export const runProbeCommand: ProbeRunner = (command, { timeoutMs, cwd }) => {
  const [cmd, ...args] = command;
  const started = Date.now();
  try {
    const stdout = execFileSync(cmd, args, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: timeoutMs,
      cwd,
    });
    return { ok: true, stdout };
  } catch (err) {
    const e = err as NodeJS.ErrnoException & {
      status?: number | null;
      signal?: NodeJS.Signals | null;
      stderr?: string | Buffer;
    };
    const elapsed = `after ${String(Date.now() - started)} ms`;
    const stderr = quoteStderr(String(e.stderr ?? ''));
    // execFileSync reports a timeout as ETIMEDOUT with the kill signal set.
    if (e.code === 'ETIMEDOUT') {
      return { ok: false, cause: `\`${probeCommandKey(command)}\` timed out ${elapsed} (budget ${String(timeoutMs)} ms); stderr: ${stderr}` };
    }
    if (typeof e.status === 'number') {
      return { ok: false, cause: `\`${probeCommandKey(command)}\` exited ${String(e.status)} ${elapsed}; stderr: ${stderr}` };
    }
    if (e.signal) {
      return { ok: false, cause: `\`${probeCommandKey(command)}\` was killed by ${e.signal} ${elapsed}; stderr: ${stderr}` };
    }
    return { ok: false, cause: `\`${probeCommandKey(command)}\` could not run: ${e.message}` };
  }
};

/** Run a command; present on exit 0, absent with the failure's cause otherwise. Memoized. */
function commandSucceeds(command: readonly [string, ...string[]]): ProbeVerdict {
  const key = probeCommandKey(command);
  const cached = commandCache.get(key);
  if (cached !== undefined) return cached;
  const outcome = runProbeCommand(command, { timeoutMs: PROBE_TIMEOUT_MS });
  const verdict: ProbeVerdict = outcome.ok ? { present: true } : { present: false, cause: outcome.cause };
  commandCache.set(key, verdict);
  return verdict;
}

/** The command a command-backed capability is probed with (for tests and diagnostics). */
export function probeCommand(capability: Capability): readonly string[] {
  const probe = PROBES.find((p) => p.id === capability);
  if (!probe) throw new Error(`Unknown capability "${capability}".`);
  if (typeof probe.probe === 'function') {
    throw new Error(`Capability "${capability}" is probed by a check, not a single command.`);
  }
  return probe.probe;
}

/**
 * `docker info` exits non-zero when the daemon is unreachable, so it confirms
 * the daemon is UP, not merely that the CLI is installed.
 */
const DOCKER_INFO = ['docker', 'info', '--format', '{{.ServerVersion}}'] as const;

/**
 * The image the `docker-dind` check runs. Pulled through mirror.gcr.io, as the harness's BuildKit config pulls
 * docker.io images (`build-cache.ts`), so the probe adds no Docker Hub pull.
 */
export const DIND_PROBE_IMAGE = 'mirror.gcr.io/library/busybox:1.37.0';

/** The `docker run` that reads `<dir>/marker` back through a bind mount of `dir`. */
export function dindProbeCommand(dir: string): readonly [string, ...string[]] {
  return [
    'docker',
    'run',
    '--rm',
    '-v',
    `${dir}:/probe:ro`,
    DIND_PROBE_IMAGE,
    'cat',
    '/probe/marker',
  ];
}

/** The pauses before each retry of the image pull: the registry's quota is counted per minute. */
const DIND_PULL_RETRY_PAUSES_MS = [20_000, 60_000] as const;

/** Blocks this process for `ms`: the probes run synchronously, while a test file is collected. */
function pause(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * Makes `DIND_PROBE_IMAGE` present on the daemon, pulling it only where it is missing, and returns the verdict when it
 * cannot. Apart from the `docker run`, so that a slow or refused pull on a fresh host is retried, and one that keeps
 * failing reads as unprobed, not as a daemon that cannot bind-mount. An inspect that fails for any other reason (no
 * daemon) is not retried.
 */
function pullDindProbeImage(run: ProbeRunner, sleep: (ms: number) => void): ProbeVerdict | undefined {
  const inspected = run(['docker', 'image', 'inspect', '--format', '{{.Id}}', DIND_PROBE_IMAGE], { timeoutMs: 120_000 });
  if (inspected.ok) return undefined;
  if (!/no such image/i.test(inspected.cause)) return { present: false, cause: inspected.cause };
  for (let attempt = 0; ; attempt += 1) {
    const pulled = run(['docker', 'pull', '--quiet', DIND_PROBE_IMAGE], { timeoutMs: 300_000 });
    if (pulled.ok) return undefined;
    const wait = DIND_PULL_RETRY_PAUSES_MS[attempt];
    if (wait === undefined) {
      const cause = `pulling the probe image failed ${String(attempt + 1)} times, the last: ${pulled.cause}`;
      return { present: false, cause, unprobed: true };
    }
    sleep(wait);
  }
}

/** Undo mountinfo's octal escapes (`\\040` for a space). */
function unescapeMountField(field: string): string {
  return field.replaceAll(/\\([0-7]{3})/g, (_, octal: string) => String.fromCharCode(Number.parseInt(octal, 8)));
}

/**
 * The mount `target` lies on, read from a `/proc/self/mountinfo` text: the longest mount point that is `target` or
 * one of its parents, the last listed winning a tie as the kernel stacks them. Named as `<point> (<fstype> <source>)`,
 * with the mount's root inside its source when that is not `/`, so a log tells a bind of the host's directory from the
 * container's own filesystem.
 */
export function mountCovering(mountinfo: string, target: string): string | undefined {
  let best: { point: string; text: string } | undefined;
  for (const line of mountinfo.split('\n')) {
    const [head, tail] = line.split(' - ');
    if (head === undefined || tail === undefined) continue;
    const fields = head.split(' ');
    if (fields.length < 5) continue;
    const root = unescapeMountField(fields[3]!);
    const point = unescapeMountField(fields[4]!);
    const [fstype = '?', source = '?'] = tail.split(' ');
    const covers = point === '/' || target === point || target.startsWith(`${point}/`);
    if (!covers || (best !== undefined && point.length < best.point.length)) continue;
    best = { point, text: `${point} (${fstype} ${unescapeMountField(source)}${root === '/' ? '' : ` root ${root}`})` };
  }
  return best?.text;
}

/**
 * This process's mount table, or `null` where there is none to read (macOS). `null`, not `undefined`: an `undefined`
 * argument to `dindVisible` takes the default, this host's table.
 */
function readMountinfo(): string | null {
  try {
    return readFileSync('/proc/self/mountinfo', 'utf8');
  } catch {
    return null;
  }
}

/** The most of a container's unexpected output a cause quotes. */
const OUTPUT_QUOTE_CHARS = 200;

/** What `dindVisible` reads from this host unless a test gives it. */
interface DindProbeOptions {
  /** A `/proc/self/mountinfo` text, or `null` for none. */
  readonly mountinfo?: string | null;
  /** Waits between two pulls of the image. */
  readonly sleep?: (ms: number) => void;
}

/**
 * `docker-dind`: a file written on this host, under the base every scaffold lives in, is visible to a container
 * the daemon runs with that directory bind-mounted. The run tier's containers mount scaffold directories
 * (`vrt:check`'s `-v "$(cd ../.. && pwd)":/work`, the compose stacks' build contexts), and on the fleet the
 * daemon is a DinD sidecar that sees only the paths bound into it, so a reachable daemon alone does not show it.
 *
 * An absent verdict names the directory it used, the mount that directory lies on in this process (Linux), and what
 * the container did: a daemon without the bind creates an empty directory at the path, so `cat` exits 1 with "No such
 * file"; a slow daemon times out. The image is pulled first, so a pull that fails says so and an unreachable daemon
 * answers with docker's own stderr, both without a marker.
 */
export function dindVisible(
  run: ProbeRunner,
  base: string = suiteBase().dir,
  { mountinfo = readMountinfo(), sleep = pause }: DindProbeOptions = {},
): ProbeVerdict {
  const unpulled = pullDindProbeImage(run, sleep);
  if (unpulled !== undefined) return unpulled;
  let dir: string | undefined;
  try {
    const token = randomUUID();
    try {
      dir = mkdtempSync(path.join(base, DIND_PROBE_PREFIX));
      writeFileSync(path.join(dir, 'marker'), token);
    } catch (err) {
      return { present: false, cause: `could not write the marker under ${base}: ${(err as Error).message}` };
    }
    const mount = mountinfo === null ? undefined : mountCovering(mountinfo, dir);
    const where = `marker in ${dir}${mount === undefined ? '' : `, on mount ${mount}`}`;
    const outcome = run(dindProbeCommand(dir), { timeoutMs: 120_000 });
    if (!outcome.ok) return { present: false, cause: `${where}: ${outcome.cause}` };
    if (outcome.stdout.trim() === token) return { present: true };
    const seen = outcome.stdout.trim().slice(0, OUTPUT_QUOTE_CHARS);
    return { present: false, cause: `${where}: the container printed ${JSON.stringify(seen)}, not the marker's token` };
  } finally {
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
}

/** The prefix of the directory the `docker-dind` check writes its marker in. */
export const DIND_PROBE_PREFIX = 'cga-dind-probe-';

/** The scaffold catalog that pins the scaffolded projects' Playwright. */
const SCAFFOLD_CATALOG = fileURLToPath(
  new URL('../../dependencies/pnpm/pnpm-workspace.yaml', import.meta.url),
);

/** The `@playwright/test` version every scaffolded project installs, read from the scaffold catalog. */
export function scaffoldPlaywrightVersion(catalogFile: string = SCAFFOLD_CATALOG): string {
  const doc = parseYaml(readFileSync(catalogFile, 'utf8')) as { catalog?: Record<string, unknown> };
  const version = doc.catalog?.['@playwright/test'];
  if (typeof version !== 'string' || !/^\d+\.\d+\.\d+$/.test(version)) {
    throw new Error(
      `${catalogFile}: catalog @playwright/test is ${JSON.stringify(version)}, not an exact version`,
    );
  }
  return version;
}

/** Playwright's own plan for Chromium at `version`: it prints each component's install location and installs nothing. */
export function browsersPlanCommand(version: string): readonly [string, ...string[]] {
  return ['npx', '--yes', `playwright@${version}`, 'install', '--dry-run', 'chromium'];
}

/** The install locations a `playwright install --dry-run` plan names. */
export function planInstallLocations(plan: string): string[] {
  return [...plan.matchAll(/^\s*Install location:\s+(\S.*?)\s*$/gm)].map((m) => m[1]!);
}

/**
 * `browsers`: every component of the scaffolds' Playwright Chromium (the browser, its headless shell, ffmpeg) is
 * installed where that Playwright looks for it — `PLAYWRIGHT_BROWSERS_PATH` when set, as on an image that bakes its
 * browsers, its per-user cache otherwise — each with the `INSTALLATION_COMPLETE` marker Playwright writes last.
 * The frontend a11y rows run axe in that host Chromium. No browser is downloaded: `--dry-run` only prints the plan,
 * so a host without it reads absent. `npx` may still fetch the `playwright` package itself when it is not cached.
 */
export function browsersInstalled(
  run: ProbeRunner,
  version: string = scaffoldPlaywrightVersion(),
): ProbeVerdict {
  // Outside the checkout: npx takes a hoisted copy of the same version for installed, and finds no command there.
  const plan = run(browsersPlanCommand(version), { timeoutMs: 120_000, cwd: tmpdir() });
  if (!plan.ok) return { present: false, cause: plan.cause };
  const locations = planInstallLocations(plan.stdout);
  if (locations.length === 0) return { present: false, cause: `the install plan for Playwright ${version} names no location` };
  const missing = locations.filter((dir) => !existsSync(path.join(dir, 'INSTALLATION_COMPLETE')));
  if (missing.length > 0) return { present: false, cause: `no INSTALLATION_COMPLETE in ${missing.join(', ')}` };
  return { present: true };
}

const PROBES: readonly CapabilityProbe[] = [
  {
    id: 'node',
    label: 'Node.js',
    probe: ['node', '--version'],
  },
  {
    id: 'pnpm',
    label: 'pnpm',
    probe: ['pnpm', '--version'],
  },
  {
    id: 'go',
    label: 'Go toolchain',
    probe: ['go', 'version'],
  },
  {
    id: 'docker',
    label: 'Docker daemon (running)',
    probe: DOCKER_INFO,
  },
  {
    id: 'docker-dind',
    label: 'Docker daemon sees host paths (bind mounts)',
    probe: (run) => dindVisible(run),
  },
  {
    id: 'browsers',
    label: 'Playwright browsers',
    probe: (run) => browsersInstalled(run),
  },
];

/** Capabilities each tier requires. The structure tier requires nothing. */
const TIER_REQUIREMENTS: Record<Tier, readonly Capability[]> = {
  [Tier.Structure]: [],
  [Tier.Build]: ['node', 'pnpm', 'go'],
  [Tier.Run]: ['node', 'pnpm', 'go', 'docker', 'docker-dind', 'browsers'],
};

/** Every capability the suite knows about. */
export const ALL_CAPABILITIES: readonly Capability[] = PROBES.map((p) => p.id);

/** Env var carrying the run's declared capability set (comma-separated ids). */
export const CAPABILITIES_ENV = 'GCO_ACCEPTANCE_CAPS';

/**
 * Env var that switches the `NoUnexpectedSkips` reporter OFF for one run.
 *
 * Set it ONLY for a `-t`-filtered proof run: vitest reports every
 * filtered-OUT test as skipped, so the reporter would flag the whole suite.
 * A full run must never set it.
 */
export const ALLOW_SKIPS_ENV = 'GCO_ACCEPTANCE_ALLOW_SKIPS';

/**
 * Parse a `GCO_ACCEPTANCE_CAPS` value. Whitespace and empty entries are
 * tolerated; an unknown id THROWS, because a typo would silently un-declare a
 * capability and restore the silent-skip hole this contract closes.
 */
export function parseDeclaredCapabilities(raw: string | undefined): ReadonlySet<Capability> {
  const declared = new Set<Capability>();
  for (const token of (raw ?? '').split(',')) {
    const id = token.trim();
    if (id.length === 0) continue;
    if (!ALL_CAPABILITIES.includes(id as Capability)) {
      throw new Error(
        `${CAPABILITIES_ENV}: unknown capability "${id}". Known ids: ` +
          `${ALL_CAPABILITIES.join(', ')}.`,
      );
    }
    declared.add(id as Capability);
  }
  return declared;
}

/** The capabilities this run declares it expects to be present. */
export function declaredCapabilities(): ReadonlySet<Capability> {
  return parseDeclaredCapabilities(process.env[CAPABILITIES_ENV]);
}

/**
 * Capabilities that are BOTH undeclared and absent — the only reason a
 * capability gate is allowed to skip. Empty when every capability is present,
 * whatever the run declared.
 */
export function undeclaredMissingCapabilities(): readonly Capability[] {
  const declared = declaredCapabilities();
  return ALL_CAPABILITIES.filter((cap) => !declared.has(cap) && !has(cap));
}

/**
 * The `NoUnexpectedSkips` allow list for this host, derived from
 * `undeclaredMissingCapabilities()`.
 *
 * Nothing missing-and-undeclared ⇒ an EMPTY list: no capability gate can skip,
 * so every skip is an offender. Otherwise a single blanket entry, because the
 * reporter matches by `{file, fullName}` glob and knows nothing about WHY a
 * test skipped: every gated test uses the same `it.skipIf(gate.skip)` construct
 * and most titles do not embed `gate.reason`, so no name-shaped list can
 * separate "this host legitimately lacks Go" from "Docker died". Declaring the
 * capabilities you expect is what buys the guard back.
 */
export function skipAllowList(undeclaredMissing: readonly Capability[]): SkipAllowEntry[] {
  if (undeclaredMissing.length === 0) return [];
  return [{ file: '**', fullName: '*' }];
}

/**
 * Process-lifetime cache so each probe spawns at most once per process. Vitest runs each acceptance file in its own
 * fork, so each file that gates on a capability probes it afresh, unless the run shares one set of verdicts
 * (`PROBE_ONCE_ENV`).
 */
const detectionCache = new Map<Capability, ProbeVerdict>();

/**
 * Env var that makes a run probe each capability once, in the vitest main process, and hand the verdicts to every
 * fork through `PROBE_VERDICTS_ENV`. For runs that collect and execute nothing (`test:acceptance:collect`, the
 * inventory's listing): there, per-fork probing is pure cost. The `docker-dind` check runs a container and the
 * `browsers` check runs `npx playwright`, so probing in each of the ~50 forks took the collect step from about 50 s
 * to about 200 s (gco-devkit#1340). A run that executes tests leaves it unset, so a daemon that dies mid-run still
 * throws at the next file's collection.
 */
export const PROBE_ONCE_ENV = 'GCO_ACCEPTANCE_PROBE_ONCE';

/** Env var carrying the verdicts the main process probed (`PROBE_ONCE_ENV`): `{ <capability>: ProbeVerdict }`. */
export const PROBE_VERDICTS_ENV = 'GCO_ACCEPTANCE_PROBE_VERDICTS';

/**
 * The verdicts in a `PROBE_VERDICTS_ENV` value, or `undefined` when it is unset. Throws on anything else that is not
 * a verdict for every known capability: a malformed value must not read as "absent" or "present".
 */
export function parseSharedVerdicts(raw: string | undefined): ReadonlyMap<Capability, ProbeVerdict> | undefined {
  if (raw === undefined) return undefined;
  let doc: unknown;
  try {
    doc = JSON.parse(raw);
  } catch (err) {
    throw new Error(`${PROBE_VERDICTS_ENV}: not JSON: ${(err as Error).message}`);
  }
  if (doc === null || typeof doc !== 'object' || Array.isArray(doc)) {
    throw new Error(`${PROBE_VERDICTS_ENV}: not an object of verdicts`);
  }
  const record = doc as Record<string, unknown>;
  const unknownIds = Object.keys(record).filter((id) => !ALL_CAPABILITIES.includes(id as Capability));
  if (unknownIds.length > 0) throw new Error(`${PROBE_VERDICTS_ENV}: unknown capability ${unknownIds.join(', ')}`);
  const verdicts = new Map<Capability, ProbeVerdict>();
  for (const id of ALL_CAPABILITIES) {
    const v = record[id] as { present?: unknown; cause?: unknown; unprobed?: unknown } | null | undefined;
    const valid =
      v !== null &&
      typeof v === 'object' &&
      typeof v.present === 'boolean' &&
      (v.present ? v.cause === undefined : typeof v.cause === 'string') &&
      (v.unprobed === undefined || (v.unprobed === true && !v.present));
    if (!valid) throw new Error(`${PROBE_VERDICTS_ENV}: ${id} has no valid verdict: ${JSON.stringify(v)}`);
    const absent = { present: false, cause: v.cause as string, ...(v.unprobed === true && { unprobed: true as const }) };
    verdicts.set(id, v.present ? { present: true } : absent);
  }
  return verdicts;
}

/**
 * With `PROBE_ONCE_ENV=1` in `env` and no verdicts there yet, probes every capability and writes the verdicts to
 * `env[PROBE_VERDICTS_ENV]`, which the forks inherit. Otherwise does nothing. The vitest config calls it before any
 * fork spawns. Returns whether it wrote the verdicts.
 */
export function shareProbeVerdicts(
  env: NodeJS.ProcessEnv = process.env,
  verdictOf: (capability: Capability) => ProbeVerdict = detect,
): boolean {
  if (env[PROBE_ONCE_ENV] !== '1' || env[PROBE_VERDICTS_ENV] !== undefined) return false;
  env[PROBE_VERDICTS_ENV] = JSON.stringify(Object.fromEntries(ALL_CAPABILITIES.map((c) => [c, verdictOf(c)])));
  return true;
}

/** The verdicts this process inherited (`PROBE_VERDICTS_ENV`), read once; `null` until read. */
let inherited: ReadonlyMap<Capability, ProbeVerdict> | undefined | null = null;

/** The named capability's verdict on this host (cached). */
function detect(capability: Capability): ProbeVerdict {
  const cached = detectionCache.get(capability);
  if (cached !== undefined) return cached;
  if (inherited === null) inherited = parseSharedVerdicts(process.env[PROBE_VERDICTS_ENV]);
  const shared = inherited?.get(capability);
  if (shared !== undefined) {
    detectionCache.set(capability, shared);
    return shared;
  }
  const probe = PROBES.find((p) => p.id === capability);
  if (!probe) throw new Error(`Unknown capability "${capability}".`);
  const verdict =
    typeof probe.probe === 'function' ? probe.probe(runProbeCommand) : commandSucceeds(probe.probe);
  detectionCache.set(capability, verdict);
  return verdict;
}

/** True if the named capability is available on this host (cached). */
export function has(capability: Capability): boolean {
  return detect(capability).present;
}

/** Human-readable label for a capability (for skip messages). */
export function capabilityLabel(capability: Capability): string {
  const probe = PROBES.find((p) => p.id === capability);
  return probe?.label ?? capability;
}

/** The result of a tier gate — feed `.skip`/`.reason` into `it.skipIf`. */
export interface TierGate {
  readonly tier: Tier;
  /** True when at least one required capability is missing. */
  readonly skip: boolean;
  /**
   * VISIBLE reason — either why the test is skipped (missing capabilities) or,
   * when not skipped, a short "<tier> prerequisites met" confirmation so the
   * `it()` title is never empty.
   */
  readonly reason: string;
  /** Capabilities that were required but absent. */
  readonly missing: readonly Capability[];
}

/** The host facts a gate is evaluated against — injectable so gates unit-test. */
export interface CapabilityEnvironment {
  /** Capabilities the run declares it expects to be present. */
  readonly declared: ReadonlySet<Capability>;
  /** True when the capability is available on this host. */
  readonly present: (capability: Capability) => boolean;
  /** Why an absent capability reads absent, when the probe said. */
  readonly cause?: (capability: Capability) => string | undefined;
  /** True when the probe could not run, so the capability is not known to be absent. */
  readonly unprobed?: (capability: Capability) => boolean;
}

/** This process's environment: `GCO_ACCEPTANCE_CAPS` plus the cached probes. */
export function hostCapabilityEnvironment(): CapabilityEnvironment {
  return {
    declared: declaredCapabilities(),
    present: has,
    cause: (c) => detect(c).cause,
    unprobed: (c) => detect(c).unprobed === true,
  };
}

/** The message a declared-but-absent capability fails the run with. */
function declaredButAbsentMessage(
  scope: string,
  absent: readonly Capability[],
  env: CapabilityEnvironment,
): string {
  const labels = absent.map((c) => `"${c}" (${capabilityLabel(c)})`).join(', ');
  const unprobed = (c: Capability): boolean => env.unprobed?.(c) === true;
  return [
    `[acceptance] ${scope} requires ${labels}, DECLARED in ${CAPABILITIES_ENV} ` +
      `but ${absent.every(unprobed) ? 'COULD NOT BE PROBED' : 'ABSENT'} on this host.`,
    `A declared capability must be present: gating it into a skip would let this`,
    `file report green having executed none of its tests.`,
    `Fix the environment, or drop ${absent.map((c) => `"${c}"`).join(', ')} from ` +
      `${CAPABILITIES_ENV} to accept the skips.`,
    `  declared: ${[...env.declared].join(', ') || '(none)'}`,
    ...absent.map((c) => `  why "${c}" ${unprobed(c) ? 'could not be probed' : 'is absent'}: ${env.cause?.(c) ?? '(the probe gave no cause)'}`),
  ].join('\n');
}

/**
 * Evaluate one gate against `env`: THROW when a declared capability is absent,
 * skip when an undeclared one is, otherwise run.
 *
 * `scope` names the gate in messages — a tier id (`build`) for `requireTier`, or
 * `''` for the ad-hoc `requireCapabilities` form.
 */
export function evaluateCapabilityGate(
  required: readonly Capability[],
  scope: string,
  env: CapabilityEnvironment,
): Omit<TierGate, 'tier'> {
  const missing = required.filter((cap) => !env.present(cap));
  const declaredMissing = missing.filter((cap) => env.declared.has(cap));
  if (declaredMissing.length > 0) {
    throw new Error(declaredButAbsentMessage(scope || 'this check', declaredMissing, env));
  }
  if (missing.length === 0) {
    return {
      skip: false,
      reason: scope ? `${scope} prerequisites met` : 'capabilities met',
      missing: [],
    };
  }
  const labels = missing.map(capabilityLabel).join(', ');
  return {
    skip: true,
    reason: scope
      ? `SKIP ${scope}: missing capability — ${labels}`
      : `SKIP: missing capability — ${labels}`,
    missing,
  };
}

/** What `normalizeGateReasons` puts where a gate's reason was. */
export const GATE_REASON_PLACEHOLDER = '<gate>';

function escapeRegExp(text: string): string {
  return text.replaceAll(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Every wording `evaluateCapabilityGate` gives a reason, met or skipped. The
// labels are matched by name, longest first, because two carry parentheses.
const LABEL = PROBES.map((p) => p.label)
  .sort((a, b) => b.length - a.length)
  .map(escapeRegExp)
  .join('|');
const GATE_REASON = new RegExp(
  [
    String.raw`[\w-]+ prerequisites met`,
    'capabilities met',
    String.raw`SKIP(?: [\w-]+)?: missing capability — (?:${LABEL})(?:, (?:${LABEL}))*`,
  ].join('|'),
  'g',
);

/**
 * A test title with every gate reason in it replaced by `<gate>`.
 *
 * Titles carry `gate.reason`, and the reason says which capabilities this host
 * has, so the same test is titled differently on a laptop with Go and a runner
 * without it. The parity inventory lists titles through this, so a test's ID
 * is the same on every host.
 */
export function normalizeGateReasons(title: string): string {
  return title.replaceAll(GATE_REASON, GATE_REASON_PLACEHOLDER);
}

/**
 * Evaluate whether the current host can run a given tier — call it at `describe`
 * scope and pass `gate.skip` / `gate.reason` to
 * `it.skipIf(gate.skip)(gate.reason, ...)`.
 *
 * THROWS when a capability the run declared in `GCO_ACCEPTANCE_CAPS` is absent.
 */
export function requireTier(tier: Tier): TierGate {
  const gate = evaluateCapabilityGate(TIER_REQUIREMENTS[tier], tier, hostCapabilityEnvironment());
  return { tier, ...gate };
}

/**
 * Same as `requireTier` but for an ad-hoc capability set (e.g. a single check
 * that needs Docker without the rest of the run tier). Returns a `TierGate`-shaped
 * object so it slots into `it.skipIf` identically.
 */
export function requireCapabilities(...capabilities: Capability[]): Omit<TierGate, 'tier'> {
  return evaluateCapabilityGate(capabilities, '', hostCapabilityEnvironment());
}
