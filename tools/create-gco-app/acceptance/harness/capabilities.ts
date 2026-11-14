/**
 * Tier + capability matrix for the acceptance suite (execution plan §6.2, §6.8).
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
 * `docker info` / `go version` are spawned at most once each.
 */

import { execFileSync } from 'node:child_process';
import type { SkipAllowEntry } from '@galanov-and-co/vitest-no-skips';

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

interface CapabilityProbe {
  readonly id: Capability;
  /** Human-readable name for skip reasons. */
  readonly label: string;
  /**
   * The command whose exit-0 means "available". Declared as data rather than a
   * closure so probes sharing a command are visibly the same probe — three
   * capabilities resolve through `docker info`, and each spawning its own would
   * cost up to 3 × the 20 s timeout before a single test collects.
   */
  readonly command: readonly [string, ...string[]];
}

/** Memo keyed by the command itself, so probes sharing one share its result. */
const commandCache = new Map<string, boolean>();

/** Cache key for a probe command — exported so the sharing is unit-assertable. */
export function probeCommandKey(command: readonly string[]): string {
  return command.join(' ');
}

/** Run a command, return true on exit 0, false on any failure. Memoized. */
function commandSucceeds(command: readonly [string, ...string[]]): boolean {
  const key = probeCommandKey(command);
  const cached = commandCache.get(key);
  if (cached !== undefined) return cached;
  const [cmd, ...args] = command;
  let ok: boolean;
  try {
    execFileSync(cmd, args, { stdio: 'ignore', timeout: 20_000 });
    ok = true;
  } catch {
    ok = false;
  }
  commandCache.set(key, ok);
  return ok;
}

/** The command a capability is probed with (for tests and diagnostics). */
export function probeCommand(capability: Capability): readonly string[] {
  const probe = PROBES.find((p) => p.id === capability);
  if (!probe) throw new Error(`Unknown capability "${capability}".`);
  return probe.command;
}

/**
 * `docker info` exits non-zero when the daemon is unreachable, so it confirms
 * the daemon is UP, not merely that the CLI is installed. Three capabilities
 * share it verbatim — see each probe for why — and sharing the exact array
 * means they share one spawn via `commandCache`.
 */
const DOCKER_INFO = ['docker', 'info', '--format', '{{.ServerVersion}}'] as const;

const PROBES: readonly CapabilityProbe[] = [
  {
    id: 'node',
    label: 'Node.js',
    command: ['node', '--version'],
  },
  {
    id: 'pnpm',
    label: 'pnpm',
    command: ['pnpm', '--version'],
  },
  {
    id: 'go',
    label: 'Go toolchain',
    command: ['go', 'version'],
  },
  {
    id: 'docker',
    label: 'Docker daemon (running)',
    command: DOCKER_INFO,
  },
  {
    id: 'docker-dind',
    label: 'Docker-in-Docker (privileged container nesting)',
    // run containers (semgrep, osv, d1-migrate, Playwright) need a usable
    // daemon. We treat a reachable daemon as the DinD signal; a dedicated
    // privileged-nesting probe is environment-specific and is left to the
    // CI runner config (§7 — DinD runner unspecified). When a finer probe is
    // wanted, give this probe its own `command` — every consumer reads through
    // `has()`, and a distinct command gets its own cache entry automatically.
    command: DOCKER_INFO,
  },
  {
    id: 'browsers',
    label: 'Playwright browsers',
    // Browser checks (a11y/vrt) run inside the pinned Playwright Docker image
    // (§6.8 D3), so the real prerequisite is Docker, not a host browser
    // install. Gate on Docker; refine if a host-browser path is ever added.
    command: DOCKER_INFO,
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
export function parseDeclaredCapabilities(
  raw: string | undefined,
): ReadonlySet<Capability> {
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
export function skipAllowList(
  undeclaredMissing: readonly Capability[],
): SkipAllowEntry[] {
  if (undeclaredMissing.length === 0) return [];
  return [{ file: '**', fullName: '*' }];
}

/** Process-lifetime cache so each probe spawns at most once. */
const detectionCache = new Map<Capability, boolean>();

/** True if the named capability is available on this host (cached). */
export function has(capability: Capability): boolean {
  const cached = detectionCache.get(capability);
  if (cached !== undefined) return cached;
  const probe = PROBES.find((p) => p.id === capability);
  if (!probe) throw new Error(`Unknown capability "${capability}".`);
  const result = commandSucceeds(probe.command);
  detectionCache.set(capability, result);
  return result;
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
}

/** This process's environment: `GCO_ACCEPTANCE_CAPS` plus the cached probes. */
export function hostCapabilityEnvironment(): CapabilityEnvironment {
  return { declared: declaredCapabilities(), present: has };
}

/** The message a declared-but-absent capability fails the run with. */
function declaredButAbsentMessage(
  scope: string,
  absent: readonly Capability[],
  env: CapabilityEnvironment,
): string {
  const labels = absent.map((c) => `"${c}" (${capabilityLabel(c)})`).join(', ');
  return [
    `[acceptance] ${scope} requires ${labels}, DECLARED in ${CAPABILITIES_ENV} ` +
      `but ABSENT on this host.`,
    `A declared capability must be present: gating it into a skip would let this`,
    `file report green having executed none of its tests.`,
    `Fix the environment, or drop ${absent.map((c) => `"${c}"`).join(', ')} from ` +
      `${CAPABILITIES_ENV} to accept the skips.`,
    `  declared: ${[...env.declared].join(', ') || '(none)'}`,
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
    throw new Error(
      declaredButAbsentMessage(scope || 'this check', declaredMissing, env),
    );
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
  const gate = evaluateCapabilityGate(
    TIER_REQUIREMENTS[tier],
    tier,
    hostCapabilityEnvironment(),
  );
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
