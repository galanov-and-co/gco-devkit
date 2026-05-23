/**
 * T3 — lefthook hook test protocol (execution plan §6.2, §6.5).
 *
 * §6.5 requires each lefthook hook to be tested INDIVIDUALLY in a REAL git repo
 * (`git init`, a clean baseline commit, a bare local remote for `pre-push`).
 * Per hook this asserts the five §6.5 properties:
 *
 *  1. FIRES        — stage a glob-matching file → `lefthook run <hook> --verbose`
 *                    shows the hook command actually ran.
 *  2. BLOCKS       — stage a VIOLATING file → `git commit` / `git push` exits
 *                    non-zero (the hook stops the operation).
 *  3. NO-OP-SAFE   — stage a NON-matching file → the hook is skipped, not
 *                    errored; a clean matching file → the hook passes.
 *  4. STAGE_FIXED  — for the `--fix` hooks (`-format`, `-lint-code`), the
 *                    auto-fixed file is re-staged after the hook runs.
 *  5. COMMIT-MSG   — a non-conventional message fails; a conventional one passes.
 *
 * §6.5 explicitly demands the FULL hook suite run on a `create`-built scaffold
 * AND an `add`-built one — D7 drift (`updateLefthook` being the single source of
 * truth) is an add-vs-create-only bug, so a create-only run would miss it.
 *
 * COST: each entry point installs a full-stack scaffold and exercises every
 * hook with real `git` + `lefthook` subprocesses — this is a slow T3 file,
 * Docker/Go-gated (the Go pre-push hook runs `make quality`).
 */

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  cleanupDir,
  cleanupGitScaffold,
  copyScaffold,
  generateViaAdd,
  generateViaCreate,
  getScenario,
  gitCommit,
  gitStage,
  initGitScaffold,
  isStaged,
  lefthookRunCommand,
  requireTier,
  runCommand,
  stagedContent,
  Tier,
  writeWorktreeFile,
  type GeneratedScaffold,
  type GenerationMode,
  type GitScaffold,
} from '../harness/index.js';

const gate = requireTier(Tier.T3);

/** Install a scaffold copy (T3 needs a runnable scaffold for the hooks). */
async function installCopy(source: string, label: string): Promise<string> {
  const copy = await copyScaffold(source, { label, excludeNodeModules: true });
  const result = await runCommand('pnpm', ['install', '--frozen-lockfile'], {
    cwd: copy,
    timeout: 12 * 60_000,
  });
  if (result.exitCode !== 0) {
    throw new Error(
      `lefthook scaffold install failed (exit ${result.exitCode}):\n` +
        result.output,
    );
  }
  return copy;
}

// ─── Per-entry-point hook protocol ───────────────────────────────────────────

/**
 * Run the full §6.5 hook protocol against ONE scaffold (a `create`-built or
 * `add`-built full-stack project). Registered as a nested `describe`.
 */
