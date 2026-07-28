/**
 * T3 — CI command execution (execution plan §6.2, §6.6).
 *
 * §6.6: a scaffolded `.github/workflows/*.yml` is a thin caller — the real
 * `run:` steps live in the devkit reusable workflows. T1's mapping check
 * (`t1-ci-command-mapping`) already proved every project-script / make step
 * MAPS to a real scaffolded command. T3 goes further: it EXECUTES each
 * script-bearing CI step against the installed scaffold and asserts it passes.
 *
 * This file:
 *  - generates + installs the `full-stack` scaffold (the richest CI surface),
 *  - reuses the §6.6 analyzer (`analyzeScaffoldCi` / `checkCiMapping`) to
 *    extract every classified `project-script` / `make` step,
 *  - dedupes them to the distinct (check, workspace) pairs,
 *  - RUNS each one and asserts exit 0.
 *
 * The Go `make` steps need the pinned Go toolchain; openapi steps need the
 * codegen prerequisites. The runner resolves a step's working directory from
 * the §6.6 analysis and executes it exactly as CI would (`pnpm run <script>` /
 * `make <target>`). No GitHub Actions runner is involved.
 *
 * ## Everything here runs against a COPY of the shared scaffold
 *
 * The steps this file executes are whatever the scaffolded workflows happen to
 * `run:` — the set is DISCOVERED, not curated, so it cannot be assumed
 * read-only. It is not: d1's `db:check` is `d1-migrate check`, which creates
 * `migrations/meta/_journal.json` when the migrations dir is empty. Run against
 * the shared scaffold it wrote into the pristine tree every later T2/T3 file
 * reads, and globalSetup's protected-set digest failed the run — the same class
 * of violation the T2 d1 positive already had to fix.
 *
 * Skipping the writers (a `SKIP_CHECKS` entry) would trade real coverage for
 * quiet, and would have to be repeated for the next step that writes. Copying
 * once removes the whole class instead: any CI step, present or future, is
 * contained by construction, and nothing here has to reason about which of them
 * mutate. One copy per FILE, not per step — the tier ladder copies the whole
 * scaffold in a few seconds (3–6 s measured on tier 1 `clonefile(2)`; the
 * ladder's slowest tier sets the ceiling), and its `node_modules` comes along so
 * the steps stay runnable without a re-install.
 *
 * The codegen prerequisites below run in that same copy. Splitting them off
 * would reintroduce both halves of the bug it fixes: the shared scaffold gets
 * written to anyway, and the `openapi-codegen-check` steps would read the
 * copy's own empty generated dirs and pass vacuously.
 *
 * §6.8 — fully T3-gated (Node/pnpm + Docker + Go). A missing capability ⇒ a
 * VISIBLE skip.
 */

import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  analyzeScaffoldCi,
  cleanupDir,
  copyScaffold,
  loadSharedScaffolds,
  releasePackagePaths,
  requireTier,
  resolveStepDirs,
  runCommand,
  scaffoldHas,
  Tier,
  workspacePackageDirs,
  type GeneratedScaffold,
} from '../harness/index.js';

const gate = requireTier(Tier.T3);

/** A distinct CI step to execute: a (kind, check, dir) triple. */
interface CiStepToRun {
  readonly kind: 'project-script' | 'make';
  readonly check: string;
  /** Scaffold-relative dir the step runs in (`.` = root). */
  readonly dir: string;
  /** The workflow + job it came from (for failure messages). */
  readonly origin: string;
}

/**
 * CI checks T3 does NOT re-execute here, with the reason. Each is either
 * covered exhaustively (three-phase) by a dedicated T3 file — re-running it
 * here only duplicates cost without new coverage — or is intrinsically
 * environment-bound in a way the dedicated file already documents.
 */
