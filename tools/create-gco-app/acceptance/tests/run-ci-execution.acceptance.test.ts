/**
 * run — CI command execution.
 *
 * A scaffolded `.github/workflows/*.yml` is a thin caller — the real
 * `run:` steps live in the devkit reusable workflows. The structure tier's mapping check
 * (`structure-ci-command-mapping`) already proved every project-script / make step
 * MAPS to a real scaffolded command. The run tier goes further: it EXECUTES each
 * script-bearing CI step against the installed scaffold and asserts it passes.
 *
 * This file:
 *  - generates + installs the `full-stack` scaffold (the richest CI surface),
 *  - reuses the CI-mapping analyzer (`analyzeScaffoldCi` / `checkCiMapping`) to
 *    extract every classified `project-script` / `make` step,
 *  - dedupes them to the distinct (check, workspace) pairs,
 *  - RUNS each one and asserts exit 0 AND its proof of work: a line its tool
 *    prints only after it ran (`harness/ci-step-proofs.ts`). An exit code
 *    alone catches "always fails", never "checks nothing".
 *
 * The Go `make` steps need the pinned Go toolchain; openapi steps need the
 * codegen prerequisites. The runner resolves a step's working directory from
 * the CI-mapping analysis and executes it exactly as CI would (`pnpm run <script>` /
 * `make <target>`). No GitHub Actions runner is involved.
 *
 * ## Everything here runs against a COPY of the shared scaffold
 *
 * The steps this file executes are whatever the scaffolded workflows happen to
 * `run:` — the set is DISCOVERED, not curated, so it cannot be assumed
 * read-only. It is not: d1's `db:check` is `d1-migrate check`, which creates
 * `migrations/meta/_journal.json` when the migrations dir is empty. Run against
 * the shared scaffold it wrote into the pristine tree every later build/run file
 * reads, and globalSetup's protected-set digest failed the run — the same class
 * of violation the build d1 positive already had to fix.
 *
 * Skipping the writers (a `SKIP_CHECKS` entry) would trade real coverage for
 * quiet, and would have to be repeated for the next step that writes. Copying
 * once removes the whole class instead: any CI step, present or future, is
 * contained by construction, and nothing here has to reason about which of them
 * mutate. One copy per FILE, not per step — the copy ladder copies the whole
 * scaffold in a few seconds (3–6 s measured on the `clonefile` method; the
 * ladder's slowest method sets the ceiling), and its `node_modules` comes along so
 * the steps stay runnable without a re-install.
 *
 * The d1 `db:check` slot generates each schema's first migration before the
 * step (`generateD1Migrations`) and puts `migrations/` back after it: a fresh
 * scaffold ships none, and drizzle-kit's verdict over none is the same line as
 * over real ones, so without it the step checked nothing.
 *
 * The codegen prerequisites below run in that same copy. Splitting them off
 * would reintroduce both halves of the bug it fixes: the shared scaffold gets
 * written to anyway, and the `openapi-codegen-check` steps would read the
 * copy's own empty generated dirs and pass vacuously.
 *
 * Fully run-gated (Node/pnpm + Docker + Go). A missing capability ⇒ a
 * VISIBLE skip.
 */