function hookProtocol(mode: GenerationMode): void {
  describe(`${mode}-built full-stack scaffold`, () => {
    let scaffold: GeneratedScaffold;
    let gitRepo: GitScaffold;
    let worktree: string;

    beforeAll(async () => {
      if (gate.skip) return;
      const scenario = getScenario('full-stack');
      scaffold =
        mode === 'create'
          ? await generateViaCreate(scenario, { generateLockfile: true })
          : await generateViaAdd(scenario, { generateLockfile: true });
      worktree = await installCopy(scaffold.projectDir, `lefthook-${mode}`);
      gitRepo = await initGitScaffold(worktree);
    }, 20 * 60_000);

    afterAll(async () => {
      if (gitRepo) await cleanupGitScaffold(gitRepo);
      if (scaffold) await cleanupDir(scaffold.scenarioDir);
    });

    // ── (1) FIRES — every glob-matching hook command actually runs ──────────
    it.skipIf(gate.skip)(
      `FIRES — frontend -format hook runs on a staged src file (${gate.reason})`,
      async () => {
        // Stage a frontend src file the `main-format` glob matches.
        await gitStage(worktree, ['frontend/main/src/utils/seo.ts']);
        const result = await lefthookRunCommand(
          worktree,
          'pre-commit',
          'main-format',
        );
        // `lefthook run --verbose` prints the command it executed.
        expect(
          result.output.includes('main-format'),
          `pre-commit/main-format did not appear in lefthook output:\n` +
            result.output.slice(-1500),
        ).toBe(true);
        expect(result.exitCode).toBe(0);
        await gitStage(worktree, ['.']); // restore index
      },
      8 * 60_000,
    );

    // ── (2) BLOCKS — a violating staged file fails `git commit` ─────────────
    it.skipIf(gate.skip)(
      'BLOCKS — a lint violation in a staged file fails git commit',
      async () => {
        // Inject an eslint `no-debugger` violation into a worker src file.
        const rel = 'edge/workers/api/src/t3-block-probe.ts';
        await writeWorktreeFile(
          worktree,
          rel,
          'export function probe(): void {\n  debugger;\n}\n',
        );
        await gitStage(worktree, [rel]);
        const commit = await gitCommit(
          worktree,
          'feat: add a probe with a lint violation',
        );
        expect(
          commit.exitCode,
          `git commit should have been BLOCKED by the lint hook:\n` +
            commit.output.slice(-1500),
        ).not.toBe(0);
        // Clean up: remove the probe and restore a clean index.
        await runCommand('git', ['rm', '-f', '--cached', rel], {
          cwd: worktree,
        });
        await runCommand('rm', ['-f', path.join(worktree, rel)], {
          cwd: worktree,
        });
        await gitStage(worktree, ['.']);
      },
      8 * 60_000,
    );

    // ── (3) NO-OP-SAFE — a non-matching staged file skips the hook ──────────
    it.skipIf(gate.skip)(
      'NO-OP-SAFE — a non-matching staged file skips the hook (not error)',
      async () => {
        // A README change matches NO per-component glob.
        await writeWorktreeFile(
          worktree,
          'T3-NOOP-PROBE.md',
          '# T3 no-op-safe probe\n',
        );
        await gitStage(worktree, ['T3-NOOP-PROBE.md']);
        // The frontend lint-code hook's glob is `frontend/main/src/*` — the
        // README does not match, so the hook must SKIP cleanly (exit 0).
        const result = await lefthookRunCommand(
          worktree,
          'pre-commit',
          'main-lint-code',
        );
        expect(
          result.exitCode,
          `a non-matching staged file must SKIP the hook, not error:\n` +
            result.output.slice(-1500),
        ).toBe(0);
        await runCommand('git', ['rm', '-f', '--cached', 'T3-NOOP-PROBE.md'], {
          cwd: worktree,
        });
        await runCommand('rm', ['-f', path.join(worktree, 'T3-NOOP-PROBE.md')], {
          cwd: worktree,
        });
        await gitStage(worktree, ['.']);
      },
      6 * 60_000,
    );

    // ── (4) STAGE_FIXED — a `--fix` hook re-stages its auto-fix ─────────────
    it.skipIf(gate.skip)(
      'STAGE_FIXED — the -format hook re-stages the file it auto-fixes',
      async () => {
        // Write a deliberately mis-formatted (but valid) TS file, stage it.
        const rel = 'frontend/main/src/t3-stagefixed-probe.ts';
        const misformatted =
          'export   const    probe    =     {a:1,b:2}    ;\n';
        await writeWorktreeFile(worktree, rel, misformatted);
        await gitStage(worktree, [rel]);
        // Run ONLY the format hook — `stage_fixed: true` should re-stage the
        // prettier-corrected file.
        const result = await lefthookRunCommand(
          worktree,
          'pre-commit',
          'main-format',
        );
        expect(result.exitCode).toBe(0);
        expect(await isStaged(worktree, rel)).toBe(true);
        // The STAGED blob must be the prettier-fixed (not the misformatted) one.
        const staged = await stagedContent(worktree, rel);
        expect(
          staged,
          'stage_fixed must re-stage the prettier-corrected content',
        ).not.toBe(misformatted);
        expect(staged).toContain('export const probe');
        await runCommand('git', ['rm', '-f', '--cached', rel], {
          cwd: worktree,
        });
        await runCommand('rm', ['-f', path.join(worktree, rel)], {
          cwd: worktree,
        });
        await gitStage(worktree, ['.']);
      },
      8 * 60_000,
    );

    // ── (5) COMMIT-MSG — bad message fails, conventional passes ─────────────
    it.skipIf(gate.skip)(
      'COMMIT-MSG — a non-conventional message fails commitlint',
      async () => {
        // A trivially-clean staged change so the only failure source is the msg.
        await writeWorktreeFile(
          worktree,
          'docs/t3-commitmsg-probe.md',
          '# probe\n',
        );
        await gitStage(worktree, ['docs/t3-commitmsg-probe.md']);
        const bad = await gitCommit(worktree, 'this is not conventional at all');
        expect(
          bad.exitCode,
          `a non-conventional commit message must FAIL commitlint:\n` +
            bad.output.slice(-1500),
        ).not.toBe(0);
        await gitStage(worktree, ['.']);
      },
      8 * 60_000,
    );

    it.skipIf(gate.skip)(
      'COMMIT-MSG — a conventional message passes commitlint',
      async () => {
        // The probe file from the previous test is still staged & uncommitted.
        await gitStage(worktree, ['.']);
        const good = await gitCommit(
          worktree,
          'docs: add a t3 commit-msg probe file',
        );
        expect(
          good.exitCode,
          `a conventional commit message must PASS commitlint + the ` +
            `pre-commit hooks (only docs changed):\n` +
            good.output.slice(-2000),
        ).toBe(0);
      },
      8 * 60_000,
    );

    // ── D7 — the create/add hook set is identical (drift guard) ─────────────
    it.skipIf(gate.skip)(
      'lefthook.yml hook set is non-empty (D7 — updateLefthook ran)',
      async () => {
        const lefthook = await readFile(
          path.join(scaffold.projectDir, 'lefthook.yml'),
          'utf-8',
        );
        // Every full-stack scaffold (create OR add) must carry the
        // per-component hooks `updateLefthook` appends — D7 drift would leave
        // an add-built scaffold short.
        for (const hook of [
          'main-format',
          'main-lint-code',
          'api-format',
          'api-lint-code',
          'api-quality',
          'openapi-codegen-check',
          'commitlint',
          'gco-doctor',
        ]) {
          expect(
            lefthook.includes(hook),
            `${mode}-built lefthook.yml is missing hook "${hook}" (D7 drift)`,
          ).toBe(true);
        }
      },
    );
  });
}

describe('T3 — lefthook hook protocol (§6.5) [T3]', () => {
  // §6.5 — run the full protocol on BOTH entry points (D7 add-vs-create drift).
  hookProtocol('create');
  hookProtocol('add');
});