const SKIP_CHECKS = new Set<string>([
  // Covered three-phase by dedicated T3 files (t3-{frontend,worker,go,e2e,
  // root}-checks). §6.6's value here is proving the OTHER, glue-style CI steps
  // execute; the per-check suites already prove these.
  'test:unit',
  'test:integration',
  'test:e2e',
  // NOTE: no `test:e2e:smoke`. It is a real scaffolded script covered by
  // t3-e2e-checks, but NO workflow `run:` invokes it, so an entry here would
  // skip nothing — see the membership assertion below.
  'format:check',
  'lint:tsc',
  'lint:code',
  'lint:css',
  'lint:astro',
  // Covered three-phase by t3-frontend-checks (positive + no-op proof +
  // Phase-3 negative); re-running here duplicates cost without new coverage.
  // The shared scaffold's frontend CI genuinely INCLUDES this step — its thin
  // caller passes `svelte: true`, so the `if: inputs.svelte` gate in
  // gco-frontend-ci.yml is active — so SKIP_CHECKS here + the T1
  // ci-command-mapping pairing together give full coverage without the
  // duplicate execution.
  'lint:svelte',
  'build',
  'openapi:codegen:check',
  'bundle-size:check',
  'performance:page-weight',
  'seo:check',
  'a11y',
  // Intrinsically environment-bound (documented in the dedicated files):
  //  - vrt:check / vrt:update need the pinned Playwright image + a committed
  //    baseline set a fresh scaffold lacks (D3).
  //  - performance:lighthouse / :psi are threshold / public-URL bound (§6.3,§8).
  //  - stack:up does `docker compose build`, which cannot resolve a
  //    useLocalDeps-linked scaffold's host `link:` deps (see t3-e2e-checks).
  'vrt:check',
  'vrt:update',
  'performance:lighthouse',
  'performance:psi',
  'stack:up',
]);

/**
 * Resolve the distinct script/make CI steps for a scaffold.
 *
 * Returns the every-check set alongside them: `SKIP_CHECKS` is validated
 * against it, because an entry naming no real step is INERT.
 */
