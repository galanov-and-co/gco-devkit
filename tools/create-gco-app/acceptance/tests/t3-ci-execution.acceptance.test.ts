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
 * §6.8 — fully T3-gated (Node/pnpm + Docker + Go). A missing capability ⇒ a
 * VISIBLE skip.
 */

import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  analyzeScaffoldCi,
  cleanupDir,
  generateViaCreate,
  getScenario,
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
  'test:e2e:smoke',
  'format:check',
  'lint:tsc',
  'lint:code',
  'lint:css',
  'lint:astro',
  'build',
  'openapi:codegen:check',
  'compliance:licenses',
  'bundle-size:check',
  'performance:build:budgets',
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

/** Resolve the distinct script/make CI steps for a scaffold. */
async function ciStepsToRun(
  scaffold: GeneratedScaffold,
): Promise<CiStepToRun[]> {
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
  return out;
}

/** Shorten an absolute workflow path to its `.github/...` tail. */
function relWorkflow(absPath: string): string {
  const idx = absPath.indexOf('/.github/');
  return idx === -1 ? absPath : absPath.slice(idx + 1);
}

/** Install a generated scaffold. */
async function install(scaffold: GeneratedScaffold): Promise<void> {
  const result = await runCommand('pnpm', ['install', '--frozen-lockfile'], {
    cwd: scaffold.projectDir,
    timeout: 12 * 60_000,
  });
  if (result.exitCode !== 0) {
    throw new Error(
      `ci-execution install failed (exit ${result.exitCode}):\n` +
        result.output,
    );
  }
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

describe('T3 — CI command execution (§6.6, full-stack) [T3]', () => {
  let scaffold: GeneratedScaffold;
  let steps: CiStepToRun[] = [];

  beforeAll(async () => {
    if (gate.skip) return;
    scaffold = await generateViaCreate(getScenario('full-stack'), {
      generateLockfile: true,
    });
    await install(scaffold);
    steps = await ciStepsToRun(scaffold);
    // openapi codegen is a prerequisite for the worker/go codegen-check CI
    // steps — populate generated artifacts once up front.
    await runCommand('pnpm', ['run', 'openapi:codegen'], {
      cwd: scaffold.projectDir,
      env: goEnv(),
      timeout: 12 * 60_000,
    });
  }, 30 * 60_000);

  afterAll(async () => {
    if (scaffold) await cleanupDir(scaffold.scenarioDir);
  });

  it.skipIf(gate.skip)(
    `§6.6 — the analyzer extracted script-bearing CI steps (${gate.reason})`,
    () => {
      // §6.4 no-op guard — a full-stack scaffold's workflows must yield several
      // executable project-script / make steps; zero means the analysis was a
      // no-op and every "passes" assertion below would be vacuous.
      expect(
        steps.length,
        `no script-bearing CI steps extracted from the full-stack scaffold`,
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