import { randomUUID } from 'node:crypto';
import { cp, mkdir, readdir, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { isHttpWorker } from '../../src/engine/template.js';
import {
  analyzeScaffoldCi,
  cleanupDir,
  copyScaffold,
  countFilesUnder,
  loadSharedScaffolds,
  readPackageScripts,
  releasePackagePaths,
  requireTier,
  resolveStepDirs,
  runCommand,
  scaffoldHas,
  Tier,
  websiteDir,
  workspacePackageDirs,
  goEnv,
  installGoTools,
  type CommandResult,
  type GeneratedScaffold,
} from '../harness/index.js';
import { ciStepProofsFor } from '../harness/ci-step-proofs.js';
import {
  recordCiStepExecuted,
  recordCiStepsDiscovered,
  REQUIRED_CI_STEPS,
} from '../harness/ledger.js';

const gate = requireTier(Tier.Run);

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
 * CI checks run does NOT re-execute here, with the reason. Each is either
 * covered exhaustively (three-phase) by a dedicated run file — re-running it
 * here only duplicates cost without new coverage — or is intrinsically
 * environment-bound in a way the dedicated file already documents.
 */
const SKIP_CHECKS = new Set<string>([
  // Covered three-phase by dedicated run files (run-{website,worker,go,e2e,
  // root}-checks). This file's value here is proving the OTHER, glue-style CI steps
  // execute; the per-check suites already prove these.
  'test:unit',
  'test:integration',
  'test:e2e',
  // NOTE: no `test:e2e:smoke`. It is a real scaffolded script covered by
  // run-e2e-checks, but NO workflow `run:` invokes it, so an entry here would
  // skip nothing — see the membership assertion below.
  'format:check',
  'lint:tsc',
  'lint:code',
  'lint:css',
  'lint:astro',
  // Covered three-phase by run-website-checks (positive + no-op proof +
  // negative); re-running here duplicates cost without new coverage.
  // The shared scaffold's website CI genuinely INCLUDES this step — its thin
  // caller passes `svelte: true`, so the `if: inputs.svelte` gate in
  // gco-website-ci.yml is active — so SKIP_CHECKS here + the structure
  // ci-command-mapping pairing together give full coverage without the
  // duplicate execution.
  'lint:svelte',
  // Covered by run-ui-checks. `lint:unused` with a generated client, which that file's scaffold lacks, has a row below.
  'lint:types',
  'lint:unused',
  'build',
  // Covered by run-frontend-modes, which serves that build and finds no pseudo-locale in it.
  'build:production',
  'openapi:codegen:check',
  'bundle-size:check',
  'performance:page-weight',
  'seo:check',
  // Covered by run-root-checks' `scan:semgrep` positive: the same root script
  // over `.`, after the same root `openapi:codegen`, under the same
  // `.semgrepignore`. It asserts `paths.scanned` includes the four generated
  // dirs it pins, and pairs with a negative that plants an ERROR finding. The
  // step is discovered at `.` alone, so this entry drops only that step.
  'scan:semgrep',
  // Intrinsically environment-bound (documented in the dedicated files):
  //  - performance:lighthouse / :psi are threshold / public-URL bound.
  //  - stack:up does `docker compose build`, which cannot resolve a
  //    useLocalDeps-linked scaffold's host `link:` deps (see run-e2e-checks).
  'performance:lighthouse',
  'performance:psi',
  'stack:up',
]);

/**
 * How many `it` slots the CI-step execution loop registers.
 *
 * Read by BOTH the loop and the ceiling asserted in the extraction test, so the
 * two cannot drift: as separate literals, lowering the loop without lowering
 * the ceiling would silently stop executing the surplus steps while the ceiling
 * still permitted them.
 *
 * Fixed rather than `steps.length` because vitest registers rows at COLLECTION,
 * before `beforeAll` has discovered anything.
 */
const CI_STEP_SLOTS = 40;

/**
 * CI steps this suite DEPENDS ON being discovered, pinned by MEMBERSHIP — the
 * list and its reasons live in `harness/ledger.ts` (`REQUIRED_CI_STEPS`), so the
 * parity inventory and the run ledger check read the same set.
 *
 * Measured, by mutation: with `make quality` @ `server/worker` filtered out of
 * the discovery this file stayed GREEN before this pin existed. MEMBERSHIP,
 * never index or count: the discovered list legitimately reorders and grows
 * whenever a workflow gains or loses a script-bearing step. Same shape as
 * `rows.assertComplete()` and `hooksFor`'s collection throw.
 */
const REQUIRED_STEPS = REQUIRED_CI_STEPS;

/**
 * Resolve the distinct script/make CI steps for a scaffold.
 *
 * Returns the every-check set alongside them: `SKIP_CHECKS` is validated
 * against it, because an entry naming no real step is INERT. Also returns the
 * `--if-present` checks not skipped, each of which must still be in the steps.
 */
async function ciStepsToRun(
  scaffold: GeneratedScaffold,
): Promise<{
  steps: CiStepToRun[];
  ciChecks: Set<string>;
  ifPresentChecks: Set<string>;
}> {
  const analysis = await analyzeScaffoldCi(scaffold.projectDir);
  const workspaceByFilter = await workspacePackageDirs(scaffold.projectDir);
  const releasePkgs = await releasePackagePaths(scaffold.projectDir);
  const nodeReleasePkgs: string[] = [];
  for (const p of releasePkgs) {
    // A Postgres database package is released for its migration image, never as a Node package
    // (`ci-mapping.ts`); its own check runs through its `gco-postgres-ci.yml` caller.
    if (p.startsWith('server/postgres/')) continue;
    if (await scaffoldHas(scaffold.projectDir, `${p}/package.json`)) {
      nodeReleasePkgs.push(p);
    }
  }

  const seen = new Set<string>();
  const out: CiStepToRun[] = [];
  const ifPresentChecks = new Set<string>();
  for (const step of analysis.projectSteps) {
    const check = step.check;
    if (check === undefined) continue;
    if (SKIP_CHECKS.has(check)) continue;
    if (step.ifPresent === true) ifPresentChecks.add(check);
    const matrixCandidates =
      step.kind === 'make' ? releasePkgs : nodeReleasePkgs;
    const dirs = resolveStepDirs(step, workspaceByFilter, matrixCandidates);
    for (const dir of dirs) {
      const key = `${step.kind}:${check}:${dir}`;
      if (seen.has(key)) continue;
      // `pnpm run --if-present <script>` does nothing in a package without the
      // script, as in a Worker without i18n, which has no `i18n:sync`: run the
      // step only where pnpm would.
      if (step.ifPresent === true) {
        const pkg = dir === '.' ? 'package.json' : `${dir}/package.json`;
        const scripts = await readPackageScripts(scaffold.projectDir, pkg);
        if (!(check in scripts)) continue;
      }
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
    ifPresentChecks,
  };
}

/**
 * Create the compose project's default network, labelled as compose labels its
 * own, so `stack:down` has the stack's leftover to remove — the state CI runs it
 * in, after `stack:up` — and prints its `Network … Removed` line. With nothing
 * up, `docker compose down` prints nothing, and its proof could not tell a run
 * from an emptied script. `stepEnv` carries the slot's own
 * `COMPOSE_PROJECT_NAME`, so the network is this slot's alone on a shared Docker
 * daemon. Returns the network's name.
 */
async function createComposeDefaultNetwork(
  dir: string,
  stepEnv: Record<string, string>,
): Promise<string> {
  const config = await runCommand('docker', ['compose', 'config', '--format', 'json'], {
    cwd: dir,
    env: stepEnv,
    timeout: 2 * 60_000,
  });
  expect(config.exitCode, `docker compose config failed:\n${config.output.slice(-2000)}`).toBe(0);
  const parsed = JSON.parse(config.stdout) as {
    name: string;
    networks?: { default?: { name?: string } };
  };
  expect(parsed.name, 'compose resolved another project than the slot named').toBe(
    stepEnv['COMPOSE_PROJECT_NAME'],
  );
  const network = parsed.networks?.default?.name ?? `${parsed.name}_default`;
  const created = await runCommand(
    'docker',
    [
      'network',
      'create',
      '--label',
      `com.docker.compose.project=${parsed.name}`,
      '--label',
      'com.docker.compose.network=default',
      network,
    ],
    { cwd: dir, timeout: 2 * 60_000 },
  );
  expect(created.exitCode, `docker network create failed:\n${created.output}`).toBe(0);
  return network;
}

/** The inherited git paths a merge checkout drops; it sets its own `GIT_DIR` and `GIT_WORK_TREE`. */
function unsetInheritedGitPaths(name: string): boolean {
  return name === 'GIT_INDEX_FILE' || name === 'GIT_COMMON_DIR';
}

/**
 * A pull request's merge checkout of the scaffold at `projectDir`, for a host's `db:check-base`: the step compares
 * the base tip (`HEAD^1`) with the merge commit and compares nothing on any other event, so without one it would read
 * nothing. The repository's git directory sits at `gitDir`, outside the copy, and the returned env points git at it
 * (`GIT_DIR`, `GIT_WORK_TREE`), so the copy's later slots see no repository. The base commit holds the scaffold, the
 * pull request head adds nothing, and the merge commit has both as parents, as a `pull_request` checkout at
 * `fetch-depth: 2` does; the env also carries the event and the head's sha, as the workflow passes them. Neither the
 * developer's global or system git config nor an inherited index or common directory reaches git here or in the step
 * ({@link unsetInheritedGitPaths}): a global hooks path or excludes file would change the commits it compares.
 */
async function prepareMergeCheckout(
  projectDir: string,
  gitDir: string,
  stepEnv: Record<string, string>,
): Promise<Record<string, string>> {
  const env: Record<string, string> = {
    ...stepEnv,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_DIR: gitDir,
    GIT_WORK_TREE: projectDir,
    GIT_AUTHOR_NAME: 'acceptance',
    GIT_AUTHOR_EMAIL: 'acceptance@example.invalid',
    GIT_COMMITTER_NAME: 'acceptance',
    GIT_COMMITTER_EMAIL: 'acceptance@example.invalid',
  };
  const git = async (...args: string[]): Promise<string> => {
    const result = await runCommand('git', ['-c', 'commit.gpgsign=false', ...args], {
      cwd: projectDir,
      env,
      unsetEnv: unsetInheritedGitPaths,
      timeout: 2 * 60_000,
    });
    expect(result.exitCode, `git ${args.join(' ')} failed:\n${result.output.slice(-2000)}`).toBe(0);
    return result.stdout.trim();
  };
  await git('init', '-q');
  await git('add', '-A');
  await git('commit', '-q', '-m', 'base');
  const base = await git('rev-parse', 'HEAD');
  await git('commit', '-q', '--allow-empty', '-m', 'pull request');
  const head = await git('rev-parse', 'HEAD');
  const merge = await git('commit-tree', 'HEAD^{tree}', '-p', base, '-p', head, '-m', 'merge');
  await git('update-ref', 'HEAD', merge);
  return { ...env, GITHUB_EVENT_NAME: 'pull_request', GITHUB_HEAD_SHA: head };
}

/** The schema dirs `d1-migrate` discovers in a d1 package: `schema.ts`, `drizzle.config.ts` and `migrations/`. */
async function d1SchemaDirs(d1Dir: string): Promise<string[]> {
  const has = (p: string): Promise<boolean> => stat(p).then(() => true, () => false);
  const out: string[] = [];
  for (const entry of await readdir(d1Dir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const schemaDir = path.join(d1Dir, entry.name);
    const parts = ['schema.ts', 'drizzle.config.ts', 'migrations'].map((f) => has(path.join(schemaDir, f)));
    if ((await Promise.all(parts)).every(Boolean)) out.push(entry.name);
  }
  return out.sort();
}

/**
 * Give each schema of the d1 package at `d1Dir` a migration, as a project's
 * schemas have in CI, and count each schema's snapshots for the proof.
 *
 * A fresh scaffold ships `migrations/.gitkeep` only, and drizzle-kit's `check`
 * prints the same `Everything's fine` over an empty `migrations/` as over real
 * ones (`harness/ci-step-proofs.ts`), so the step would check nothing. The
 * scaffold's own `db:generate` writes each schema's first migration from its
 * `schema.ts`. Snapshots are counted as `build-install-and-typecheck` counts
 * them: `*_snapshot.json` in `migrations/meta/`.
 *
 * Each schema's `migrations/` is copied aside, under this slot's own name in the
 * file's copy, before anything is written, and `restore` puts it back, so the
 * copy's later slots see the tree they would have seen without this one.
 */
async function generateD1Migrations(
  d1Dir: string,
  backupRoot: string,
  stepEnv: Record<string, string>,
): Promise<{ snapshots: Record<string, number>; restore: () => Promise<void> }> {
  const schemas = await d1SchemaDirs(d1Dir);
  const saved: string[] = [];
  const restore = async (): Promise<void> => {
    for (const schema of saved) {
      const migrations = path.join(d1Dir, schema, 'migrations');
      await rm(migrations, { recursive: true, force: true });
      await rename(path.join(backupRoot, schema), migrations);
    }
    await rm(backupRoot, { recursive: true, force: true });
  };
  try {
    await mkdir(backupRoot, { recursive: true });
    for (const schema of schemas) {
      await cp(path.join(d1Dir, schema, 'migrations'), path.join(backupRoot, schema), { recursive: true });
      saved.push(schema);
    }
    const generated = await runCommand('pnpm', ['run', 'db:generate'], {
      cwd: d1Dir,
      env: stepEnv,
      timeout: 3 * 60_000,
    });
    expect(generated.exitCode, `d1 db:generate failed in ${d1Dir}:\n${generated.output.slice(-3000)}`).toBe(0);
    const snapshots: Record<string, number> = {};
    for (const schema of schemas) {
      const meta = path.join(d1Dir, schema, 'migrations', 'meta');
      const files = await readdir(meta).catch(() => [] as string[]);
      snapshots[schema] = files.filter((f) => f.endsWith('_snapshot.json')).length;
    }
    return { snapshots, restore };
  } catch (err) {
    await restore();
    throw err;
  }
}

/** Shorten an absolute workflow path to its `.github/...` tail. */
function relWorkflow(absPath: string): string {
  const idx = absPath.indexOf('/.github/');
  return idx === -1 ? absPath : absPath.slice(idx + 1);
}

describe('run — CI command execution (full-multi-stack) [run]', () => {
  let scaffold: GeneratedScaffold;
  let workspaceCopy: string | undefined;
  let steps: CiStepToRun[] = [];
  let ciChecks = new Set<string>();
  let ifPresentChecks = new Set<string>();

  beforeAll(async () => {
    if (gate.skip) return;
    const shared = await loadSharedScaffolds();
    // Copy FIRST, then do everything else here against the copy — see the file
    // header. The steps are discovered from the workflows and some of them
    // write; the shared scaffold is read-only to every build/run file.
    workspaceCopy = await copyScaffold(shared.fullMultiStack.projectDir, {
      label: 'ci-execution',
    });
    // Reuse the shared scaffold's Scenario metadata; only the dirs differ.
    scaffold = {
      ...shared.fullMultiStack,
      projectDir: workspaceCopy,
      scenarioDir: path.dirname(workspaceCopy),
    };
    ({ steps, ciChecks, ifPresentChecks } = await ciStepsToRun(scaffold));
    recordCiStepsDiscovered(steps.map((s) => `${s.kind}:${s.check}:${s.dir}`));
    // The Go steps (`make quality`, `make openapi-codegen`, sqlc) need the pinned
    // tools the Go CI installs. A host that already has them installs nothing; a
    // clean CI runner has none (packed run 44161895440: `goimports: not found`).
    await installGoTools();
    // openapi codegen is a prerequisite for the worker/go codegen-check CI
    // steps: each must see a non-empty pkg/api / src/generated dir before the
    // diff. Root-level `openapi:codegen` regenerates every Worker and Go
    // service (gco-devkit#1142), so the per-component runs below repeat it on a
    // fresh tree; they stay so each component's own codegen target is run as
    // its CI step would find it.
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
      } else if (isHttpWorker(comp)) {
        // A host serves no API: it has no `openapi:codegen`.
        await runCommand('pnpm', ['run', 'openapi:codegen'], {
          cwd: path.join(scaffold.projectDir, 'edge', 'workers', comp.name),
          timeout: 6 * 60_000,
        });
      }
    }
  }, 30 * 60_000);

  afterAll(async () => {
    // The copy lives one level below its own tracked parent; discard the parent.
    if (workspaceCopy) await cleanupDir(path.dirname(workspaceCopy));
  });

  it.skipIf(gate.skip)(
    'every SKIP_CHECKS entry names a real CI step (no inert skips)',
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
      // No-op guard — an empty analysis would make the filter above pass
      // only because every entry is "missing" from nothing.
      expect(
        ciChecks.size,
        'no CI checks extracted — the membership assertion is vacuous',
      ).toBeGreaterThan(0);
    },
  );

  it.skipIf(gate.skip)(
    `the analyzer extracted script-bearing CI steps (${gate.reason})`,
    () => {
      // No-op guard — a full-multi-stack scaffold's workflows must yield several
      // executable project-script / make steps; zero means the analysis was a
      // no-op and every "passes" assertion below would be vacuous.
      expect(
        steps.length,
        `no script-bearing CI steps extracted from the full-multi-stack scaffold`,
      ).toBeGreaterThan(0);
      // Membership of the steps other coverage decisions rest on — see
      // REQUIRED_STEPS. `steps.length > 0` above is a floor, not a cover: it
      // holds just as well after the list loses a step.
      const discovered = new Set(
        steps.map((s) => `${s.kind}:${s.check}:${s.dir}`),
      );
      const missing = REQUIRED_STEPS.filter((r) => !discovered.has(r.key));
      expect(
        missing.map((r) => `${r.key} — ${r.why}`),
        `the CI-step discovery no longer produces ${missing.length} CI step(s) ` +
          `that coverage elsewhere in this suite depends on, and NOTHING ELSE ` +
          `WOULD HAVE GONE RED: the execution slots below pass when the list ` +
          `shrinks. Discovered:\n  ` +
          [...discovered].sort().join('\n  '),
      ).toEqual([]);
      // The mirror of that hole: the loop below registers a FIXED number of
      // slots, so a step beyond the last one would never be executed and
      // nothing would say so. Both this ceiling and the loop read the SAME
      // constant deliberately — as two literals they can drift, and the
      // dangerous direction is silent: lower the loop for runtime, forget the
      // ceiling, and the surplus slots stop executing while the ceiling still
      // permits them. That is this hole reintroduced by an edit that looks
      // unrelated. (Raising the loop and forgetting the ceiling fails loudly.)
      expect(
        steps.length,
        `the CI-step discovery produced ${steps.length} steps but the loop below ` +
          `registers only ${CI_STEP_SLOTS} slots — the surplus steps are ` +
          `silently never executed. Raise CI_STEP_SLOTS.`,
      ).toBeLessThanOrEqual(CI_STEP_SLOTS);
      // `ciStepsToRun` drops an `--if-present` step in a package without the
      // script. That skip only ever subtracts, so a skip that drops the step
      // everywhere would leave every check above green: each `--if-present`
      // check must still run in at least one package.
      const run = new Set(steps.map((s) => s.check));
      const dropped = [...ifPresentChecks].filter((check) => !run.has(check));
      expect(
        dropped,
        `the CI-step discovery runs no step for ${dropped.length} \`--if-present\` ` +
          `check(s): ${dropped.join(', ')}. The skip for a package without the ` +
          `script must keep the packages that have it.`,
      ).toEqual([]);
      expect(
        ifPresentChecks.size,
        'no `--if-present` CI step extracted — the assertion above is vacuous',
      ).toBeGreaterThan(0);
      console.log(
        `[ci-execution] run will execute ${steps.length} distinct CI step(s):\n` +
          steps
            .map((s) => `  - ${s.kind} \`${s.check}\` @ ${s.dir} (${s.origin})`)
            .join('\n'),
      );
    },
  );

  // It prints nothing when it passes, so it has no slot below: `run-ui-checks` shows that it reads the files.
  it.skipIf(gate.skip)('lint:unused passes on a website whose generated client no page uses', async () => {
    const website = path.join(scaffold.projectDir, websiteDir('main'));
    expect(
      await countFilesUnder(path.join(website, 'src', 'generated', 'clients')),
      'the root openapi:codegen wrote the website no client',
    ).toBeGreaterThan(0);
    const result = await runCommand('pnpm', ['run', 'lint:unused'], { cwd: website, timeout: 5 * 60_000 });
    expect(result.exitCode, result.output.slice(-3000)).toBe(0);
  }, 6 * 60_000);

  // One `it` per distinct CI step — each EXECUTES the step CI runs and asserts
  // exit 0 and its proof of work (`harness/ci-step-proofs.ts`). Generated
  // lazily after `beforeAll`; vitest runs the body then.
  for (let i = 0; i < CI_STEP_SLOTS; i++) {
    it.skipIf(gate.skip)(
      `CI step #${i + 1} executes and passes`,
      async () => {
        if (i >= steps.length) {
          // Fewer than 40 steps — this slot executes nothing. The `expect`
          // below is a tautology inside its own guard, deliberately: the slot
          // exists only so the registered count is static across runs (vitest
          // registers rows at collection, before `beforeAll` has discovered
          // them). It asserts NOTHING about coverage. What keeps the list from
          // shrinking silently is REQUIRED_STEPS' membership pin, and what
          // keeps it from outgrowing these 40 slots is the ceiling asserted
          // alongside it — neither is here.
          expect(i).toBeGreaterThanOrEqual(steps.length);
          return;
        }
        const step = steps[i]!;
        const dir =
          step.dir === '.' || step.dir === ''
            ? scaffold.projectDir
            : path.join(scaffold.projectDir, step.dir);
        const label =
          `CI step \`${step.kind === 'make' ? 'make' : 'pnpm run'} ` +
          `${step.check}\` @ ${step.dir} (${step.origin})`;
        // Chosen before running, so an undeclared step fails without its cost.
        const proofs = ciStepProofsFor(step);
        expect(
          proofs.length,
          `${label} has ${proofs.length} proofs of work in harness/ci-step-proofs.ts; ` +
            `it needs exactly one — a line its tool prints only after running`,
        ).toBe(1);
        // `stack:down` runs under a compose project of its own: every copy of
        // the scaffold shares the basename `acceptance-app`, so a fixed project
        // name would collide with a concurrent run, or a leftover, on one daemon.
        const stepEnv =
          step.check === 'stack:down'
            ? { ...goEnv(), COMPOSE_PROJECT_NAME: `acceptance-ci-${randomUUID().slice(0, 8)}` }
            : goEnv();
        let runEnv = stepEnv;
        let gitDir: string | undefined;
        let composeNetwork: string | undefined;
        let d1Snapshots: Record<string, number> | undefined;
        let restoreD1: (() => Promise<void>) | undefined;
        let result: CommandResult;
        try {
          if (step.check === 'stack:down') {
            composeNetwork = await createComposeDefaultNetwork(dir, stepEnv);
          }
          if (step.check === 'db:check' && step.dir.startsWith('edge/d1/')) {
            const backupRoot = path.join(
              path.dirname(scaffold.projectDir),
              `ci-step-${i + 1}-d1-migrations-${randomUUID().slice(0, 8)}`,
            );
            ({ snapshots: d1Snapshots, restore: restoreD1 } = await generateD1Migrations(dir, backupRoot, stepEnv));
          }
          if (step.check === 'db:check-base') {
            gitDir = path.join(path.dirname(scaffold.projectDir), `ci-step-${i + 1}-git-${randomUUID().slice(0, 8)}`);
            runEnv = await prepareMergeCheckout(scaffold.projectDir, gitDir, stepEnv);
          }
          result =
            step.kind === 'make'
              ? await runCommand('make', [step.check], { cwd: dir, env: runEnv, timeout: 12 * 60_000 })
              : await runCommand('pnpm', ['run', step.check], {
                  cwd: dir,
                  env: runEnv,
                  ...(gitDir === undefined ? {} : { unsetEnv: unsetInheritedGitPaths }),
                  timeout: 12 * 60_000,
                });
        } finally {
          if (composeNetwork !== undefined) {
            // Best effort: a step that did not remove it must not leave it behind.
            await runCommand('docker', ['network', 'rm', composeNetwork], { cwd: dir, timeout: 60_000 });
          }
          if (restoreD1 !== undefined) await restoreD1();
          if (gitDir !== undefined) await rm(gitDir, { recursive: true, force: true });
        }
        expect(
          result.exitCode,
          `${label} FAILED when run against the scaffold:\n` + result.output.slice(-3000),
        ).toBe(0);
        expect(
          proofs[0]!.proves(result.output, { composeNetwork, d1Snapshots }),
          `${label} exited 0 without its proof of work — ${proofs[0]!.expects}` +
            (d1Snapshots === undefined ? '' : ` (snapshots per schema: ${JSON.stringify(d1Snapshots)})`) +
            `:\n${result.output.slice(-3000)}`,
        ).toBe(true);
        recordCiStepExecuted(`${step.kind}:${step.check}:${step.dir}`);
      },
      16 * 60_000,
    );
  }
});