async function ciStepsToRun(
  scaffold: GeneratedScaffold,
): Promise<{ steps: CiStepToRun[]; ciChecks: Set<string> }> {
  const analysis = await analyzeScaffoldCi(scaffold.projectDir);
  const workspaceByFilter = await workspacePackageDirs(scaffold.projectDir);
  const releasePkgs = await releasePackagePaths(scaffold.projectDir);
  const nodeReleasePkgs: string[] = [];
  for (const p of releasePkgs) {
    if (await scaffoldHas(scaffold.projectDir, `${p}/package.json`)) {
      nodeReleasePkgs.push(p);
    }
  }

  const seen = new Set<string>();
  const out: CiStepToRun[] = [];
  for (const step of analysis.projectSteps) {
    const check = step.check;
    if (check === undefined) continue;
    if (SKIP_CHECKS.has(check)) continue;
    const matrixCandidates =
      step.kind === 'make' ? releasePkgs : nodeReleasePkgs;
    const dirs = resolveStepDirs(step, workspaceByFilter, matrixCandidates);
    for (const dir of dirs) {
      const key = `${step.kind}:${check}:${dir}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        kind: step.kind as CiStepToRun['kind'],
        check,
        dir,
        origin: `${relWorkflow(step.workflowFile)} / ${step.job}`,
      });
    }
  }
  return {
    steps: out,
    ciChecks: new Set(
      analysis.projectSteps
        .map((step) => step.check)
        .filter((check): check is string => check !== undefined),
    ),
  };
}

/** Shorten an absolute workflow path to its `.github/...` tail. */
function relWorkflow(absPath: string): string {
  const idx = absPath.indexOf('/.github/');
  return idx === -1 ? absPath : absPath.slice(idx + 1);
}

/**
 * An env-overlay (`Record<string,string>`) adding `$GOPATH/bin` to `PATH` so
 * `make` finds the pinned Go tools. `runCommand` merges this over
 * `process.env`, so only the delta is returned.
 */
function goEnv(): Record<string, string> {
  try {
    const gopath = execFileSync('go', ['env', 'GOPATH'], {
      encoding: 'utf-8',
    }).trim();
    return {
      PATH: `${process.env['PATH'] ?? ''}:${path.join(gopath, 'bin')}`,
    };
  } catch {
    return {};
  }
}

describe('T3 — CI command execution (§6.6, full-multi-stack) [T3]', () => {
  let scaffold: GeneratedScaffold;
  let workspaceCopy: string | undefined;
  let steps: CiStepToRun[] = [];
  let ciChecks = new Set<string>();

  beforeAll(async () => {
    if (gate.skip) return;
    const shared = await loadSharedScaffolds();
    // Copy FIRST, then do everything else here against the copy — see the file
    // header. The steps are discovered from the workflows and some of them
    // write; the shared scaffold is read-only to every T2/T3 file.
    workspaceCopy = await copyScaffold(shared.fullMultiStack.projectDir, {
      label: 'ci-execution',
      excludeNodeModules: false,
    });
    // Reuse the shared scaffold's Scenario metadata; only the dirs differ.
    scaffold = {
      ...shared.fullMultiStack,
      projectDir: workspaceCopy,
      scenarioDir: path.dirname(workspaceCopy),
    };
    ({ steps, ciChecks } = await ciStepsToRun(scaffold));
    // openapi codegen is a prerequisite for the worker/go codegen-check CI
    // steps. Root-level `openapi:codegen` orchestrates the FIRST surface-owner
    // of each type; per-component codegen (bare-entry multi-instance
    // components) must be triggered per-service. Populate everything up front
    // so each `openapi-codegen-check` CI step sees a non-empty pkg/api / src/
    // generated dir before the diff.
    await runCommand('pnpm', ['run', 'openapi:codegen'], {
      cwd: scaffold.projectDir,
      env: goEnv(),
      timeout: 12 * 60_000,
    });
    for (const comp of scaffold.scenario.components) {
      if (comp.type === 'go') {
        await runCommand('make', ['openapi-codegen'], {
          cwd: path.join(scaffold.projectDir, 'server', comp.name),
          env: goEnv(),
          timeout: 6 * 60_000,
        });
      } else if (comp.type === 'worker') {
        await runCommand('pnpm', ['run', 'openapi:codegen'], {
          cwd: path.join(scaffold.projectDir, 'edge', 'workers', comp.name),
          timeout: 6 * 60_000,
        });
      }
    }
  }, 20 * 60_000);

  afterAll(async () => {
    // The copy lives one level below its own tracked parent; discard the parent.
    if (workspaceCopy) await cleanupDir(path.dirname(workspaceCopy));
  });

  it.skipIf(gate.skip)(
    '§6.6 — every SKIP_CHECKS entry names a real CI step (no inert skips)',
    () => {
      // A SKIP_CHECKS entry that matches no CI step skips NOTHING, and nothing
      // else in the suite notices: the set only ever subtracts, so a stale or
      // MISTYPED entry silently RE-ENABLES execution of the check it was meant
      // to exclude — the failure mode is a duplicate run, never an error. This
      // is the only assertion that ties the set to reality.
      const inert = [...SKIP_CHECKS].filter((check) => !ciChecks.has(check));
      expect(
        inert,
        `SKIP_CHECKS names ${inert.length} check(s) that no workflow \`run:\` ` +
          `step invokes: ${inert.join(', ')}. Each skips nothing — remove it, ` +
          `or fix the typo that broke the pairing.`,
      ).toEqual([]);
      // §6.4 no-op guard — an empty analysis would make the filter above pass
      // only because every entry is "missing" from nothing.
      expect(
        ciChecks.size,
        'no CI checks extracted — the membership assertion is vacuous',
      ).toBeGreaterThan(0);
    },
  );

  it.skipIf(gate.skip)(
    `§6.6 — the analyzer extracted script-bearing CI steps (${gate.reason})`,
    () => {
      // §6.4 no-op guard — a full-multi-stack scaffold's workflows must yield several
      // executable project-script / make steps; zero means the analysis was a
      // no-op and every "passes" assertion below would be vacuous.
      expect(
        steps.length,
        `no script-bearing CI steps extracted from the full-multi-stack scaffold`,
      ).toBeGreaterThan(0);
      console.log(
        `[§6.6] T3 will execute ${steps.length} distinct CI step(s):\n` +
          steps
            .map((s) => `  - ${s.kind} \`${s.check}\` @ ${s.dir} (${s.origin})`)
            .join('\n'),
      );
    },
  );

  // One `it` per distinct CI step — each EXECUTES the step CI runs and asserts
  // exit 0. Generated lazily after `beforeAll`; vitest runs the body then.
  for (let i = 0; i < 40; i++) {
    it.skipIf(gate.skip)(
      `§6.6 — CI step #${i + 1} executes and passes`,
      async () => {
        if (i >= steps.length) {
          // Fewer than 40 steps — this slot is a no-op (the count is asserted
          // separately above). Mark it explicitly so the run output is honest.
          expect(i).toBeGreaterThanOrEqual(steps.length);
          return;
        }
        const step = steps[i]!;
        const dir =
          step.dir === '.' || step.dir === ''
            ? scaffold.projectDir
            : path.join(scaffold.projectDir, step.dir);
        const result =
          step.kind === 'make'
            ? await runCommand('make', [step.check], {
                cwd: dir,
                env: goEnv(),
                timeout: 12 * 60_000,
              })
            : await runCommand('pnpm', ['run', step.check], {
                cwd: dir,
                env: goEnv(),
                timeout: 12 * 60_000,
              });
        expect(
          result.exitCode,
          `CI step \`${step.kind === 'make' ? 'make' : 'pnpm run'} ` +
            `${step.check}\` @ ${step.dir} (${step.origin}) FAILED when run ` +
            `against the scaffold:\n` + result.output.slice(-3000),
        ).toBe(0);
      },
      16 * 60_000,
    );
  }
});
