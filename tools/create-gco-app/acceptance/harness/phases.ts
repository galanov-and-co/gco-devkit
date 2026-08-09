/**
 * Three-phase scaffolding helpers (execution plan §6.1).
 *
 * Every acceptance test asserts all three phases:
 *  - Phase 1 — Generate     → `generate.ts` (`generateViaCreate` etc.).
 *  - Phase 2 — Positive     → `positiveCheck()`: run a check, assert exit 0
 *                             AND it did real work (§6.4).
 *  - Phase 3 — Negative     → `negativeCheck()`: copy the scaffold, apply a
 *                             known-violation mutation, run ONLY the owning
 *                             check, assert non-zero, discard the copy.
 *
 * These are the REUSABLE phase wrappers — per-check tests (added by later
 * agents) supply the check name, the real-work proof, and the mutation. The
 * actual per-check matrix is NOT defined here.
 */

import { runCheck, assertDidRealWork } from './exec.js';
import type { CommandResult, RunOptions } from './exec.js';
import { withMutatedCopy } from './workspace.js';
import type { GeneratedScaffold } from './generate.js';

/** How a check is invoked — mirrors `runCheck`'s `kind`. */
export type CheckKind = 'script' | 'make' | 'exec';

/** Describes one check well enough to run all three phases against it. */
export interface CheckSpec {
  /** Stable id for messages, e.g. `worker:lint:tsc`. */
  readonly id: string;
  /** The script name / make target / raw command. */
  readonly name: string;
  /** Invocation style. Default `'script'`. */
  readonly kind?: CheckKind;
  /**
   * Directory the check runs in, RELATIVE to the scaffold project root
   * (e.g. `''` for root, `edge/workers/api`, `server/api`). Default `''`.
   */
  readonly relDir?: string;
  /** Per-check timeout override (ms). */
  readonly timeout?: number;
  /**
   * Phase 3 only: copy the scaffold WITHOUT `node_modules`.
   *
   * Defaults to copying it, because most mutations target installed code and
   * the check then needs its dependencies. Set this ONLY for a check that
   * provably never reads `node_modules` — `scan:osv` is the case that
   * motivated it: it resolves everything from lockfiles, respects
   * `.gitignore`, and never walks `node_modules`.
   *
   * MEASURED, and the trade is no longer what it was. A filtered copy moves
   * ~501 files instead of 172,278 and takes ~0.15 s; a full copy takes ~15 s
   * on the tier-1 ladder. So this saves seconds per site, not the minutes it
   * once did — the figure this comment used to carry predated `copyScaffold`'s
   * tier ladder. It also FORCES tier 3, because the filter is an `fs.cp`
   * callback and no shell tier has an equivalent, so a filtered copy is
   * unaffected by which tier the host would otherwise select.
   */
  readonly excludeNodeModules?: boolean;
}

/** Resolve a `CheckSpec`'s working directory against a scaffold. */
function checkDir(scaffold: GeneratedScaffold, spec: CheckSpec): string {
  const rel = spec.relDir ?? '';
  return rel ? `${scaffold.projectDir}/${rel}` : scaffold.projectDir;
}

/**
 * Phase 2 — positive pass. Runs the check against the clean scaffold and
 * asserts BOTH exit 0 and `realWorkProof` (the §6.4 no-op guard). Throws on
 * failure; returns the `CommandResult` on success for further assertions.
 *
 * @param realWorkProof check-specific proof the check did work — e.g. for a
 *   linter, `r => filesLinted(r) > 0`. Defaults to "exit 0 is enough" for
 *   checks where no-op is structurally impossible (rare — prefer a real proof).
 */
export async function positiveCheck(
  scaffold: GeneratedScaffold,
  spec: CheckSpec,
  realWorkProof: (r: CommandResult) => boolean = () => true,
  runOpts: Omit<RunOptions, 'cwd'> = {},
): Promise<CommandResult> {
  const result = await runCheck(
    checkDir(scaffold, spec),
    spec.name,
    spec.kind ?? 'script',
    { timeout: spec.timeout, ...runOpts },
  );
  assertDidRealWork(
    result,
    realWorkProof,
    `Phase 2 (positive) — ${spec.id} on ${scaffold.scenario.slug}/${scaffold.mode}`,
  );
  return result;
}

/**
 * Phase 3 — negative pass. Copies the scaffold, lets `mutate` apply ONE
 * known-violation mutation to the copy, runs ONLY the owning check, asserts a
 * non-zero exit, and discards the copy — whether the check passed or threw.
 *
 * Throws when the check FAILED to fail (exit 0 on a mutated scaffold) — that
 * is the core anti-false-confidence guarantee: a check that does not catch
 * what it claims to.
 *
 * @param mutate receives the copy's project dir; must apply the violation.
 *
 * Copy shape is `spec.excludeNodeModules`, not a parameter of its own —
 * `portfolio/rules/code-style.md` §1 caps parameters at 3 and `CheckSpec` is
 * already the options object.
 */
export async function negativeCheck(
  scaffold: GeneratedScaffold,
  spec: CheckSpec,
  mutate: (copyProjectDir: string) => Promise<void>,
  runOpts: Omit<RunOptions, 'cwd'> = {},
): Promise<CommandResult> {
  return withMutatedCopy(
    scaffold.projectDir,
    async (copyProjectDir) => {
      await mutate(copyProjectDir);
      const rel = spec.relDir ?? '';
      const dir = rel ? `${copyProjectDir}/${rel}` : copyProjectDir;
      const result = await runCheck(dir, spec.name, spec.kind ?? 'script', {
        timeout: spec.timeout,
        ...runOpts,
      });
      if (result.exitCode === 0) {
        throw new Error(
          `Phase 3 (negative) — ${spec.id} on ${scaffold.scenario.slug}/` +
            `${scaffold.mode}: check exited 0 on a mutated scaffold; it does ` +
            `NOT catch the violation it claims to.\n` +
            `  command: ${result.command}\n` +
            `  output:\n${result.output}`,
        );
      }
      return result;
    },
    {
      label: `${spec.id}-neg`,
      excludeNodeModules: spec.excludeNodeModules ?? false,
    },
  );
}

/**
 * Run all three phases for one check in a single call — the shape most
 * per-check tests will want. Phase 1 is the supplied `scaffold` (generation is
 * shared across a scenario's checks, so it is NOT re-run here). Returns the
 * positive and negative results for any extra assertions.
 */
export async function runThreePhase(
  scaffold: GeneratedScaffold,
  spec: CheckSpec,
  realWorkProof: (r: CommandResult) => boolean,
  mutate: (copyProjectDir: string) => Promise<void>,
  runOpts: Omit<RunOptions, 'cwd'> = {},
): Promise<{ positive: CommandResult; negative: CommandResult }> {
  const positive = await positiveCheck(scaffold, spec, realWorkProof, runOpts);
  const negative = await negativeCheck(scaffold, spec, mutate, runOpts);
  return { positive, negative };
}
