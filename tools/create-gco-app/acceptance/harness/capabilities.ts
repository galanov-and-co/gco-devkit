/**
 * Tier + capability matrix for the acceptance suite (execution plan §6.2, §6.8).
 *
 * A *tier* governs how much of Phases 2-3 runs; a *capability* is an external
 * prerequisite (a tool/daemon being present). When a tier's required
 * capability is missing the test is `skip`ped with a VISIBLE reason — never a
 * silent pass (§6.8).
 *
 * Usage in a test file:
 *
 *   import { requireTier, Tier } from '../harness/capabilities.js';
 *
 *   describe('worker build [T2]', () => {
 *     const gate = requireTier(Tier.T2);
 *     it.skipIf(gate.skip)(gate.reason ?? 'runs', async () => { ... });
 *   });
 *
 * Capability detection is cached for the lifetime of the vitest process —
 * `docker info` / `go version` are spawned at most once each.
 */

import { execFileSync } from 'node:child_process';

/** The three cost tiers. Every tier always runs Phase 1 (generate). */
export enum Tier {
  /** Structural — seconds, no install. */
  T1 = 'T1',
  /** Install + typecheck — minutes. Needs Node/pnpm + Go. */
  T2 = 'T2',
  /** Full execution — slow. Needs Go + Docker (incl. DinD) + browsers. */
  T3 = 'T3',
}

/** Named external capabilities a tier may require. */
export type Capability = 'node' | 'pnpm' | 'go' | 'docker' | 'docker-dind' | 'browsers';

interface CapabilityProbe {
  readonly id: Capability;
  /** Human-readable name for skip reasons. */
  readonly label: string;
  /** Returns true when the capability is available. */
  detect: () => boolean;
}

/** Run a command, return true on exit 0, false on any failure. */
function commandSucceeds(cmd: string, args: string[]): boolean {
  try {
    execFileSync(cmd, args, { stdio: 'ignore', timeout: 20_000 });
    return true;
  } catch {
    return false;
  }
}

const PROBES: readonly CapabilityProbe[] = [
  {
    id: 'node',
    label: 'Node.js',
    detect: () => commandSucceeds('node', ['--version']),
  },
  {
    id: 'pnpm',
    label: 'pnpm',
    detect: () => commandSucceeds('pnpm', ['--version']),
  },
  {
    id: 'go',
    label: 'Go toolchain',
    detect: () => commandSucceeds('go', ['version']),
  },
  {
    id: 'docker',
    label: 'Docker daemon (running)',
    // `docker info` exits non-zero when the daemon is not reachable, so this
    // also confirms the daemon is up — not just that the CLI is installed.
    detect: () => commandSucceeds('docker', ['info', '--format', '{{.ServerVersion}}']),
  },
  {
    id: 'docker-dind',
    label: 'Docker-in-Docker (privileged container nesting)',
    // T3 containers (semgrep, osv, d1-migrate, Playwright) need a usable
    // daemon. We treat a reachable daemon as the DinD signal; a dedicated
    // privileged-nesting probe is environment-specific and is left to the
    // CI runner config (§7 — DinD runner unspecified). When a finer probe is
    // wanted, replace this detector — every consumer reads through `has()`.
    detect: () => commandSucceeds('docker', ['info', '--format', '{{.ServerVersion}}']),
  },
  {
    id: 'browsers',
    label: 'Playwright browsers',
    // Browser checks (a11y/vrt) run inside the pinned Playwright Docker image
    // (§6.8 D3), so the real prerequisite is Docker, not a host browser
    // install. Gate on Docker; refine if a host-browser path is ever added.
    detect: () => commandSucceeds('docker', ['info', '--format', '{{.ServerVersion}}']),
  },
];

/** Capabilities each tier requires. T1 requires nothing. */
const TIER_REQUIREMENTS: Record<Tier, readonly Capability[]> = {
  [Tier.T1]: [],
  [Tier.T2]: ['node', 'pnpm', 'go'],
  [Tier.T3]: ['node', 'pnpm', 'go', 'docker', 'docker-dind', 'browsers'],
};

/** Process-lifetime cache so each probe spawns at most once. */
const detectionCache = new Map<Capability, boolean>();

/** True if the named capability is available on this host (cached). */
export function has(capability: Capability): boolean {
  const cached = detectionCache.get(capability);
  if (cached !== undefined) return cached;
  const probe = PROBES.find((p) => p.id === capability);
  if (!probe) throw new Error(`Unknown capability "${capability}".`);
  const result = probe.detect();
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

/**
 * Evaluate whether the current host can run a given tier. Pure function over
 * cached capability probes — call it at `describe` scope and pass
 * `gate.skip` / `gate.reason` to `it.skipIf(gate.skip)(gate.reason, ...)`.
 */
export function requireTier(tier: Tier): TierGate {
  const required = TIER_REQUIREMENTS[tier];
  const missing = required.filter((cap) => !has(cap));
  if (missing.length === 0) {
    return {
      tier,
      skip: false,
      reason: `${tier} prerequisites met`,
      missing: [],
    };
  }
  const labels = missing.map(capabilityLabel).join(', ');
  return {
    tier,
    skip: true,
    reason: `SKIP ${tier}: missing capability — ${labels}`,
    missing,
  };
}

/**
 * Same as `requireTier` but for an ad-hoc capability set (e.g. a single check
 * that needs Docker without the rest of T3). Returns a `TierGate`-shaped
 * object so it slots into `it.skipIf` identically.
 */
export function requireCapabilities(...capabilities: Capability[]): Omit<TierGate, 'tier'> {
  const missing = capabilities.filter((cap) => !has(cap));
  if (missing.length === 0) {
    return { skip: false, reason: 'capabilities met', missing: [] };
  }
  const labels = missing.map(capabilityLabel).join(', ');
  return {
    skip: true,
    reason: `SKIP: missing capability — ${labels}`,
    missing,
  };
}
