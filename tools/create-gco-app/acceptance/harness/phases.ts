/**
 * Three-phase scaffolding helpers.
 *
 * Every acceptance test asserts all three phases:
 *  - generate → `generate.ts` (`generateViaCreate` etc.).
 *  - positive → `positiveCheck()`: run a check, assert exit 0 AND it did real
 *               work, so an exit 0 that did nothing is a false pass.
 *  - negative → `negativeCheck()`: copy the scaffold, apply a known-violation
 *               mutation, run ONLY the owning check, assert non-zero, discard
 *               the copy.
 *
 * These are the REUSABLE phase wrappers — per-check tests (added by later
 * agents) supply the check name, the real-work proof, and the mutation. The
 * actual per-check matrix is NOT defined here.
 */

import { runCheck, assertDidRealWork } from './exec.js';
import type { CommandResult, RunOptions } from './exec.js';
import { withMutatedCopy, type ReadSet } from './workspace.js';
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
   * Negative only: copy only these paths (`ReadSet`, `workspace.ts`), every
   * `node_modules` left out. Absent: the whole scaffold, which a check running an
   * installed tool needs. A read set that misses a file the check reads makes it
   * fail for that reason, so a negative that sets one pins its finding as well.
   */
  readonly reads?: ReadSet;
}

/** Resolve a `CheckSpec`'s working directory against a scaffold. */
function checkDir(scaffold: GeneratedScaffold, spec: CheckSpec): string {
  const rel = spec.relDir ?? '';
  return rel ? `${scaffold.projectDir}/${rel}` : scaffold.projectDir;
}

/**
 * The positive pass. Runs the check against the clean scaffold and
 * asserts BOTH exit 0 and `realWorkProof` (the no-op guard). Throws on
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
    `positive — ${spec.id} on ${scaffold.scenario.slug}/${scaffold.mode}`,
  );
  return result;
}

/**
 * The negative pass. Copies the scaffold, lets `mutate` apply ONE
 * known-violation mutation to the copy, runs ONLY the owning check, asserts a
 * non-zero exit, and discards the copy — whether the check passed or threw.
 *
 * Throws when the check FAILED to fail (exit 0 on a mutated scaffold) — that
 * is the core anti-false-confidence guarantee: a check that does not catch
 * what it claims to.
 *
 * @param mutate receives the copy's project dir; must apply the violation.
 *
 * Copy shape is `spec.reads`, not a parameter of its own —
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
          `negative — ${spec.id} on ${scaffold.scenario.slug}/` +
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
      ...(spec.reads === undefined ? {} : { reads: spec.reads }),
    },
  );
}

/**
 * Run all three phases for one check in a single call — the shape most
 * per-check tests will want. The generate phase is the supplied `scaffold` (generation is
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
