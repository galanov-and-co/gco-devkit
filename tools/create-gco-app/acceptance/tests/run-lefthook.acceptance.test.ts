/**
 * run — lefthook hook test protocol (execution plan §6.2, §6.5).
 *
 * §6.5 requires EVERY lefthook hook to be tested INDIVIDUALLY in a REAL git repo
 * (`git init`, a clean baseline commit, a bare local remote for `pre-push`).
 * Per hook this asserts (where applicable) the five §6.5 properties:
 *
 *  1. FIRES        — stage a glob-matching file → `lefthook run <hook> --command
 *                    <name> --verbose` runs the command (exit 0 on clean input).
 *  2. BLOCKS       — stage a VIOLATING file → `lefthook run … --command <name>`
 *                    (pre-commit / pre-push) or `git commit -m <bad>` (commit-msg)
 *                    exits non-zero (the hook stops the operation).
 *  3. NO-OP-SAFE   — stage a NON-matching file → the hook is SKIPPED, not
 *                    errored: lefthook prints "<name> (skip) …" for THIS job,
 *                    and exits 0, or 1 with exactly the lefthook#1512 line. A
 *                    pre-push hook reads the push set instead, so its row uses
 *                    one unpushed commit carrying the non-matching file, beside
 *                    a control whose unpushed commit touches a matching file
 *                    and must make the job run.
 *  4. STAGE_FIXED  — for the `--fix` hooks (`-format`, `-lint-code`), the
 *                    auto-fixed file is re-staged after the hook runs.
 *  5. COMMIT-MSG   — a non-conventional message fails; a conventional one passes;
 *                    and a non-conventional MERGE message fails, which is the one
 *                    case where lefthook's `{1}` and a bare `$1` diverge (see
 *                    `registerCommitMsgMergeTest`).
 *
 * GLOBLESS HOOKS. Five hooks carry no `glob:` — `secret-scan` and `i18n-check`
 * (pre-commit), `gco-doctor` (pre-push), `commitlint` and `i18n-scope`
 * (commit-msg) — and for all five NO-OP-SAFE is not applicable rather than
 * skipped: there is no "path this hook does not match" to construct.
 * `registerGloblessPreCommitTests` records the exemption in full, including
 * what structure does and does not cover in exchange. The two language gates run
 * FIRES + BLOCKS through real commits instead (`registerLanguageGateTests`).
 *
 * §6.5 explicitly demands the FULL hook suite run on a `create`-built scaffold
 * AND an `add`-built one — D7 drift (`updateLefthook` being the single source of
 * truth) is an add-vs-create-only bug, so a create-only run would miss it. The
 * add-path half is now TRIMMED to one representative hook per block — the
 * exemption, and the residual it leaves, are written out below.
 *
 * ─── THE ADD-PATH TRIM, AND THE RESIDUAL IT LEAVES (a §6.5 exemption) ────────
 *
 * The `create`-built blocks run the full table. The `add`-built full-stack block
 * runs ONE hook (`server-quality`) and the `add`-built mobile block runs one
 * (`app-lint-code`), each through its full applicable dimension set. This is a
 * deliberate reduction of a documented protocol, so it is recorded here with the
 * rigour `devkit/how-to/update-acceptance-suite.md` demands of the §6.4
 * exemptions, not left as a diff nobody can reconstruct.
 *
 * WHAT PAYS FOR IT. `structure-lefthook-globs` compares the create-built and add-built
 * `lefthook.yml` as PARSED DOCUMENTS, deep-equal: every hook block, every
 * command — the glob-less ones included — every key of every command mapping
 * (`root:`, `glob:`, `run:`, `stage_fixed:`), the block-level `parallel:`, and
 * the top-level `glob_matcher:`. It runs the full-stack AND the mobile-only
 * scenario, install-free, inside an 8 s tier. Every add-path divergence that is
 * VISIBLE IN THE YAML is therefore caught there, for all 17 hooks — not only for
 * the one retained here. Before that strengthening the comparison was a
 * glob-string set that skipped glob-less commands entirely, which is why the
 * trim could not have been taken first.
 *
 * WHAT DOES NOT PAY FOR IT: AN IDENTICAL `lefthook.yml` IS NOT AN IDENTICAL
 * TREE. Every hook's `run:` invokes a project script, and add-mode is
 * documented — in this very file — to build parts of that tree differently:
 *
 *  - `packages/openapi/config.yaml` is rendered when the FIRST worker/go
 *    component is added, so a later-added Go component is never enrolled as a
 *    `server.yaml` consumer and a perturbation there reaches NO consumer. See
 *    the `openapi-codegen-check` fixture commentary, which exists because that
 *    asymmetry once made a BLOCKS assertion pass vacuously.
 *  - Fix 14 (`4e09712`): `packages/openapi/dist/server.yaml` was not written in
 *    add-mode. The codegen prime "appeared to succeed" and the breakage only
 *    surfaced ~20 hooks later, in `server-quality > FIRES`. See the prime's
 *    fail-fast commentary in `hookProtocol`'s `beforeAll`.
 *
 * Neither is visible to a YAML comparison, however strengthened. Nor is
 * lefthook's own RUNTIME behaviour on an add-built repo — `stage_fixed`
 * re-staging, gobwas matching under the real binary, git handing `{1}` rather
 * than `$1` to `commit-msg` — all of which are now proved on the create path
 * ONLY. That is the honest residual: the trim buys back ~4 minutes and gives up
 * add-path execution evidence for 16 of 17 hooks.
 *
 * THREE OF THOSE 16 ARE SECURITY GATES, and they are named here rather than
 * left inside "16 of 17" because whoever next audits this suite's coverage for
 * the portfolio secret-scanning work will read exactly this paragraph:
 *
 *  - `secret-scan > BLOCKS` — a real `git commit` carrying the scan-contract §6
 *    credential fixture, blocked by the glob-less pre-commit hook. TWO legs since
 *    gco-devkit#500, and the pair is the coverage: one stages with `git add`, the
 *    other uses `git commit -a`. Those are different code paths inside git — `-a`
 *    builds a temporary index and names it through `GIT_INDEX_FILE` — and the
 *    hook was blind to the second one while every gate here stayed green. Vary
 *    the SHAPE of the commit, not only the payload and the hook. Neither leg can
 *    see the symlinked-cwd cell of that fix; the leg's own comment says why.
 *  - `prevent-commit-to-main > blocks-on-main` / `no-op-on-branch`
 *  - `prevent-push-to-main > blocks-on-main` / `no-op-on-branch`
 *
 * What still covers them on the add path, install-free: `structure-lefthook-globs`
 * deep-equals the WHOLE parsed `lefthook.yml` create-vs-add and names all three
 * in `expectedCommands` for both scenarios, so their `run:` bodies are proven
 * identical across entry points; and the D7 declaration check below runs over
 * the whole `HOOKS` table in BOTH modes, anchored so a commented-out hook fails.
 * All three are unconditional skeleton hooks rather than `updateLefthook`
 * per-component ones, and all three invoke root scripts the add path does not
 * rewrite — which is what makes the YAML evidence load-bearing here rather than
 * merely suggestive. The residual is narrow, but it is a residual: nobody proves
 * an add-built repo's guards block a real commit.
 *
 * WHY `server-quality` IS THE RETAINED HOOK, and not the cheaper `main-lint-code`.
 * Its `run:` is `make quality`, which chains the Go `openapi-codegen-check` —
 * the exact path where the Fix 14 add-mode divergence surfaced. It is the only
 * hook whose execution reaches into the residual above, and it costs 23.5 s
 * against `main-lint-code`'s 13.7 s. `app-lint-code` is retained for mobile: it
 * is the one mobile hook that both BLOCKS (a non-auto-fixable eslint violation)
 * and STAGE_FIXES.
 *
 * WHAT IS STILL ASSERTED FOR EVERY HOOK ON THE ADD PATH. The D7 name check
 * runs unchanged against the WHOLE table in both modes, so an add-built scaffold
 * missing any of the 17 hooks still fails here, not only in the structure tier.
 *
 * DESIGN. The hook table below is data-driven: each entry declares its glob-
 * matching fixture (`matching`), a CLEAN payload (for FIRES + STAGE_FIXED), a
 * VIOLATING payload (for BLOCKS), a NON-matching fixture (for NO-OP-SAFE), plus
 * dimension flags. Each per-hook describe runs ON A SHARED scaffold + git repo
 * (initialized once per mode in the outer beforeAll) and resets the worktree to
 * the baseline commit between hooks — `git reset --hard HEAD && git clean -fd`
 * — so per-hook tests cannot leak state to the next hook's tests. `node_modules`
 * survives (gitignored, `-x` not passed).
 *
 * COST: each entry point installs a full-stack scaffold ONCE and exercises
 * every hook with real `git` + `lefthook` subprocesses — this is the slowest run
 * file, Docker/Go-gated (the Go pre-push hook runs `make quality`).
 */

import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile, rm, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  buildBudgetBreachingMarkup,
  cleanupDir,
  cleanupGitScaffold,
  copyScaffold,
  generateViaAdd,
  generateViaCreate,
  getScenario,
  git,
  gitCommit,
  gitPush,
  gitStage,
  WORK_BRANCH,
  gitSwitchToMain,
  gitSwitchToWorkBranch,
  initGitScaffold,
  isStaged,
  lefthook1512Line,
  lefthookNoOpExitAccepted,
  lefthookRunCommand,
  lefthookSkipVerdict,
  mutations,
  requireCapabilities,
  requireTier,
  runCommand,
  stagedContent,
  stagedPaths,
  Tier,
  withoutCommandEcho,
  writeWorktreeFile,
  type GeneratedScaffold,
  type GenerationMode,
  type GitScaffold,
  withMutatedCopy,
  withUnpushedCommit,
} from '../harness/index.js';
import { pseudoFill } from '../harness/pseudo-fill.js';

const gate = requireTier(Tier.Run);

// §6.8 — the MOBILE hooks (`-format`/`-lint-code`/`-lint-tsc`/`-test-unit` →
// prettier / eslint / tsc / jest-expo) are pure-Node + git; they need NO Docker
// (unlike the full-stack protocol, whose Go `server-quality` pre-push + live-stack
// context motivate the run gate). Gate the mobile protocol on its real
// prerequisites so it runs (non-vacuously) wherever the toolchain exists
// instead of silently skipping on a Docker-less host.
const mobileHookGate = requireCapabilities('node', 'pnpm');

// ─── Pinned Go tool install (shared with run-go-checks) ───────────────────────
//
// `server-quality` runs `make quality`, which invokes `gofmt`, `goimports`,
// `golangci-lint`, `oapi-codegen`. The CI installs these at pinned versions
// (`.github/workflows/gco-go-ci.yml`); a missing tool would silently mask
// the hook as a "could not run" rather than a real BLOCKS. Install on the host
// (idempotent — `go install` is a no-op when the binary is current) and
// prepend `$GOPATH/bin` to `PATH` for the duration of the test process so
// every spawned `lefthook` / `git commit` / `git push` subprocess inherits it.
const GO_TOOLS: readonly string[] = [
  'golang.org/x/tools/cmd/goimports@v0.33.0',
  'github.com/golangci/golangci-lint/cmd/golangci-lint@v1.64.8',
  'github.com/oapi-codegen/oapi-codegen/v2/cmd/oapi-codegen@v2.6.0',
  'github.com/sqlc-dev/sqlc/cmd/sqlc@v1.29.0',
];

function goBin(): string {
  const gopath = execFileSync('go', ['env', 'GOPATH'], {
    encoding: 'utf-8',
  }).trim();
  return path.join(gopath, 'bin');
}

function toolPresent(bin: string): boolean {
  try {
    execFileSync(bin, ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    try {
      execFileSync(bin, ['version'], { stdio: 'ignore' });
      return true;
    } catch {
      return false;
    }
  }
}

async function ensureGoToolsOnPath(): Promise<void> {
  const bin = goBin();
  if (!process.env['PATH']?.includes(bin)) {
    process.env['PATH'] = `${process.env['PATH'] ?? ''}:${bin}`;
  }
  const want: [string, string][] = [
    ['goimports', GO_TOOLS[0]!],
    ['golangci-lint', GO_TOOLS[1]!],
    ['oapi-codegen', GO_TOOLS[2]!],
    ['sqlc', GO_TOOLS[3]!],
  ];
  for (const [name, spec] of want) {
    if (toolPresent(path.join(bin, name))) continue;
    const result = await runCommand('go', ['install', spec], {
      cwd: process.cwd(),
      timeout: 8 * 60_000,
    });
    if (result.exitCode !== 0) {
      throw new Error(
        `go install ${spec} failed (exit ${result.exitCode}):\n${result.output}`,
      );
    }
  }
}

// ─── Hook spec table (§6.5) ──────────────────────────────────────────────────

/** Which §6.5 lefthook section a hook lives in. */
type HookKind = 'pre-commit' | 'pre-push' | 'commit-msg';

/**
 * Declarative description of one lefthook hook's §6.5 acceptance protocol.
 *
 * `matching` files MUST satisfy the hook's `glob:` — both the CLEAN and the
 * VIOLATING payloads target the SAME path so the same hook command runs in
 * both directions. `nonMatching` is a path the glob does NOT match — for the
 * NO-OP-SAFE probe.
 *
 * `dimensions` is the explicit list of §6.5 properties to assert. Hooks without
 * a glob (`gco-doctor`, `commitlint`) cannot be probed for FIRES / NO-OP-SAFE in
 * the per-glob sense — their applicable dimensions are encoded directly.
 */
interface HookSpec {
  readonly name: string;
  readonly kind: HookKind;
  /** Human description for the describe block. */
  readonly description: string;
  /** Fixtures for the staged-files probes. */
  readonly fixture?: {
    readonly matching: string;
    readonly cleanContent: string;
    readonly violatingContent: string;
    readonly nonMatching: string;
    readonly nonMatchingContent: string;
    /**
     * Optional companion files written next to `matching` on the write-paths
     * that stage the probe (FIRES + BLOCKS), keyed by worktree-relative path →
     * file content. Needed when the hook validates the WHOLE project rather
     * than only the staged file: `main-page-weight` runs `pnpm run
     * build`, whose astro OG endpoint enforces a build-time invariant
     * (`assertEveryAstroPageHasMeta`, `src/og/shared/assert-page-meta.ts`) that
     * THROWS for any `src/pages/*.astro` page lacking a co-located
     * `_<page>.meta.ts` sibling. Without the sibling the build short-circuits
     * at the OG-meta gate and the page-weight assertion never runs. The
     * companion files are written to the worktree (the astro build globs the
     * filesystem via `import.meta.glob`), not staged.
     */
    readonly siblings?: Readonly<Record<string, string>>;
  };
  /** Whether `stage_fixed: true` re-stages an auto-fixed payload. */
  readonly stageFixed?: boolean;
  /**
   * Input for the STAGE_FIXED test (will be staged then the hook runs; the
   * test asserts the staged content !== this input after the hook ran).
   * Default: `MISFORMATTED_TS` (prettier-fixable). For non-prettier autofix
   * hooks (e.g., `eslint --fix`), provide an input the hook CAN rewrite.
   */
  readonly stageFixedInput?: string;
  /**
   * Whether the BLOCKS dimension is applicable. Autofix-format hooks
   * (`prettier --write`) cannot BLOCK on a stylistic-only violation because
   * the hook just fixes it and exits 0 — `--write` does not error. For those
   * hooks, the FIRES + STAGE_FIXED dimensions together prove the hook does
   * its job; BLOCKS is not assertable without a parse-error fixture, which
   * is too narrow a use case to model. Default: true (applicable).
   */
  readonly blocks?: boolean;
  /**
   * For STAGE_FIXED: a substring the AUTO-FIXED staged blob MUST contain (proves
   * the fix actually ran, not just that the original is still staged).
   */
  readonly stageFixedSubstring?: string;
  /**
   * For commit-msg hooks: bad / good message pair. Only used when kind is
   * `commit-msg`.
   */
  readonly commitMsg?: {
    readonly bad: string;
    readonly good: string;
    /** A trivially clean staged probe file (path + content) for the commit. */
    readonly probePath: string;
    readonly probeContent: string;
    /**
     * A non-conventional MERGE message. Merges are the one case where the two
     * argument forms diverge, so this drives its own test — see
     * `registerCommitMsgMergeTest`.
     */
    readonly badMerge: string;
  };
  /**
   * For globless pre-push hooks (`gco-doctor`): the hook is presumed to BLOCK
   * a fresh-scaffold push (placeholders unreplaced). FIRES is asserted, not
   * implied: a glob-less pre-push command is still SKIPPED when the push-file
   * set (`git diff HEAD @{push}`, existing files only) is empty — see
   * gco-portfolio#82. NO-OP-SAFE is not applicable.
   */
  readonly globlessPrePush?: boolean;
  /**
   * For globless PRE-COMMIT hooks (`secret-scan`). FIRES and BLOCKS are asserted
   * against a staged file; NO-OP-SAFE is not applicable — see
   * `registerGloblessPreCommitTests` for the exemption in full.
   */
  readonly globlessPreCommit?: boolean;
  /**
   * For the two UNCONDITIONAL branch guards (`prevent-commit-to-main`,
   * `prevent-push-to-main`). Their protocol is not FIRES/BLOCKS against a
   * payload — the guard's subject is the CHECKED-OUT BRANCH, so the two legs
   * are BLOCKS-ON-MAIN and NO-OP-ON-BRANCH, run from the same fixture with
   * nothing but `git switch` between them.
   *
   * `banner` is the guard's own first line. It is asserted on the BLOCKS leg so
   * that an unrelated non-zero exit — a missing `git`, a lefthook schema error,
   * a renamed command — cannot satisfy the assertion. Under dash, the bash
   * `[[ ]]` form of this guard exits **0** and prints nothing, so a bare
   * `exitCode !== 0` check would have passed the guard that shipped broken.
   */
  readonly branchGuard?: {
    readonly hook: 'pre-commit' | 'pre-push';
    readonly banner: string;
  };
  /**
   * For the product's language gates: `check` is `i18n-check` (pre-commit,
   * `gco-i18n check`), `scope` is `i18n-scope` (commit-msg, its scope-shrink
   * class against `origin/main`). Both are glob-less and both legs are real
   * commits — see `registerLanguageGateTests`.
   */
  readonly languageGate?: 'check' | 'scope';
  /**
   * For the `-test-unit` hooks, which run only the tests related to the staged
   * files (gco-devkit#240). FIRES and BLOCKS stage a test file itself, which a
   * whole-suite hook passes just as well, so these fixtures drive two legs that
   * stage a source file instead — see `registerRelatedUnitTests`.
   */
  readonly relatedUnit?: RelatedUnitFixture;
  /**
   * §6.5 anti-vacuity: per-spec substring assertions applied to the BLOCKS
   * test's command output. Pre `68d9211`, the add-mode root `package.json`
   * lacked `openapi:codegen:check`, so pnpm exited 1 with `Command
   * "openapi:codegen:check" not found.` and the BLOCKS assertion (a bare
   * `exitCode !== 0` check) accepted the missing-script error as proof the
   * hook blocked — but the drift path was never executed. Universal
   * negatives (`ERR_PNPM_NO_SCRIPT` / `Command "X" not found.`) are applied
   * automatically; this field encodes per-hook positives (`mustContain`)
   * and additional negatives (`mustNotContain`) so a future regression of
   * the same shape fails loudly instead of vacuously passing.
   */
  readonly blocksOutputAssert?: {
    readonly mustContain?: readonly string[];
    readonly mustNotContain?: readonly string[];
  };
}

/**
 * Clean TS payload that BOTH prettier and eslint accept on the frontend &
 * worker scaffolds (no unused vars, no debugger, formatted).
 */
const CLEAN_TS = 'export const probe = 1;\n';

/**
 * Mis-formatted-but-otherwise-valid TS. Prettier rewrites; eslint passes.
 *   - `export   const  probe   =   1   ;\n` — extra spaces around the `=` and
 *     before `;` violate prettier defaults but are syntactically valid TS.
 */
const MISFORMATTED_TS = 'export   const   probe   =   1  ;\n';

/**
 * Non-auto-fixable eslint violation: an unused local inside an exported function
 * (`no-unused-vars`, error-level, NOT removable by `--fix` because the binding
 * has a real source location the user would have to delete by hand).
 */
const UNUSED_VAR_TS = [
  '// non-fixable no-unused-vars violation — eslint --fix cannot rescue it.',
  'export function probe(): number {',
  '  const t3UnusedLocalProbe = 42;',
  '  return 1;',
  '}',
  '',
].join('\n');

/** Worker variant (same shape — the same eslint config flags it). */
const UNUSED_VAR_WORKER_TS = UNUSED_VAR_TS;

/** A stylelint violation — uppercase property (case-insensitive but flagged). */
const BAD_CSS =
  '/* T3 stylelint negative — duplicate / wrong-case property */\n' +
  '.t3-css-probe { color: #FFF; COLOR: red; }\n';

/**
 * A clean CSS file. Uses `currentcolor` — a keyword in the explicit
 * `ignoreValues` list of `stylelint-declaration-strict-value`
 * (`.stylelintrc.json` line 49) — so the strict-value rule passes
 * without depending on `var(--...)` resolution. The payload deliberately
 * avoids `var(...)` so it doesn't tickle `custom-property-pattern` at
 * all, keeping the fixture decoupled from token-name conventions.
 */
const CLEAN_CSS = '.t3-css-probe { color: currentcolor; }\n';

/**
 * Tsc error — pure type mismatch (TS2322) with no `as` escape hatches.
 * `const x: number = "not a number"` is the canonical tsc error.
 */
const BAD_TSC_TS_PURE = [
  '// Pure tsc TS2322 — string is not assignable to number.',
  'export const t3TscProbe: number = "not a number";',
  '',
].join('\n');

/**
 * Astro page with a frontmatter type error (a `: number` declared as a string
 * literal). `astro check` runs tsc against `.astro` frontmatters.
 */
const BAD_ASTRO_PAGE = [
  '---',
  'const t3AstroProbe: number = "not a number";',
  '---',
  '<html>',
  '  <head>',
  '    <title>run astro probe</title>',
  '  </head>',
  '  <body>',
  `    <p>{t3AstroProbe}</p>`,
  '  </body>',
  '</html>',
  '',
].join('\n');

/** A clean astro page — minimal, no frontmatter type errors. */
const CLEAN_ASTRO_PAGE = [
  '---',
  'const t3AstroProbe = "clean";',
  '---',
  '<html>',
  '  <head>',
  '    <title>run astro probe</title>',
  '  </head>',
  '  <body>',
  `    <p>{t3AstroProbe}</p>`,
  '  </body>',
  '</html>',
  '',
].join('\n');

/**
 * Svelte component with a `<script lang="ts">` type error (a `: number`
 * assigned a string literal). `svelte-check` runs tsc against `.svelte`
 * script blocks, so this is the svelte analogue of `BAD_ASTRO_PAGE` — a pure
 * TS2322 that blocks. Svelte 5 runes only (matches the scaffold's
 * `Counter.svelte` convention — no legacy `export let` / `$:`).
 */
const BAD_SVELTE_COMPONENT = [
  '<script lang="ts">',
  '  // Pure svelte-check TS2322 — string is not assignable to number.',
  '  const t3SvelteProbe: number = "not a number";',
  '</script>',
  '',
  '<p>{t3SvelteProbe}</p>',
  '',
].join('\n');

/** A clean svelte component — Svelte 5 runes, no script type errors. */
const CLEAN_SVELTE_COMPONENT = [
  '<script lang="ts">',
  '  // run lefthook svelte probe — runes only, no type errors.',
  '  let count = $state(0);',
  '  function increment(): void {',
  '    count += 1;',
  '  }',
  '</script>',
  '',
  '<button type="button" onclick={increment}>{count}</button>',
  '',
].join('\n');

/** A failing vitest unit test (passes the related-files match by living in src). */
const FAILING_UNIT_TEST = [
  "import { describe, expect, it } from 'vitest';",
  "describe('T3 lefthook negative', () => {",
  "  it('is a deliberately failing unit test', () => {",
  '    expect(1).toBe(2);',
  '  });',
  '});',
  '',
].join('\n');

/** A passing vitest unit test for FIRES. */
const PASSING_UNIT_TEST = [
  "import { describe, expect, it } from 'vitest';",
  "describe('T3 lefthook positive', () => {",
  "  it('passes trivially', () => {",
  '    expect(1).toBe(1);',
  '  });',
  '});',
  '',
].join('\n');

/**
 * Jest-flavored passing / failing unit tests for the MOBILE hooks. The mobile
 * template runs Jest (`jest-expo` preset) whose `describe`/`it`/`expect` globals
 * are AMBIENT — no `import` (unlike the Vitest scaffolds). Using the Vitest
 * fixtures would fail to resolve `vitest` under Jest and mask the real signal.
 */
const PASSING_UNIT_TEST_JEST = [
  "describe('T3 lefthook positive (mobile)', () => {",
  "  it('passes trivially', () => {",
  '    expect(1).toBe(1);',
  '  });',
  '});',
  '',
].join('\n');

const FAILING_UNIT_TEST_JEST = [
  "describe('T3 lefthook negative (mobile)', () => {",
  "  it('is a deliberately failing unit test', () => {",
  '    expect(1).toBe(2);',
  '  });',
  '});',
  '',
].join('\n');

/** The `relatedUnit` fixtures, as worktree-relative paths and their payloads. */
interface RelatedUnitFixture {
  /** A source file no scaffold test imports. Staged on both legs. */
  readonly source: string;
  /** A failing test that imports `source`. Written to disk, never staged. */
  readonly relatedTest: string;
  readonly relatedTestContent: string;
  /** A failing test that imports nothing. Written to disk, never staged. */
  readonly unrelatedTest: string;
  readonly unrelatedTestContent: string;
}

const RELATED_SOURCE = 'export const relatedProbe = 1;\n';

/** A failing vitest test that imports the co-located `t3-related-probe.ts`. */
const FAILING_RELATED_TEST = [
  "import { describe, expect, it } from 'vitest';",
  "import { relatedProbe } from './t3-related-probe';",
  "describe('T3 lefthook related', () => {",
  "  it('fails whenever the staged probe is related', () => {",
  '    expect(relatedProbe).toBe(2);',
  '  });',
  '});',
  '',
].join('\n');

/** The Jest flavour of `FAILING_RELATED_TEST` (ambient globals). */
const FAILING_RELATED_TEST_JEST = [
  "import { relatedProbe } from './t3-related-probe';",
  "describe('T3 lefthook related (mobile)', () => {",
  "  it('fails whenever the staged probe is related', () => {",
  '    expect(relatedProbe).toBe(2);',
  '  });',
  '});',
  '',
].join('\n');

/** The `relatedUnit` fixture for a component whose sources live under `srcDir`. */
function relatedUnitFixture(srcDir: string, jest: boolean): RelatedUnitFixture {
  return {
    source: `${srcDir}/t3-related-probe.ts`,
    relatedTest: `${srcDir}/t3-related-probe.unit.test.ts`,
    relatedTestContent: jest ? FAILING_RELATED_TEST_JEST : FAILING_RELATED_TEST,
    unrelatedTest: `${srcDir}/t3-unrelated-probe.unit.test.ts`,
    unrelatedTestContent: jest ? FAILING_UNIT_TEST_JEST : FAILING_UNIT_TEST,
  };
}

/**
 * A clean Go file. MUST be a `_test.go` file with a Test* that uses every
 * package-private symbol it defines — golangci-lint's `unused` linter
 * (enabled in `templates/components/go/.golangci.yml.eta`) flags any
 * unreferenced package-level function, so a probe like `func t3GoProbe()`
 * with no caller blocks `make quality`. Naming the fixture `*_test.go`
 * and calling the helper from a real `Test*` function matches the
 * established Go-template precedent (e.g.
 * `templates/components/go/modules/health/facade_test.go.eta`).
 */
const CLEAN_GO = `package health

import "testing"

// run lefthook Go probe — gofmt-clean; uses t3Probe so the unused linter is satisfied.
func TestT3Probe(t *testing.T) {
\tif got := t3Probe(); got != 1 {
\t\tt.Fatalf("t3Probe = %d, want 1", got)
\t}
}

func t3Probe() int {
\treturn 1
}
`;

/**
 * A gofmt-violating Go file (extra spaces, wrong indentation). gofmt rejects.
 * Wrapped in a `Test*` so the file remains a valid `_test.go` (matches the
 * fixture path); the gofmt-level whitespace violation is what BLOCKS.
 */
const BAD_GO = `package health

import "testing"

// gofmt violation — bad indentation / spacing.
func   TestT3BadProbe( t *testing.T )   {
\t\t\t_  =  t
}
`;

/**
 * Drifting `edge.yaml`: an entirely-replacement spec carrying a new `/t3-probe`
 * path. The worker's `openapi:codegen:check` regenerates orval artifacts from
 * the bundled dist/edge.yaml and diffs — any new path adds a new TypeScript
 * symbol, so the diff is non-empty and the hook exits non-zero.
 *
 * Why overwrite (vs. splice into the baseline)?
 *
 *   1. `edge.yaml.eta` ships `paths: {}` inline — no `paths:\n` anchor for a
 *      regex append.
 *   2. `server.yaml`-targeted drift used to be the perturbation, but in
 *      `add`-built scaffolds `packages/openapi/config.yaml` is rendered when
 *      the FIRST worker/go is added: if the worker is added before the go
 *      (which it is in the `full-stack` scenario), the go service is never
 *      enrolled as a `server.yaml` consumer (the codegen pipeline filters
 *      components by `api: !== undefined`). Drifting `server.yaml` then
 *      flows to no consumer, the check reports parity, and the BLOCKS test
 *      fails. `edge.yaml` is consumed by the worker in BOTH modes (the worker
 *      always carries the `api:` block as the first-of-type), so this drift
 *      is detected regardless of how the scaffold was built.
 *
 * Title/version are kept verbatim from the template so the FIRES test's
 * "prepend a comment" path stays a syntactic-only mutation.
 */
const DRIFTED_OPENAPI_EDGE_YAML = `# Edge API spec — run lefthook BLOCKS drift probe (overwritten by the
# acceptance test; baseline is restored on per-hook reset).
#
# The 2xx response carries an inline application/json schema. Earlier
# versions omitted the content block — workers-strict-gen REQUIRES
# application/json content on every 2xx (parseOperations throws
# 'Operation "<id>": 2xx response must have application/json content').
# Without it, the hook's codegen STEP errored before the diff ran, the
# hook exited non-zero on a codegen-side error, and the §6.5 BLOCKS
# assertion passed vacuously (the drift path was never exercised). A
# valid spec lets codegen complete and the diff become the BLOCKER.
openapi: 3.0.3
info:
  title: t3-edge-probe
  version: 0.0.1
paths:
  /t3-probe:
    get:
      operationId: getT3EdgeProbe
      summary: run lefthook negative — drift probe path.
      responses:
        "200":
          description: ok
          content:
            application/json:
              schema:
                type: object
                properties:
                  ok:
                    type: boolean
                required: [ok]
components:
  schemas: {}
`;

/**
 * Oversized Astro page that breaches the page-weight budget (rendered HTML
 * document size). Shares `buildBudgetBreachingMarkup` with
 * `mutateFrontendPerfBudget` so both negatives are sized the same way: against
 * the live `/*` total budget, in the gzip -9 unit the gate actually compares,
 * with the generator measuring its own output. See `perf-budget-breach.ts` for
 * why a repeated paragraph — what this used to emit — breached nothing once the
 * checker moved to transfer size.
 */
function buildPerfBudgetBreachingPage(): string {
  const bloat = buildBudgetBreachingMarkup();
  return [
    '---',
    'const t3PerfProbe = "bloat";',
    '---',
    '<html>',
    '  <head><title>run perf probe</title></head>',
    '  <body>',
    '    <main>',
    `      ${bloat}`,
    '    </main>',
    '  </body>',
    '</html>',
    '',
  ].join('\n');
}

/**
 * The co-located OG-metadata sibling for the `t3-perf-probe.astro` page.
 *
 * Mirrors the scaffold template `templates/components/frontend/src/pages/
 * [locale]/_languages.meta.ts` (an `import type { PageMeta }` then `export const
 * meta = { title, description } satisfies PageMeta`), with fixed strings where
 * the template resolves messages. `assertEveryAstroPageHasMeta` only checks the
 * sibling EXISTS (not its content), but the module is type-checked/built
 * alongside the page, so it satisfies the `PageMeta` shape (each field a
 * `(t) => string`). Written
 * next to the probe page on the FIRES + BLOCKS write-paths (via
 * `fixture.siblings`) so the build's OG-meta gate clears and the
 * page-weight assertion actually runs.
 */
const PERF_PROBE_META_TS = [
  "import type { PageMeta } from '@/utils/og-image-options.ts';",
  '',
  'export const meta = {',
  "  title: () => 'run perf probe',",
  "  description: () =>",
  "    'run lefthook page-weight probe page — co-located OG metadata " +
    "sibling so the astro build OG-meta gate clears and the budget assertion " +
    "runs.',",
  '} satisfies PageMeta;',
  '',
].join('\n');

/**
 * The hook table — one entry PER hook the full-stack scaffold's
 * `lefthook.yml` emits (per `src/scaffold/project-files/lefthook.ts`).
 *
 * Full-stack scenario: 1 frontend (`main`), 1 worker (`api`), 1 go (`server`),
 * 1 d1 (`main`).
 */
const HOOKS: readonly HookSpec[] = [
  // ── frontend `main` pre-commit ─────────────────────────────────────────────
  {
    name: 'main-format',
    kind: 'pre-commit',
    description: 'frontend prettier --write (stage_fixed)',
    stageFixed: true,
    stageFixedSubstring: 'export const probe',
    blocks: false,
    fixture: {
      matching: 'frontend/main/src/t3-format-probe.ts',
      cleanContent: CLEAN_TS,
      violatingContent: MISFORMATTED_TS,
      nonMatching: 'docs/t3-format-noop.md',
      nonMatchingContent: '# t3 format no-op\n',
    },
  },
  {
    name: 'main-lint-code',
    kind: 'pre-commit',
    description: 'frontend eslint --fix (stage_fixed)',
    stageFixed: true,
    stageFixedSubstring: 'export const probe',
    // `prefer-const` (in `js.configs.recommended`) is auto-fixable: eslint
    // --fix rewrites `let` → `const`. MISFORMATTED_TS won't work for lint-
    // code hooks because eslint doesn't fix prettier formatting.
    stageFixedInput: 'export let probe = 1;\n',
    fixture: {
      matching: 'frontend/main/src/t3-lint-probe.ts',
      cleanContent: CLEAN_TS,
      violatingContent: UNUSED_VAR_TS,
      nonMatching: 'docs/t3-lint-noop.md',
      nonMatchingContent: '# t3 lint no-op\n',
    },
  },
  {
    name: 'main-lint-css',
    kind: 'pre-commit',
    description: 'frontend stylelint',
    fixture: {
      matching: 'frontend/main/src/t3-css-probe.css',
      cleanContent: CLEAN_CSS,
      violatingContent: BAD_CSS,
      nonMatching: 'docs/t3-css-noop.md',
      nonMatchingContent: '# t3 css no-op\n',
    },
  },
  {
    name: 'main-lint-tsc',
    kind: 'pre-commit',
    description: 'frontend tsc --noEmit',
    fixture: {
      matching: 'frontend/main/src/t3-tsc-probe.ts',
      cleanContent: CLEAN_TS,
      violatingContent: BAD_TSC_TS_PURE,
      nonMatching: 'docs/t3-tsc-noop.md',
      nonMatchingContent: '# t3 tsc no-op\n',
    },
    // tsc emits `error TS<code>` on every diagnostic; presence proves tsc
    // ran and reported a real type error rather than the hook exiting on a
    // missing binary or config issue.
    blocksOutputAssert: { mustContain: ['error TS'] },
  },
  {
    name: 'main-lint-astro',
    kind: 'pre-commit',
    description: 'frontend astro check',
    fixture: {
      matching: 'frontend/main/src/pages/t3-astro-probe.astro',
      cleanContent: CLEAN_ASTRO_PAGE,
      violatingContent: BAD_ASTRO_PAGE,
      nonMatching: 'docs/t3-astro-noop.md',
      nonMatchingContent: '# t3 astro no-op\n',
    },
  },
  {
    name: 'main-lint-svelte',
    kind: 'pre-commit',
    description: 'frontend svelte-check',
    fixture: {
      // Glob is `frontend/main/src/*.svelte` (gobwas — `*` crosses `/`), so a
      // probe co-located with the scaffold's `Counter.svelte` under
      // `modules/counter/components/` matches. svelte-check scans the whole
      // component, so a clean probe passes and a TS2322 probe blocks.
      matching:
        'frontend/main/src/modules/counter/components/T3SvelteProbe.svelte',
      cleanContent: CLEAN_SVELTE_COMPONENT,
      violatingContent: BAD_SVELTE_COMPONENT,
      nonMatching: 'docs/t3-svelte-noop.md',
      nonMatchingContent: '# t3 svelte no-op\n',
    },
  },
  {
    name: 'main-test-unit',
    kind: 'pre-commit',
    description: 'frontend vitest (related)',
    fixture: {
      // A staged test file is related to itself, so the related run picks it
      // up. Use the `.unit.test.ts` naming so the runner collects it.
      matching: 'frontend/main/src/t3-unit-probe.unit.test.ts',
      cleanContent: PASSING_UNIT_TEST,
      violatingContent: FAILING_UNIT_TEST,
      nonMatching: 'docs/t3-unit-noop.md',
      nonMatchingContent: '# t3 unit no-op\n',
    },
    relatedUnit: relatedUnitFixture('frontend/main/src', false),
    // Vitest prints `FAIL <path>` on every failing test file; presence
    // proves vitest actually ran a test that failed (rather than the runner
    // failing to spawn).
    blocksOutputAssert: { mustContain: ['FAIL'] },
  },
  // ── worker `api` pre-commit ────────────────────────────────────────────────
  {
    name: 'api-format',
    kind: 'pre-commit',
    description: 'worker prettier --write (stage_fixed)',
    stageFixed: true,
    stageFixedSubstring: 'export const probe',
    blocks: false,
    fixture: {
      matching: 'edge/workers/api/src/t3-format-probe.ts',
      cleanContent: CLEAN_TS,
      violatingContent: MISFORMATTED_TS,
      nonMatching: 'docs/t3-worker-format-noop.md',
      nonMatchingContent: '# t3 worker format no-op\n',
    },
  },
  {
    name: 'api-lint-code',
    kind: 'pre-commit',
    description: 'worker eslint --fix (stage_fixed)',
    stageFixed: true,
    stageFixedSubstring: 'export const probe',
    // `prefer-const` (in `js.configs.recommended`) is auto-fixable: eslint
    // --fix rewrites `let` → `const`. MISFORMATTED_TS won't work for lint-
    // code hooks because eslint doesn't fix prettier formatting.
    stageFixedInput: 'export let probe = 1;\n',
    fixture: {
      matching: 'edge/workers/api/src/t3-lint-probe.ts',
      cleanContent: CLEAN_TS,
      violatingContent: UNUSED_VAR_WORKER_TS,
      nonMatching: 'docs/t3-worker-lint-noop.md',
      nonMatchingContent: '# t3 worker lint no-op\n',
    },
  },
  {
    name: 'api-lint-tsc',
    kind: 'pre-commit',
    description: 'worker tsc --noEmit',
    fixture: {
      matching: 'edge/workers/api/src/t3-tsc-probe.ts',
      cleanContent: CLEAN_TS,
      violatingContent: BAD_TSC_TS_PURE,
      nonMatching: 'docs/t3-worker-tsc-noop.md',
      nonMatchingContent: '# t3 worker tsc no-op\n',
    },
    blocksOutputAssert: { mustContain: ['error TS'] },
  },
  {
    name: 'api-test-unit',
    kind: 'pre-commit',
    description: 'worker vitest (related)',
    fixture: {
      // The worker scaffold's test runner picks `**/*.unit.test.ts`. We put the
      // file under `src/` so the glob (`edge/workers/api/src/*.ts`) matches.
      matching: 'edge/workers/api/src/t3-unit-probe.unit.test.ts',
      cleanContent: PASSING_UNIT_TEST,
      violatingContent: FAILING_UNIT_TEST,
      nonMatching: 'docs/t3-worker-unit-noop.md',
      nonMatchingContent: '# t3 worker unit no-op\n',
    },
    relatedUnit: relatedUnitFixture('edge/workers/api/src', false),
    blocksOutputAssert: { mustContain: ['FAIL'] },
  },
  // ── Project-wide pre-commit ────────────────────────────────────────────────
  {
    name: 'openapi-codegen-check',
    kind: 'pre-commit',
    description: 'openapi codegen drift (project-wide)',
    fixture: {
      // The hook's glob is `packages/openapi/{config,server,edge,common}.yaml`.
      // We mutate `edge.yaml` (NOT `server.yaml`) because the worker is the
      // only spec consumer that is enrolled in `packages/openapi/config.yaml`
      // in BOTH create-built AND add-built scaffolds: in add-mode the config
      // is rendered when the FIRST worker/go is added, and the `full-stack`
      // scenario adds the worker first, so the later-added go component is
      // never written into config.yaml as a `server.yaml` consumer. The
      // codegen pipeline (`pnpm openapi:codegen:check`) filters components by
      // `api: !== undefined`, so a `server.yaml` perturbation in add-mode
      // flows to NO consumer and the check passes vacuously. `edge.yaml` is
      // owned by the worker in both modes — perturbing it produces orval
      // drift, the check exits non-zero, and the BLOCKS dimension is
      // exercised for real.
      matching: 'packages/openapi/edge.yaml',
      // Clean = the spec as-emitted, untouched (re-write file as-is after read).
      // We can't know the exact baseline content here, so we use a marker: the
      // FIRES test re-stages the unchanged file (no drift). To do that safely
      // we read the baseline at runtime — see the per-hook impl.
      cleanContent: '',
      violatingContent: DRIFTED_OPENAPI_EDGE_YAML,
      nonMatching: 'docs/t3-openapi-noop.md',
      nonMatchingContent: '# t3 openapi no-op\n',
    },
    // The worker-side `generate-check.mjs` emits "generated Workers OpenAPI
    // artifacts are out of date" on drift (templates/components/worker/
    // scripts/generate-check.mjs:84). The `edge.yaml` fixture is the worker-
    // owned drift carrier — see the fixture commentary above — so the worker
    // check is the one that fires. The "out of date" substring is shared
    // with the Go Makefile's drift message (templates/components/go/
    // Makefile.eta:33) — either source satisfies the assertion.
    blocksOutputAssert: { mustContain: ['out of date'] },
  },
  // ── go `server` pre-push ───────────────────────────────────────────────────
  {
    name: 'server-quality',
    kind: 'pre-push',
    description: 'go make quality',
    fixture: {
      // Glob is `server/server/*.go` — one `*`, matching any depth including the
      // package root, and `_test.go` too (gco-devkit#485). We add a new
      // `_test.go` under `modules/health/` so `CLEAN_GO`'s helper is exercised
      // by its co-located `Test*`, keeping the `unused` linter satisfied.
      matching: 'server/server/modules/health/t3_probe_test.go',
      cleanContent: CLEAN_GO,
      violatingContent: BAD_GO,
      nonMatching: 'docs/t3-go-noop.md',
      nonMatchingContent: '# t3 go no-op\n',
    },
    // `make: ***` is GNU make's error-prefix on any failing recipe (e.g.
    // `make: *** [Makefile:N: quality] Error 1`). It proves make actually
    // ran the recipe and a sub-tool exited non-zero — distinguishes a real
    // gofmt/golangci-lint violation from `make: command not found` or a
    // missing Makefile target.
    blocksOutputAssert: { mustContain: ['make: ***'] },
  },
  // ── frontend pre-push: page weight budgets ────────────────────────────────
  {
    name: 'main-page-weight',
    kind: 'pre-push',
    description: 'frontend page weight budgets',
    fixture: {
      matching: 'frontend/main/src/pages/t3-perf-probe.astro',
      cleanContent: CLEAN_ASTRO_PAGE,
      violatingContent: buildPerfBudgetBreachingPage(),
      nonMatching: 'docs/t3-perf-noop.md',
      nonMatchingContent: '# t3 perf no-op\n',
      // The hook runs `pnpm run build`; the astro OG endpoint's build-time
      // `assertEveryAstroPageHasMeta` invariant throws for any `src/pages`
      // `.astro` page without a co-located `_<page>.meta.ts` sibling. Ship the
      // sibling so the build clears the OG-meta gate and reaches the
      // `pnpm performance:page-weight` assertion this hook exists to test.
      siblings: {
        'frontend/main/src/pages/_t3-perf-probe.meta.ts': PERF_PROBE_META_TS,
      },
    },
  },
  // ── branch guards (unconditional, from the static skeleton) ───────────────
  {
    name: 'prevent-commit-to-main',
    kind: 'pre-commit',
    description: 'refuses a commit made directly on main',
    branchGuard: {
      hook: 'pre-commit',
      banner: 'prevent-commit-to-main: refusing to commit directly on main',
    },
  },
  {
    name: 'prevent-push-to-main',
    kind: 'pre-push',
    description: 'refuses a push made while on main',
    branchGuard: {
      hook: 'pre-push',
      banner: 'prevent-push-to-main: refusing to push while on main',
    },
  },
  // ── globless pre-commit: secret-scan ───────────────────────────────────────
  {
    name: 'secret-scan',
    kind: 'pre-commit',
    description: 'gitleaks staged-diff scan (globless)',
    globlessPreCommit: true,
  },
  // ── globless pre-push: gco-doctor ──────────────────────────────────────────
  {
    name: 'gco-doctor',
    kind: 'pre-push',
    description: 'gco-doctor placeholder readiness (globless)',
    globlessPrePush: true,
  },
  // ── commit-msg: commitlint ─────────────────────────────────────────────────
  {
    name: 'commitlint',
    kind: 'commit-msg',
    description: 'conventional commit format',
    commitMsg: {
      bad: 'this is not conventional at all',
      good: 'docs: add a t3 commitlint probe file',
      probePath: 'docs/t3-commitlint-probe.md',
      probeContent: '# t3 commitlint probe\n',
      badMerge: 'merging the t3 branch, which is not conventional at all',
    },
  },
  // ── the product's language gates (unconditional, from the static skeleton) ─
  {
    name: 'i18n-check',
    kind: 'pre-commit',
    description: 'gco-i18n check over the product catalogs (globless)',
    languageGate: 'check',
  },
  {
    name: 'i18n-scope',
    kind: 'commit-msg',
    description: 'gco-i18n scope shrink against origin/main (globless)',
    languageGate: 'scope',
  },
];

/**
 * The 4 mobile pre-commit hooks (`src/scaffold/project-files/lefthook.ts` —
 * `buildMobileHooks`) for the `mobile-only` scenario's single instance (`app`).
 * Glob is `mobile/app/*.{ts,tsx}` — one `*`, which under `glob_matcher: gobwas`
 * matches any depth INCLUDING the facet root (gco-devkit#485);
 * `-format`/`-lint-code` are
 * the two `stage_fixed: true` autofix hooks, `-lint-tsc` runs the
 * whole-project `pnpm lint:tsc`, and `-test-unit` the tests related to the
 * staged files. The project-wide `gco-doctor`
 * (pre-push) + `commitlint` (commit-msg) hooks are already covered by the
 * full-stack `HOOKS` table above; here we exercise only the mobile-specific set.
 */
const MOBILE_HOOKS: readonly HookSpec[] = [
  {
    name: 'app-format',
    kind: 'pre-commit',
    description: 'mobile prettier --write (stage_fixed)',
    stageFixed: true,
    stageFixedSubstring: 'export const probe',
    blocks: false,
    fixture: {
      matching: 'mobile/app/src/t3-format-probe.ts',
      cleanContent: CLEAN_TS,
      violatingContent: MISFORMATTED_TS,
      nonMatching: 'docs/t3-mobile-format-noop.md',
      nonMatchingContent: '# t3 mobile format no-op\n',
    },
  },
  {
    name: 'app-lint-code',
    kind: 'pre-commit',
    description: 'mobile eslint --fix (stage_fixed)',
    stageFixed: true,
    stageFixedSubstring: 'export const probe',
    // `prefer-const` is auto-fixable: eslint --fix rewrites `let` → `const`.
    // MISFORMATTED_TS won't work for lint-code hooks (eslint doesn't fix
    // prettier formatting).
    stageFixedInput: 'export let probe = 1;\n',
    fixture: {
      matching: 'mobile/app/src/t3-lint-probe.ts',
      cleanContent: CLEAN_TS,
      violatingContent: UNUSED_VAR_TS,
      nonMatching: 'docs/t3-mobile-lint-noop.md',
      nonMatchingContent: '# t3 mobile lint no-op\n',
    },
  },
  {
    name: 'app-lint-tsc',
    kind: 'pre-commit',
    description: 'mobile tsc --noEmit',
    fixture: {
      matching: 'mobile/app/src/t3-tsc-probe.ts',
      cleanContent: CLEAN_TS,
      violatingContent: BAD_TSC_TS_PURE,
      nonMatching: 'docs/t3-mobile-tsc-noop.md',
      nonMatchingContent: '# t3 mobile tsc no-op\n',
    },
    blocksOutputAssert: { mustContain: ['error TS'] },
  },
  {
    name: 'app-test-unit',
    kind: 'pre-commit',
    description: 'mobile jest (related)',
    fixture: {
      // Jest's related run includes a staged test file itself; a failing one
      // blocks. The glob (`mobile/app/*.{ts,tsx}`) matches under `tests/` —
      // gobwas `*` crosses separators.
      matching: 'mobile/app/tests/t3-unit-probe.unit.test.ts',
      cleanContent: PASSING_UNIT_TEST_JEST,
      violatingContent: FAILING_UNIT_TEST_JEST,
      nonMatching: 'docs/t3-mobile-unit-noop.md',
      nonMatchingContent: '# t3 mobile unit no-op\n',
    },
    relatedUnit: relatedUnitFixture('mobile/app/src', true),
    // Jest prints `FAIL <path>` for every failing test file — presence proves
    // Jest actually ran a test that failed (not a runner spawn error).
    blocksOutputAssert: { mustContain: ['FAIL'] },
  },
];

// ─── The add-path trim (see the header exemption) ────────────────────────────

/** The one full-stack hook the `add` entry point still executes. */
const ADD_PATH_HOOK = 'server-quality';
/** The one mobile hook the `add` entry point still executes. */
const ADD_PATH_MOBILE_HOOK = 'app-lint-code';

/**
 * The hook specs one entry point runs: the whole table on `create`, exactly the
 * named survivor on `add`.
 *
 * The count is asserted rather than assumed. A filter that matches nothing —
 * a renamed hook, a typo in the constant — would register ZERO tests for the
 * add block and the file would go green having stopped testing the add path
 * altogether. That is precisely the vacuous-pass shape this suite exists to
 * catch, so it throws at collection instead.
 */
function hooksFor(
  table: readonly HookSpec[],
  mode: GenerationMode,
  survivor: string,
): readonly HookSpec[] {
  if (mode === 'create') return table;
  const kept = table.filter((h) => h.name === survivor);
  if (kept.length !== 1) {
    throw new Error(
      `add-path trim: expected exactly 1 hook named "${survivor}" in the ` +
        `table, found ${kept.length} — the add block would run ${kept.length} ` +
        `hooks and still report green`,
    );
  }
  return kept;
}

/**
 * The §6.5 dimensions a hook spec is expected to cover. Drives the test count
 * sanity-check (final assertion in the outer describe).
 *
 * - pre-commit / pre-push with a glob: FIRES + BLOCKS + NO-OP-SAFE
 *   (+ STAGE_FIXED when `stageFixed`; + the NO-OP-SAFE control for pre-push)
 * - pre-push globless (gco-doctor): FIRES + BLOCKS (NO-OP-SAFE is N/A)
 * - pre-commit globless (secret-scan): FIRES + BLOCKS (NO-OP-SAFE is N/A)
 * - branch guards: BLOCKS-ON-MAIN + NO-OP-ON-BRANCH (the branch IS the subject)
 * - commit-msg (commitlint): COMMIT-MSG (bad fail / good pass / bad MERGE — 3)
 * - language gates: i18n-check CLEAN-PASSES + BLOCKS; i18n-scope BLOCKS +
 *   TRAILER-PASSES
 * - `-test-unit` hooks additionally: RELATED-BLOCKS + UNRELATED-PASSES
 */
function dimensionsFor(spec: HookSpec): readonly string[] {
  if (spec.languageGate === 'check') return ['clean-passes', 'blocks'];
  if (spec.languageGate === 'scope') return ['blocks', 'trailer-passes'];
  if (spec.kind === 'commit-msg') {
    return ['commit-msg-bad', 'commit-msg-good', 'commit-msg-bad-merge'];
  }
  if (spec.branchGuard) return ['blocks-on-main', 'no-op-on-branch'];
  if (spec.globlessPrePush) return ['fires', 'blocks'];
  if (spec.globlessPreCommit) return ['fires', 'blocks'];
  const dims = ['fires', 'blocks', 'no-op-safe'];
  if (spec.kind === 'pre-push') dims.push('no-op-safe-control');
  if (spec.stageFixed) dims.push('stage_fixed');
  if (spec.relatedUnit) dims.push('related-blocks', 'unrelated-passes');
  return dims;
}

// ─── Lefthook execution helpers ──────────────────────────────────────────────

/**
 * `lefthook run <hook> --command <name> --verbose --force` — the FIRES /
 * BLOCKS workhorse. `--force` overrides lefthook's skip rules:
 *
 *  - pre-commit: with a glob-matching staged file, `--force` is a no-op (the
 *    command runs either way) — included for symmetry.
 *  - pre-push: lefthook's file source is the push set (`git diff HEAD @{push}`),
 *    or every file in HEAD when the branch has no upstream. `--force` runs the
 *    command whatever that set holds, exit code unchanged.
 *
 * The command's OWN exit code is what we assert — `--force` does not mask a
 * real failure, it only bypasses lefthook's pre-execution gating.
 *
 * Distinct from `lefthookRunCommand` (no --force) which we use for NO-OP-SAFE.
 */
async function lefthookRunForced(
  worktree: string,
  hook: HookKind,
  command: string,
  timeout = 8 * 60_000,
): Promise<Awaited<ReturnType<typeof runCommand>>> {
  return runCommand(
    'pnpm',
    [
      'exec',
      'lefthook',
      'run',
      hook,
      '--command',
      command,
      '--verbose',
      '--force',
    ],
    { cwd: worktree, timeout },
  );
}

// ─── Scaffold install ────────────────────────────────────────────────────────

/**
 * Install a scaffold copy (run needs a runnable scaffold for the hooks).
 *
 * No `excludeNodeModules`: this file's scaffolds come from `generateViaCreate` /
 * `generateViaAdd`, which call `createProject({ install: false })` and then only
 * `runLockfileOnly` — so the tree has NO `node_modules` to exclude. The flag
 * filtered a directory that does not exist, and its only effect was to force the
 * copy down to the `copy` method (a filtered copy cannot use `clonefile(2)`),
 * which made this file print `clonefile=0, reflink=0, copy=4` and read as a
 * method-selection failure. The frozen install below is what makes the copy runnable.
 */
async function installCopy(source: string, label: string): Promise<string> {
  const copy = await copyScaffold(source, { label });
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

// ─── Per-hook reset ──────────────────────────────────────────────────────────

/**
 * Reset the worktree to the baseline commit between hooks. `git reset --hard
 * HEAD` discards staged AND working-tree changes; `git clean -fd` removes any
 * NEW untracked files (probe files we wrote). `-x` is NOT passed so the
 * gitignored `node_modules` survives — re-installing per hook would tank
 * runtime.
 *
 * Throws on failure: a worktree we cannot reset is a harness-state corruption,
 * and silently soldiering on would make every later hook test meaningless.
 */
async function resetWorktree(worktree: string): Promise<void> {
  const reset = await git(worktree, ['reset', '--hard', 'HEAD']);
  if (reset.exitCode !== 0) {
    throw new Error(
      `per-hook reset failed: git reset --hard HEAD (exit ${reset.exitCode}):\n${reset.output}`,
    );
  }
  const clean = await git(worktree, ['clean', '-fd']);
  if (clean.exitCode !== 0) {
    throw new Error(
      `per-hook reset failed: git clean -fd (exit ${clean.exitCode}):\n${clean.output}`,
    );
  }
  // Delete anything origin received in a prior pre-push test. This comment has
  // been here since the file was written, describing a cleanup THAT WAS NEVER
  // IMPLEMENTED — there was no code under it. It matters now: a pre-push BLOCKS
  // leg that finds origin already up to date gets "Everything up-to-date" and
  // exit 0 from git WITHOUT the pre-push hook ever firing, which reads exactly
  // like a guard that failed to block.
  //
  // Done against the bare repo directly, never `git push --delete`: a delete
  // push runs the pre-push hook, which is the thing under test.
  const remote = await git(worktree, ['remote', 'get-url', 'origin']);
  if (remote.exitCode === 0) {
    const bare = remote.stdout.trim();
    const refs = await git(bare, [
      'for-each-ref',
      '--format=%(refname)',
      'refs/heads',
    ]);
    for (const ref of refs.stdout.split('\n').map((r) => r.trim())) {
      if (ref) await git(bare, ['update-ref', '-d', ref]);
    }
  }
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
      // Ensure pinned Go tools are on PATH BEFORE we spawn lefthook for the Go
      // pre-push hook — otherwise `make quality` fails with "command not found"
      // and we'd mistake a missing-tool error for a real hook BLOCK.
      await ensureGoToolsOnPath();
      const scenario = getScenario('full-stack');
      scaffold =
        mode === 'create'
          ? await generateViaCreate(scenario, { generateLockfile: true })
          : await generateViaAdd(scenario, { generateLockfile: true });
      worktree = await installCopy(scaffold.projectDir, `lefthook-${mode}`);

      // Prime openapi codegen so `openapi-codegen-check` (pre-commit) and the
      // `make quality` chain that calls it (`server-quality` pre-push) see
      // populated generated artifacts — without this, `client.ts` is missing
      // for the cross-component caller→called pair, and every row that RUNS
      // the command fails because `make quality` short-circuits on codegen
      // drift: FIRES (under `--force`) for both hooks, and `server-quality`'s
      // NO-OP-SAFE control, whose unpushed commit touches a `.go` file. `ensureGoToolsOnPath`
      // already added `oapi-codegen`/`sqlc` to `process.env.PATH` for spawned
      // children. Mirrors `run-ci-execution.acceptance.test.ts:170-188`.
      // Each step's exit code is checked individually: the Fix 14 (commit
      // 4e09712) symptom — `packages/openapi/dist/server.yaml` not written
      // in add-mode — manifested as a silent failure of the per-Go `make
      // openapi-codegen` step. The prime appeared to succeed; the real
      // breakage only surfaced ~20 hooks later in `server-quality > FIRES`.
      // Fail-fast at the prime points the diagnosis at the right step.
      const rootCodegen = await runCommand(
        'pnpm',
        ['run', 'openapi:codegen'],
        { cwd: worktree, timeout: 12 * 60_000 },
      );
      if (rootCodegen.exitCode !== 0) {
        throw new Error(
          `lefthook prime failed: root pnpm openapi:codegen ` +
            `(exit ${rootCodegen.exitCode}):\n${rootCodegen.output}`,
        );
      }
      for (const comp of scaffold.scenario.components) {
        if (comp.type === 'go') {
          const goCodegen = await runCommand('make', ['openapi-codegen'], {
            cwd: path.join(worktree, 'server', comp.name),
            timeout: 6 * 60_000,
          });
          if (goCodegen.exitCode !== 0) {
            throw new Error(
              `lefthook prime failed: make openapi-codegen for ` +
                `go/${comp.name} (exit ${goCodegen.exitCode}):\n` +
                goCodegen.output,
            );
          }
        } else if (comp.type === 'worker') {
          const workerCodegen = await runCommand(
            'pnpm',
            ['run', 'openapi:codegen'],
            {
              cwd: path.join(worktree, 'edge', 'workers', comp.name),
              timeout: 6 * 60_000,
            },
          );
          if (workerCodegen.exitCode !== 0) {
            throw new Error(
              `lefthook prime failed: pnpm openapi:codegen for ` +
                `worker/${comp.name} (exit ${workerCodegen.exitCode}):\n` +
                workerCodegen.output,
            );
          }
        }
      }

      // The pseudo-filled fixture, inside the baseline commit: a tree short of a
      // translation would have `i18n-check` refuse every commit below for that
      // reason instead of for the payload under test. A fresh scaffold ships its
      // languages translated (PD-138), so the run verifies that and writes nothing.
      const fill = await pseudoFill(worktree, path.dirname(worktree));
      console.log(`[run-lefthook] ${mode} pseudo-filled: ${fill.calls} fake calls, ${fill.written} catalogs written`);
      gitRepo = await initGitScaffold(worktree);
    }, 30 * 60_000);

    afterAll(async () => {
      if (gitRepo) await cleanupGitScaffold(gitRepo);
      if (scaffold) await cleanupDir(scaffold.scenarioDir);
    });

    // ── D7 — the create/add hook set is identical (drift guard) ─────────────
    it.skipIf(gate.skip)(
      'lefthook.yml hook set is non-empty (D7 — updateLefthook ran)',
      async () => {
        const lefthook = await readFile(
          path.join(scaffold.projectDir, 'lefthook.yml'),
          'utf-8',
        );
        // Every full-stack scaffold (create OR add) must carry the
        // per-component + project-wide hooks `updateLefthook` appends — D7
        // drift would leave an add-built scaffold short. Deliberately the WHOLE
        // table in both modes, NOT `hooksFor(...)`: after the add-path trim this
        // is the only place in the run tier where an add-built scaffold is checked for the
        // hooks it no longer executes.
        //
        // The declaration must be UNCOMMENTED. A substring check on `name:`
        // is satisfied by `#    prevent-commit-to-main:`, and that is not a
        // hypothetical shape: it is precisely how both branch guards sat
        // disabled in gco-iam's lefthook.yml for the repo's whole life, while
        // reading at a glance as though they were configured. So the assertion
        // is anchored to a line whose first non-space character is the hook
        // name itself.
        const expected = HOOKS.map((h) => h.name);
        for (const hook of expected) {
          const declared = new RegExp(`^[ \\t]*${hook}:[ \\t]*$`, 'm').test(
            lefthook,
          );
          expect(
            declared,
            `${mode}-built lefthook.yml has no UNCOMMENTED declaration of hook "${hook}" (D7 drift, or the hook is commented out)`,
          ).toBe(true);
        }
      },
    );

    // ── Per-hook nested describes ──────────────────────────────────────────
    // `create` runs the whole table; `add` runs the one retained hook (header).
    for (const spec of hooksFor(HOOKS, mode, ADD_PATH_HOOK)) {
      describe(`hook ${spec.name} — ${spec.description}`, () => {
        // Reset between EVERY test in this hook's describe so any leaked state
        // (an unstaged probe file, an in-flight `origin` push) does not bleed
        // into the next dimension's assertion.
        beforeEach(async () => {
          if (gate.skip) return;
          await resetWorktree(worktree);
        });

        if (spec.languageGate) {
          registerLanguageGateTests(() => worktree, spec, spec.languageGate);
        } else if (spec.kind === 'commit-msg' && spec.commitMsg) {
          registerCommitMsgTests(() => worktree, spec, spec.commitMsg);
          registerCommitMsgMergeTest(() => worktree, spec, spec.commitMsg);
        } else if (spec.branchGuard) {
          registerBranchGuardTests(() => worktree, spec, spec.branchGuard);
        } else if (spec.globlessPrePush) {
          registerGloblessPrePushTests(() => worktree, spec);
        } else if (spec.globlessPreCommit) {
          registerGloblessPreCommitTests(() => worktree, spec);
        } else if (spec.fixture) {
          registerGlobbedHookTests(
            () => worktree,
            () => scaffold.projectDir,
            spec,
            spec.fixture,
          );
          if (spec.relatedUnit) {
            registerRelatedUnitTests(() => worktree, spec, spec.relatedUnit);
          }
        } else {
          // A spec matching NO branch registered ZERO tests while still counting
          // toward `totalDimensions` below — so the meta-assertion could not see
          // it and the suite reported the same green with the hook unexercised.
          // That is step 7.9's own named hazard, one level up: the registrar is
          // itself a gate, and a gate that silently does nothing is the defect
          // class this suite exists to catch. Throw at COLLECTION time so the
          // failure is loud and cannot be mistaken for a passing file.
          throw new Error(
            `run-lefthook: HookSpec "${spec.name}" (kind ${spec.kind}) matches no ` +
              `registrar — it declares none of commitMsg / branchGuard / ` +
              `globlessPrePush / globlessPreCommit / languageGate / fixture, so it would ` +
              `register ZERO tests while still counting toward totalDimensions. ` +
              `Give it a protocol, or add a registrar for its shape.`,
          );
        }
      });
    }

    // ── Sanity-check: total test count >= sum(dimensions) ──────────────────
    // The constant lives in the test name so any drift in the table size is
    // visible in the test ID alone.
    //
    // CREATE ONLY. This reads the module-level `HOOKS` table, not what the mode
    // registered, and interpolates its counts into the TEST NAME — so on the
    // trimmed add block it would keep printing "40 assertions across 17 hooks"
    // for a block running one. Deleted there rather than made mode-aware: a
    // mode-aware version would assert `1 >= 1`, which is the trim restating
    // itself. The table is a single module-level constant, so asserting its
    // shape once per file is all the guard is worth.
    //
    // The floors are PINNED TO THE MEASURED TABLE — 21 hooks / 67 dimensions
    // since the two related-tests legs joined the two `-test-unit` hooks
    // (gco-devkit#240; 63 before them, 59 before the language gates), read off the
    // table, not off the merge (57 until the two pre-push NO-OP-SAFE controls
    // joined, gco-devkit#557). `origin/main` carried
    // `>= 16` / `>= 44` against the same 19/57 table, and `dimensionsFor`
    // returns 2 per branch-guard spec, so deleting BOTH branch guards gave
    // 17/53 and stayed green: the floors could not detect the loss they exist
    // for. Raised rather than deleted because the failure they DO catch — a
    // hook or a dimension quietly dropped from the table — has no other cover:
    // `run-scenario-matrix` compares the scaffolder's EMITTED hooks against the
    // skeleton list, not against `HOOKS`, and `structure-lefthook-globs`'s
    // `expectedCommands` check reports absent commands, never extra ones.
    // Additions do not redden these (correctly — the interpolated test name is
    // the mechanism for those, and a `>=` keeps a new hook from failing a
    // guard about losses).
    if (mode === 'create') {
      const totalDimensions = HOOKS.reduce(
        (acc, h) => acc + dimensionsFor(h).length,
        0,
      );
      it.skipIf(gate.skip)(
        `dimensions table covers ${String(totalDimensions)} §6.5 assertions across ${String(HOOKS.length)} hooks`,
        () => {
          // This is a meta-assertion — the per-hook tests above ARE those
          // assertions. We re-state the count here so a careless table edit
          // (removing a hook, forgetting `stageFixed`) shows up as a test-name
          // diff, not a silently-shrunk suite.
          expect(HOOKS.length).toBeGreaterThanOrEqual(21);
          expect(totalDimensions).toBeGreaterThanOrEqual(67);
        },
      );
    }
  });
}

// ─── Dimension test registrars (§6.5) ────────────────────────────────────────

/**
 * Write a fixture's optional companion files (`fixture.siblings`) to the
 * worktree. Used on the write-paths that stage the probe (FIRES + BLOCKS) so a
 * hook whose command validates the WHOLE project — not just the staged file —
 * sees the extra files it needs. The lone consumer today is
 * `main-page-weight`, whose `pnpm run build` fails the astro OG-meta
 * invariant unless the probe page ships its `_<page>.meta.ts` sibling. A no-op
 * for every fixture that declares no siblings.
 */
async function writeFixtureSiblings(
  worktree: string,
  fixture: NonNullable<HookSpec['fixture']>,
): Promise<void> {
  for (const [relPath, content] of Object.entries(fixture.siblings ?? {})) {
    await writeWorktreeFile(worktree, relPath, content);
  }
}

/** The head and tail of lefthook's output, for a NO-OP-SAFE failure message. */
function noOpOutputExcerpt(output: string): string {
  if (output.length <= 3000) return output;
  return `${output.slice(0, 1500)}\n… [${String(output.length - 3000)} chars elided] …\n${output.slice(-1500)}`;
}

/**
 * NO-OP-SAFE: lefthook printed the glob skip line for THIS job, and exited 0 —
 * or 1 with exactly the #1512 line for this job and hook. Anything else fails
 * with the output's head and tail.
 */
function expectNoOpSkip(
  result: { readonly exitCode: number; readonly output: string },
  spec: HookSpec,
): void {
  const verdict = lefthookSkipVerdict(result.output, spec.name);
  expect(
    verdict.skipped,
    `${spec.name} must SKIP when nothing in scope matches its glob — no ` +
      `"${spec.name} (skip) …" line (exit ${String(result.exitCode)}):\n` +
      noOpOutputExcerpt(result.output),
  ).toBe(true);
  expect(
    lefthookNoOpExitAccepted(result.exitCode, result.output, spec.name, spec.kind),
    `${spec.name} skipped, but exited ${String(result.exitCode)} with something ` +
      `other than exactly ${JSON.stringify(lefthook1512Line(spec.name, spec.kind))}:\n` +
      noOpOutputExcerpt(result.output),
  ).toBe(true);
}

/**
 * Globbed pre-commit / pre-push hooks: FIRES, BLOCKS, NO-OP-SAFE, optionally
 * STAGE_FIXED. All tests use the SAME `matching` and `nonMatching` paths so the
 * baseline reset (between tests) is the only state-restoring step.
 */
function registerGlobbedHookTests(
  getWorktree: () => string,
  getProjectDir: () => string,
  spec: HookSpec,
  fixture: NonNullable<HookSpec['fixture']>,
  // Capability gate for THESE tests. Defaults to the module `gate` (Tier.Run) so
  // the full-stack protocol is unchanged; the mobile protocol passes its
  // pure-Node `mobileHookGate` so its hooks run on a Docker-less host.
  hookGate: { readonly skip: boolean } = gate,
): void {
  // ── (1) FIRES ─────────────────────────────────────────────────────────────
  // `--force` overrides lefthook's "no glob-matching files in scope" skip so
  // pre-push hooks (whose file source is commits-being-pushed, not staged
  // files) execute deterministically against the worktree. The CLEAN payload
  // is written to the matching path; the command must exit 0 AND its name
  // must appear in `--verbose` output (proving lefthook actually invoked it,
  // not that it skipped to a trivial success).
  it.skipIf(hookGate.skip)(
    'FIRES on a matching staged file (clean payload)',
    async () => {
      const worktree = getWorktree();
      // For openapi-codegen-check the "clean" payload prepends a YAML COMMENT
      // to the baseline spec — a `#` line is not consumed by code generation,
      // so regeneration produces zero drift.
      let content: string;
      if (spec.name === 'openapi-codegen-check') {
        const baseline = await readFile(
          path.join(getProjectDir(), fixture.matching),
          'utf-8',
        );
        content = `# run lefthook FIRES probe — benign spec comment.\n${baseline}`;
      } else {
        content = fixture.cleanContent;
      }
      await writeWorktreeFile(worktree, fixture.matching, content);
      // Some hooks (e.g. `main-page-weight`) build the whole project;
      // ship any declared companion files so the build's OG-meta gate clears.
      await writeFixtureSiblings(worktree, fixture);
      await gitStage(worktree, [fixture.matching]);

      // `--force` lets pre-push hooks run without a "files being pushed" diff
      // (origin/main does not yet exist in our scaffold). For pre-commit
      // `--force` is a no-op when a glob-matching file is staged. Either way
      // the command runs, and we assert its exit code + name in output.
      const result = await lefthookRunForced(worktree, spec.kind, spec.name);
      expect(
        result.output.includes(spec.name),
        `${spec.name} did not appear in lefthook output:\n${result.output.slice(-1500)}`,
      ).toBe(true);
      expect(
        result.exitCode,
        `clean staged file should not have BLOCKED ${spec.name}:\n${result.output.slice(-2000)}`,
      ).toBe(0);
      // A related run exits 0 whatever it collects, so for the `-test-unit`
      // hooks two passed files — the staged probe and the architecture test —
      // are the proof that the probe ran.
      if (spec.relatedUnit) {
        expect(
          collectedTestFiles(result.output),
          `${spec.name} should run the staged probe and the architecture test:\n${result.output.slice(-2000)}`,
        ).toEqual({ passed: 2, total: 2 });
      }
    },
    12 * 60_000,
  );

  // ── (2) BLOCKS ───────────────────────────────────────────────────────────
  // `--force` again — we are asserting the COMMAND's exit code (non-zero on a
  // real violation), not lefthook's gating. Using `--force` means we attribute
  // the failure unambiguously to THIS hook (a real `git commit` would also run
  // every sibling pre-commit hook in parallel and could fail for a different
  // reason).
  if (spec.blocks !== false) {
    it.skipIf(hookGate.skip)(
      'BLOCKS on a violating staged file',
      async () => {
        const worktree = getWorktree();
        // For openapi-codegen-check `violatingContent` is a complete spec
        // replacement (see DRIFTED_OPENAPI_EDGE_YAML and the fixture
        // commentary on why edge.yaml is the drift carrier). Earlier versions
        // spliced an extra path into the baseline via a `paths:\n` regex; that
        // (a) doesn't anchor against `edge.yaml`'s inline `paths: {}` and
        // (b) targeted `server.yaml`, which add-mode does not enroll as a
        // codegen consumer — so the perturbation was a no-op and the check
        // PASSED. Overwriting `edge.yaml` gives the worker (always enrolled
        // in both modes) something to drift against.
        const content = fixture.violatingContent;
        await writeWorktreeFile(worktree, fixture.matching, content);
        // Same companion-file concern as FIRES: for whole-project hooks the
        // build must clear its OG-meta gate to reach the real violation.
        await writeFixtureSiblings(worktree, fixture);
        await gitStage(worktree, [fixture.matching]);

        const result = await lefthookRunForced(
          worktree,
          spec.kind,
          spec.name,
          14 * 60_000,
        );
        expect(
          result.exitCode,
          `${spec.name} should have BLOCKED on a violating staged file:\n${result.output.slice(-2000)}`,
        ).not.toBe(0);

        // §6.5 anti-vacuity: a bare `exitCode !== 0` accepts the
        // missing-script shape (`ERR_PNPM_NO_SCRIPT` / `Command "X" not
        // found.`) — exactly how pre-`68d9211` the `openapi-codegen-check`
        // BLOCKS test passed without ever executing the drift-detection
        // path. Reject those markers UNIVERSALLY (every hook) and apply
        // per-spec positives where the failing tool has a distinctive
        // signature.
        const universalNegatives = [
          'ERR_PNPM_NO_SCRIPT',
          'Command "',
          '" not found.',
        ];
        const extraNegatives = spec.blocksOutputAssert?.mustNotContain ?? [];
        for (const needle of [...universalNegatives, ...extraNegatives]) {
          expect(
            result.output,
            `${spec.name} BLOCKS output must NOT contain ` +
              `${JSON.stringify(needle)} — that is a missing-tool / ` +
              `missing-script exit, not a real command failure:\n` +
              result.output.slice(-1500),
          ).not.toContain(needle);
        }
        for (const needle of spec.blocksOutputAssert?.mustContain ?? []) {
          expect(
            result.output,
            `${spec.name} BLOCKS output must contain ` +
              `${JSON.stringify(needle)} to prove the underlying tool ` +
              `actually ran and failed:\n` +
              result.output.slice(-1500),
          ).toContain(needle);
        }
      },
      16 * 60_000,
    );
  }

  // ── (3) NO-OP-SAFE ───────────────────────────────────────────────────────
  // The exit code cannot answer "did it skip": lefthook ≤2.1.12 exits 0 on a
  // skip AND on a misspelt `--command`, and 2.1.14 exits 1 on a skip
  // (evilmartians/lefthook#1512). So the row reads the skip line for THIS job,
  // and accepts exit 1 only with exactly the #1512 line naming this job and
  // hook (gco-devkit#557).
  //
  // A pre-push job reads the push set, not the index. With no upstream,
  // lefthook falls back to every file in HEAD and the job RUNS — so a staged
  // non-matching file proves nothing for pre-push. Those rows build the push
  // set with `withUnpushedCommit` instead: one unpushed commit carrying only
  // the non-matching file.
  if (spec.kind === 'pre-push') {
    it.skipIf(hookGate.skip)(
      'NO-OP-SAFE skips when no file in the push set matches the glob',
      async () => {
        const worktree = getWorktree();
        const result = await withUnpushedCommit(
          worktree,
          { [fixture.nonMatching]: fixture.nonMatchingContent },
          () => lefthookRunCommand(worktree, spec.kind, spec.name),
        );
        expectNoOpSkip(result, spec);
      },
      8 * 60_000,
    );

    // The control for the row above: the same fixture shape, with the one
    // unpushed commit touching a MATCHING file, must make the job RUN — no
    // `--force`. Without it the skip above could be lefthook skipping every
    // push, and the row would read the same.
    it.skipIf(hookGate.skip)(
      'NO-OP-SAFE control — an unpushed commit touching a matching file runs the job',
      async () => {
        const worktree = getWorktree();
        // Siblings ride the same commit: `main-page-weight` builds the whole
        // project, and its OG-meta gate needs the probe page's meta file.
        const result = await withUnpushedCommit(
          worktree,
          {
            ...(fixture.siblings ?? {}),
            [fixture.matching]: fixture.cleanContent,
          },
          () =>
            lefthookRunCommand(worktree, spec.kind, spec.name, 12 * 60_000),
        );
        expect(
          lefthookReportedPass(result.output, spec.name),
          `${spec.name} must RUN when an unpushed commit touches a matching ` +
            `file (exit ${String(result.exitCode)}):\n` +
            noOpOutputExcerpt(result.output),
        ).toBe(true);
        expect(
          result.exitCode,
          `${spec.name} ran on a clean payload and must pass:\n` +
            noOpOutputExcerpt(result.output),
        ).toBe(0);
      },
      14 * 60_000,
    );
  } else {
    it.skipIf(hookGate.skip)(
      'NO-OP-SAFE skips when no staged file matches the glob',
      async () => {
        const worktree = getWorktree();
        await writeWorktreeFile(
          worktree,
          fixture.nonMatching,
          fixture.nonMatchingContent,
        );
        // An EMPTY staged set skips every globbed job with the same line a
        // non-matching file does, so a failed `git add` (a gitignored path
        // exits 1 and stages nothing) would read as a pass. Read the staged set
        // back before the run, as `withUnpushedCommit` does for the push set.
        const stage = await gitStage(worktree, [fixture.nonMatching]);
        expect(
          stage.exitCode,
          `git add ${fixture.nonMatching} failed — the row would probe an empty staged set:\n${stage.output}`,
        ).toBe(0);
        expect(
          await stagedPaths(worktree),
          `the staged set must be exactly the non-matching file before ${spec.name} runs`,
        ).toEqual([fixture.nonMatching]);

        const result = await lefthookRunCommand(
          worktree,
          spec.kind,
          spec.name,
        );
        expectNoOpSkip(result, spec);
      },
      8 * 60_000,
    );
  }

  // ── (4) STAGE_FIXED ──────────────────────────────────────────────────────
  if (spec.stageFixed) {
    it.skipIf(hookGate.skip)(
      'STAGE_FIXED re-stages the auto-fixed payload',
      async () => {
        const worktree = getWorktree();
        // The input must be content the hook's --fix can rewrite. Default is
        // MISFORMATTED_TS (prettier-fixable); per-hook overrides handle
        // eslint --fix (NOT a prettier-aware fixer).
        const input = spec.stageFixedInput ?? MISFORMATTED_TS;
        await writeWorktreeFile(worktree, fixture.matching, input);
        await gitStage(worktree, [fixture.matching]);

        const result = await lefthookRunCommand(
          worktree,
          spec.kind,
          spec.name,
        );
        expect(
          result.exitCode,
          `${spec.name} (stage_fixed) should not have BLOCKED a clean-but-fixable file:\n${result.output.slice(-1500)}`,
        ).toBe(0);
        expect(await isStaged(worktree, fixture.matching)).toBe(true);

        const staged = await stagedContent(worktree, fixture.matching);
        expect(
          staged,
          `stage_fixed must re-stage the AUTO-FIXED content, not the original`,
        ).not.toBe(input);
        if (spec.stageFixedSubstring) {
          expect(
            staged.includes(spec.stageFixedSubstring),
            `auto-fixed staged blob should contain "${spec.stageFixedSubstring}":\n${staged.slice(0, 500)}`,
          ).toBe(true);
        }
      },
      10 * 60_000,
    );
  }
}

/**
 * Whether the runner reported `file` as failed on its own result line: vitest's
 * `FAIL <path>`, Jest's `FAIL <project> <path>`. A bare file-name check proves
 * nothing here, because lefthook's `--verbose` echoes `git status` and pnpm
 * echoes the script, and between them they name every probe.
 */
function runnerReportedFailure(output: string, file: string): boolean {
  const name = file.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`FAIL[^\\n]*${name}`).test(output);
}

/**
 * The test files the runner collected, from its summary line: vitest's
 * `Test Files  2 passed (2)`, Jest's `Test Suites: 2 passed, 2 total`. vitest's
 * non-TTY reporter prints no per-file pass line, so the count is the evidence
 * of WHICH tests ran. `undefined` when no summary was printed (nothing collected).
 */
function collectedTestFiles(output: string): { passed: number; total: number } | undefined {
  const vitest = /Test Files\s+(\d+) passed \((\d+)\)/.exec(output);
  const jest = /Test Suites:\s+(\d+) passed, (\d+) total/.exec(output);
  const match = vitest ?? jest;
  return match ? { passed: Number(match[1]), total: Number(match[2]) } : undefined;
}

/**
 * RELATED-BLOCKS + UNRELATED-PASSES for the `-test-unit` hooks (gco-devkit#240).
 *
 * Each leg stages a SOURCE file and leaves a failing test untracked on disk, so
 * only the runner's import graph decides the outcome:
 *
 *  - RELATED-BLOCKS: the failing test imports the staged file, so the related
 *    run collects it and the hook blocks. A hook that ran no tests at all would
 *    pass here.
 *  - UNRELATED-PASSES: the failing test imports nothing, and no test imports the
 *    staged file, so the hook passes, having run the architecture test the
 *    script names. The old whole-suite hook fails this leg on the unrelated test,
 *    and a script that lost the architecture test fails it on the file count.
 *
 * lefthook hides only the unstaged edits of partially staged files, so the
 * untracked tests stay on disk where the runner looks for them.
 */
function registerRelatedUnitTests(
  getWorktree: () => string,
  spec: HookSpec,
  related: RelatedUnitFixture,
  hookGate: { readonly skip: boolean } = gate,
): void {
  it.skipIf(hookGate.skip)(
    'RELATED-BLOCKS when a failing test imports the staged file',
    async () => {
      const worktree = getWorktree();
      await writeWorktreeFile(worktree, related.source, RELATED_SOURCE);
      await writeWorktreeFile(worktree, related.relatedTest, related.relatedTestContent);
      await gitStage(worktree, [related.source]);

      const result = await lefthookRunForced(worktree, spec.kind, spec.name);
      expect(
        result.exitCode,
        `${spec.name} should have run the failing test that imports the staged file:\n${result.output.slice(-2000)}`,
      ).not.toBe(0);
      for (const needle of ['ERR_PNPM_NO_SCRIPT', 'Command "', '" not found.']) {
        expect(result.output).not.toContain(needle);
      }
      expect(
        runnerReportedFailure(result.output, path.basename(related.relatedTest)),
        `${spec.name} blocked, but not on the related test:\n${result.output.slice(-2000)}`,
      ).toBe(true);
    },
    12 * 60_000,
  );

  it.skipIf(hookGate.skip)(
    'UNRELATED-PASSES when no test imports the staged file',
    async () => {
      const worktree = getWorktree();
      await writeWorktreeFile(worktree, related.source, RELATED_SOURCE);
      await writeWorktreeFile(worktree, related.unrelatedTest, related.unrelatedTestContent);
      await gitStage(worktree, [related.source]);

      const result = await lefthookRunForced(worktree, spec.kind, spec.name);
      expect(
        result.exitCode,
        `${spec.name} should not run a test unrelated to the staged file:\n${result.output.slice(-2000)}`,
      ).toBe(0);
      // Exactly one file, and it passed: the architecture test the script names.
      // Zero means the script lost it; more means the unrelated test ran too.
      expect(
        collectedTestFiles(result.output),
        `${spec.name} should run the architecture test and nothing else:\n${result.output.slice(-2000)}`,
      ).toEqual({ passed: 1, total: 1 });
    },
    12 * 60_000,
  );
}

/**
 * Globless pre-push hook (`gco-doctor`). No glob does NOT mean it always
 * fires: a glob-less pre-push command is still skipped when the push-file set
 * (`git diff HEAD @{push}`, existing files only) is empty — see
 * gco-portfolio#82. NO-OP-SAFE doesn't apply.
 *
 *  - FIRES: a `lefthook run pre-push --command gco-doctor --verbose` mentions
 *    the hook in its output (proving lefthook tried to execute it).
 *  - BLOCKS: a real `git push` to the bare origin from a fresh scaffold MUST
 *    fail — `gco-doctor` exits non-zero on un-replaced placeholders (§8).
 */
function registerGloblessPrePushTests(
  getWorktree: () => string,
  spec: HookSpec,
): void {
  it.skipIf(gate.skip)(
    'FIRES — lefthook invokes the hook on a push that adds files (no glob; still skipped on an empty push-file set)',
    async () => {
      const worktree = getWorktree();
      // `gco-doctor` exits non-zero on a fresh scaffold (un-replaced
      // placeholders, by design — §8). We DO NOT assert exit code here; FIRES
      // proves only that lefthook tried to RUN the command. The companion
      // BLOCKS test below asserts the actual non-zero behavior end-to-end via
      // `git push`.
      const result = await lefthookRunForced(
        worktree,
        'pre-push',
        spec.name,
        12 * 60_000,
      );
      expect(
        result.output.includes(spec.name),
        `${spec.name} did not appear in lefthook output:\n${result.output.slice(-1500)}`,
      ).toBe(true);
    },
    14 * 60_000,
  );

  it.skipIf(gate.skip)(
    'BLOCKS — git push fails on a fresh scaffold (placeholders unreplaced)',
    async () => {
      const worktree = getWorktree();
      // A trivially-clean staged change so push has SOMETHING to send (an empty
      // push triggers no pre-push hook in some configurations).
      await writeWorktreeFile(
        worktree,
        'docs/t3-gco-doctor-probe.md',
        '# t3 gco-doctor probe\n',
      );
      await gitStage(worktree, ['docs/t3-gco-doctor-probe.md']);
      const commit = await gitCommit(
        worktree,
        'docs: add a t3 gco-doctor probe',
        12 * 60_000,
      );
      // The commit ITSELF may fail (other pre-commit hooks); skip the assertion
      // if so — we only care about the push direction here.
      if (commit.exitCode !== 0) {
        // The clean staged file is docs-only — no per-component pre-commit hook
        // should fire. If something else still failed, surface it loudly so a
        // template change does not silently hide this dimension.
        throw new Error(
          `pre-condition failed: docs-only commit must land cleanly for the ` +
            `pre-push BLOCKS assertion to be meaningful (exit ${commit.exitCode}):\n` +
            commit.output.slice(-1500),
        );
      }
      const push = await gitPush(worktree, 12 * 60_000);
      expect(
        push.exitCode,
        `${spec.name} should have BLOCKED git push on a fresh scaffold:\n${push.output.slice(-2000)}`,
      ).not.toBe(0);
      expect(
        push.output.includes(spec.name) ||
          push.output.toLowerCase().includes('gco-doctor') ||
          push.output.toLowerCase().includes('doctor'),
        `BLOCKED push should mention "${spec.name}" in its output:\n${push.output.slice(-2000)}`,
      ).toBe(true);
    },
    16 * 60_000,
  );
}

/**
 * Globless PRE-COMMIT hook (`secret-scan` → `pnpm scan:secrets:staged`).
 *
 * §6.5 NO-OP-SAFE EXEMPTION — the THIRD of its kind, after `gco-doctor` and
 * `commitlint`, and recorded here with the rigour
 * `devkit/how-to/update-acceptance-suite.md` demands rather than skipped. Counted
 * separately from the four exemptions that how-to lists (`performance:lighthouse`,
 * `osv-scan`, `gco-doctor`, `expo-doctor`): those excuse a §6.4 NEGATIVE NEGATIVE,
 * which this hook has — a real staged credential, asserted red. What is exempted
 * here is only the §6.5 NO-OP-SAFE dimension, and only because the hook is
 * deliberately globless. Verified against the emitted `lefthook.yml`: `secret-scan`,
 * `gco-doctor` and `commitlint` are the only three globless commands a scaffold
 * ships, in every shape from root-only to full-multi-stack.
 *
 * NO-OP-SAFE asks: with a staged file the hook's `glob:` does NOT match, does the
 * hook SKIP rather than error? That question is unaskable here, because the hook
 * deliberately has no `glob:` — and the absence is the control, not an oversight.
 * A credential can land in any file, so any path filter would let the leaking
 * commit through untouched; there is no "non-matching path" to construct, and a
 * fixture claiming to be one would be asserting something the hook does not
 * promise. The same reasoning already exempts the two other globless hooks
 * (`gco-doctor`, `commitlint`), whose `dimensionsFor` entries say so.
 *
 * The exemption has a cost, and where that cost is paid changed on 2026-07-28.
 * It used to be paid nowhere: `collectGlobHooks` in `structure-lefthook-globs` skipped
 * glob-less commands outright (it filtered on `typeof glob === 'string' &&
 * glob.length > 0`), so structure never saw this hook at all and FIRES + BLOCKS below
 * were its ONLY coverage. The structure tier now compares the whole PARSED `lefthook.yml`
 * create-vs-add, unfiltered, so this hook's presence, its `run:` and any other
 * key it carries ARE covered there — for both entry points. What structure still cannot
 * cover is whether the hook DOES anything, and that is what BLOCKS below is for:
 * it stages a real randomised credential and requires the hook to stop the
 * commit. Do not read the structure comparison as a substitute for it.
 *
 *  - FIRES: a clean staged file → the command runs and exits 0.
 *  - BLOCKS: a staged file carrying the scan-contract.md §6 fixture → non-zero,
 *    and demonstrably because gitleaks DETECTED it (not because the script's
 *    fail-closed pre-flight aborted, which is the opposite failure and exits
 *    non-zero too).
 */
/**
 * §6.5 for the two UNCONDITIONAL branch guards.
 *
 * Their subject is the checked-out branch, not a payload, so the protocol is a
 * pair run from the SAME fixture with nothing but `git switch` between the legs:
 *
 *  - BLOCKS-ON-MAIN  — on `main`, the guard exits non-zero AND prints its own
 *    banner. The banner assertion is the anti-vacuity half and it is not
 *    decorative: the bash `[[ ]]` form of this guard exits **0** under dash
 *    (Ubuntu's `/bin/sh`, i.e. every CI runner) while printing `[[: not found`,
 *    so a bare `exitCode !== 0` check accepts a guard that guards nothing. Any
 *    other non-zero exit — missing `git`, a lefthook schema error, a renamed
 *    command — also fails to produce the banner.
 *  - NO-OP-ON-BRANCH — back on `WORK_BRANCH`, the same invocation exits 0. This
 *    is what proves the guard is scoped to `main` rather than blocking all work,
 *    which is the other way this guard can be wrong.
 *
 * The fixture is deliberately given NO escape hatch — no env override, no
 * harness-only exemption. A guard the harness can switch off is a guard the
 * harness never tests.
 */
/**
 * Did the guard actually EMIT its banner, as opposed to lefthook merely echoing
 * the command body that contains it?
 *
 * `withoutCommandEcho` is not enough here and using it was a real defect: it
 * strips only `pnpm run`'s `$ ` prefix (`harness/run.ts`), while lefthook echoes
 * a multi-line command with a `│` gutter. Measured with lefthook 2.1.10, the two
 * occurrences are distinguishable by POSITION IN THE LINE, not by content:
 *
 *   line 19  `│    echo "prevent-commit-to-main: refusing to commit ..."`  <- echo
 *   line 28  `prevent-commit-to-main: refusing to commit ...`              <- emitted
 *
 * The echo is present on EVERY branch, so a substring check reported the banner
 * on a feature branch where the guard correctly stayed silent. That made the
 * NO-OP leg unsatisfiable and — worse — made the BLOCKS leg's anti-vacuity
 * assertion pass on the echo alone, leaving `exitCode !== 0` as its only real
 * content: exactly the hole this assertion was added to close.
 *
 * Anchoring to the start of a line separates them: the echoed line begins with
 * lefthook's `│` gutter, which is not whitespace, so it cannot match.
 */
function bannerEmitted(output: string, banner: string): boolean {
  const escaped = banner.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`^[ \\t]*${escaped}`, 'm').test(output);
}

/**
 * Did lefthook report THIS command as the one that failed?
 *
 * A real `git push` runs EVERY pre-push hook, and the scaffold's other one —
 * `gco-doctor` — fails by design on a fresh scaffold (un-replaced placeholders).
 * So the aggregate exit code of a real push says nothing about the branch guard:
 * measured, a push from a feature branch exits 1 with the guard reporting
 * `✔️ prevent-push-to-main` and `gco-doctor` reporting the block.
 *
 * That is the attribution the old `lefthook run --command <name>` form bought by
 * running one command in isolation, and moving to the real git path would have
 * lost it. lefthook's per-command verdict line gives it back without giving up
 * the git-wiring proof, and without weakening `gco-doctor`'s fixture to suit
 * this test — which would trade a real gate for a green one.
 *
 * These markers are lefthook's UI, not a contract, and they are ALREADY
 * path-dependent within one version: measured on 2.1.10, the real git-hook path
 * prints `🥊 <name>` for a failure while `lefthook run --command` prints
 * `✗ <name>`. So the assumption can break without a version bump — a change of
 * invocation path is enough.
 *
 * That is why both legs assert POSITIVELY: BLOCKS requires the block marker,
 * NO-OP requires the pass marker. An assertion whose passing condition is the
 * ABSENCE of a string is silently satisfied when the string's shape changes,
 * which is the same family as the `withoutCommandEcho` defect this protocol was
 * already bitten by. Asserted positively, a marker change turns both legs red
 * and says so, instead of quietly costing the NO-OP leg half its evidence.
 */
function lefthookReportedBlock(output: string, command: string): boolean {
  return lefthookMarker(output, command, '\\u{1F94A}|\\u2717|\\u274C');
}

function lefthookReportedPass(output: string, command: string): boolean {
  return lefthookMarker(output, command, '\\u2714\\uFE0F?|\\u2713');
}

function lefthookMarker(
  output: string,
  command: string,
  markers: string,
): boolean {
  const escaped = command.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:${markers})\\s*${escaped}\\b`, 'u').test(output);
}

function registerBranchGuardTests(
  getWorktree: () => string,
  spec: HookSpec,
  guard: NonNullable<HookSpec['branchGuard']>,
): void {
  const PROBE = `docs/t3-${spec.name}-probe.md`;

  it.skipIf(gate.skip)(
    'BLOCKS on main, with its own banner in the output',
    async () => {
      const worktree = getWorktree();
      await mustSwitch(gitSwitchToMain(worktree), 'main');
      try {
        await writeWorktreeFile(worktree, PROBE, `# ${spec.name} probe\n`);
        await gitStage(worktree, [PROBE]);

        // A REAL `git commit` / `git push`, never `lefthook run`. `lefthook run`
        // proves the command exits non-zero WHEN INVOKED; it says nothing about
        // whether git invokes it. Measured: delete `.git/hooks/pre-commit` and
        // the forced-run assertions still pass while a real commit on `main`
        // LANDS — both guard tests green over a guard that stops nothing. Only
        // the commit path proves the hook is wired into git, which is the same
        // reason `registerGloblessPreCommitTests` uses it.
        const before = (
          await git(worktree, ['rev-parse', 'HEAD'])
        ).stdout.trim();

        const attempt =
          guard.hook === 'pre-commit'
            ? await gitCommit(worktree, `docs: ${spec.name} probe`)
            : await gitPush(worktree);

        expect(
          attempt.exitCode,
          `${spec.name} did not block a real ${guard.hook === 'pre-commit' ? 'commit' : 'push'} on main:\n${attempt.output.slice(-2000)}`,
        ).not.toBe(0);

        // Anti-vacuity: the guard's OWN words, EMITTED — see `bannerEmitted`.
        expect(
          bannerEmitted(attempt.output, guard.banner),
          `${spec.name} exited non-zero WITHOUT emitting its banner, so something other than the guard failed:\n${attempt.output.slice(-2000)}`,
        ).toBe(true);

        // …and lefthook attributes the block to THIS command, not a sibling.
        expect(
          lefthookReportedBlock(attempt.output, spec.name),
          `the ${guard.hook} was blocked, but lefthook did not attribute it to ${spec.name}:\n${attempt.output.slice(-2000)}`,
        ).toBe(true);

        // And the thing it exists to prevent did not happen.
        if (guard.hook === 'pre-commit') {
          const after = (
            await git(worktree, ['rev-parse', 'HEAD'])
          ).stdout.trim();
          expect(
            after,
            `${spec.name} reported a block but the commit LANDED on main`,
          ).toBe(before);
        }
      } finally {
        await git(worktree, ['reset', '--hard', 'HEAD']);
        await mustSwitch(gitSwitchToWorkBranch(worktree), WORK_BRANCH);
      }
    },
  );

  it.skipIf(gate.skip)(
    'is a NO-OP on an ordinary feature branch',
    async () => {
      const worktree = getWorktree();
      await writeWorktreeFile(worktree, PROBE, `# ${spec.name} probe\n`);
      await gitStage(worktree, [PROBE]);

      // Also the real path, so this leg is a genuine differential against the
      // BLOCKS leg: same payload, same wiring, ONLY the branch differs.
      const before = (await git(worktree, ['rev-parse', 'HEAD'])).stdout.trim();
      const attempt =
        guard.hook === 'pre-commit'
          ? await gitCommit(worktree, `docs: ${spec.name} probe`)
          : await gitPush(worktree);

      // The guard did not object — asserted on the guard itself, twice over: it
      // emitted no refusal, and lefthook did not report it as a blocker.
      expect(
        bannerEmitted(attempt.output, guard.banner),
        `${spec.name} emitted its refusal banner on ${WORK_BRANCH}:\n${attempt.output.slice(-1500)}`,
      ).toBe(false);
      expect(
        lefthookReportedBlock(attempt.output, spec.name),
        `lefthook reported ${spec.name} as blocking on ${WORK_BRANCH}, but it must only ever block on main:\n${attempt.output.slice(-2000)}`,
      ).toBe(false);
      // Positively, so a changed marker fails LOUDLY instead of silently
      // satisfying the negative assertion above — see `lefthookMarker`.
      expect(
        lefthookReportedPass(attempt.output, spec.name),
        `lefthook did not report ${spec.name} as PASSING on ${WORK_BRANCH}; if its output markers changed, this leg has lost an assertion rather than gained a pass:\n${attempt.output.slice(-2000)}`,
      ).toBe(true);

      // The aggregate exit code is only meaningful for pre-commit. A real push
      // runs `gco-doctor` too, which fails by design on a fresh scaffold, so
      // asserting exit 0 here would fail for a reason that has nothing to do
      // with this guard.
      if (guard.hook === 'pre-commit') {
        expect(
          attempt.exitCode,
          `${spec.name} blocked a commit on ${WORK_BRANCH}:\n${attempt.output.slice(-2000)}`,
        ).toBe(0);
      }

      // The work actually landed — an exit 0 from a hook that never ran would
      // otherwise satisfy the leg just as well.
      if (guard.hook === 'pre-commit') {
        const after = (await git(worktree, ['rev-parse', 'HEAD'])).stdout.trim();
        expect(
          after,
          `the commit did not land on ${WORK_BRANCH}, so this leg proved nothing`,
        ).not.toBe(before);
        // Drop it again: `resetWorktree` resets to HEAD, not to a baseline, so
        // a landed commit would otherwise accumulate into every later dimension.
        await git(worktree, ['reset', '--hard', before]);
      } else {
        // And the push was a real one. "Everything up-to-date" is exit 0 with
        // the hook never firing — the same false green the BLOCKS leg guards.
        expect(
          /Everything up-to-date/i.test(attempt.output),
          `the push was a no-op, so the pre-push hook never fired and this leg proved nothing:\n${attempt.output.slice(-1000)}`,
        ).toBe(false);
      }
    },
  );
}

/** Fail loudly if a `git switch` the protocol depends on did not take. */
async function mustSwitch(
  op: Promise<{ exitCode: number | null; output: string }>,
  expected: string,
): Promise<void> {
  const res = await op;
  if (res.exitCode !== 0) {
    throw new Error(
      `git switch to ${expected} failed — the branch-guard protocol cannot run:\n${res.output.slice(-1000)}`,
    );
  }
}

function registerGloblessPreCommitTests(
  getWorktree: () => string,
  spec: HookSpec,
): void {
  const PROBE = 'docs/t3-secret-scan-probe.txt';

  it.skipIf(gate.skip)(
    'FIRES on a clean staged file (no glob; still skipped on an empty staged set)',
    async () => {
      const worktree = getWorktree();
      await writeWorktreeFile(
        worktree,
        PROBE,
        '# t3 secret-scan probe — carries no credential.\n',
      );
      await gitStage(worktree, [PROBE]);

      const result = await lefthookRunForced(worktree, 'pre-commit', spec.name);
      expect(
        result.output.includes(spec.name),
        `${spec.name} did not appear in lefthook output:\n${result.output.slice(-1500)}`,
      ).toBe(true);
      expect(
        result.exitCode,
        `a clean staged file should not have BLOCKED ${spec.name}:\n${result.output.slice(-2000)}`,
      ).toBe(0);

      // §6.4 NO-OP PROOF, and note WHICH assertion carries which half — the two are
      // easy to conflate, and `no leaks found` alone carries neither.
      //
      // `no leaks found` is ALSO the false-pass signature scan-contract.md opens
      // with: an unmounted worktree prints `scanned ~0 bytes` + `no leaks found` and
      // exits 0. So this line does not exclude a vacuous scan. What excludes it is
      // the EXIT CODE, and only because of what now precedes the scan: exit 0 means
      // the container proved it sees the staged state git handed the hook (HEAD's
      // oid and the index entries, hashed on the host and compared in the container
      // under a bounded retry), and that gitleaks printed no git read error. The
      // `git rev-parse --git-dir` pre-flight alone never excluded it: Docker
      // Desktop's file share can serve a just-replaced `.git/index` as a stale,
      // unopenable inode, and gitleaks then scanned an empty index, printed
      // `no leaks found` and exited 0 with the pre-flight passing (gco-devkit#570).
      // This assertion adds that the script then produced a verdict at all,
      // excluding a hook lefthook merely SCHEDULED — one whose script was renamed
      // away, or whose container never started, satisfies exit 0 plus the name.
      //
      // Against the ECHO-STRIPPED output, for the same reason the BLOCKS leg below
      // strips it: `pnpm run` prints the script before running it, and this script's
      // body contains its own strings, so a raw match proves nothing.
      const emitted = withoutCommandEcho(result.output);
      expect(
        emitted,
        `${spec.name} exited 0 without gitleaks reporting — a scheduled-but-vacuous ` +
          `hook looks exactly like this:\n${emitted.slice(-2000)}`,
      ).toMatch(/no leaks found/i);
    },
    12 * 60_000,
  );

  it.skipIf(gate.skip)(
    'BLOCKS a real `git commit` staging the scan-contract §6 credential fixture',
    async () => {
      const worktree = getWorktree();
      const secret = mutations.generateSecretFixture();
      await writeWorktreeFile(
        worktree,
        PROBE,
        mutations.secretProbeContent(secret),
      );
      await gitStage(worktree, [PROBE]);

      // A REAL `git commit`, not `lefthook run`: what this hook exists to do is
      // stop the commit, and only the commit path proves the hook is wired into
      // git at all. `lefthook run` would prove the command exits non-zero while
      // saying nothing about whether git ever calls it.
      const before = (await git(worktree, ['rev-parse', 'HEAD'])).stdout.trim();
      const commit = await gitCommit(
        worktree,
        'test: attempt to commit a t3 secret-scan fixture',
        10 * 60_000,
      );
      expect(
        commit.exitCode,
        `${spec.name} should have BLOCKED the commit of a staged credential:\n${commit.output.slice(-2000)}`,
      ).not.toBe(0);

      // The commit really did not land — an exit code alone would not tell us.
      const after = (await git(worktree, ['rev-parse', 'HEAD'])).stdout.trim();
      expect(after, `HEAD moved despite the hook "blocking"`).toBe(before);

      // ANTI-VACUITY. `scan:secrets:staged` is fail-CLOSED: it also exits
      // non-zero when it could not read the repository inside the container.
      // That is the opposite failure and a bare exit-code check cannot tell the
      // two apart, so name the detection explicitly and reject the abort.
      //
      // Against the ECHO-STRIPPED output. lefthook prints the command before
      // running it, and this script's body contains every one of its own error
      // strings — so a `not.toContain('the scan did not run')` against the raw
      // output could never pass, however well the hook worked.
      const emitted = withoutCommandEcho(commit.output);
      expect(
        emitted,
        `the commit must have been blocked by a DETECTION, not by the ` +
          `fail-closed pre-flight aborting:\n${emitted.slice(-2000)}`,
      ).toMatch(/leaks found: [1-9]/);
      for (const needle of [
        'the scan did not run',
        'ERR_PNPM_NO_SCRIPT',
        'Command "',
      ]) {
        expect(
          emitted,
          `${spec.name} BLOCKS output must NOT contain ${JSON.stringify(needle)} — ` +
            `that is a could-not-run exit, not a detection:\n${emitted.slice(-1500)}`,
        ).not.toContain(needle);
      }

      // `--redact` (scan-contract.md §4): the finding IS the credential, so the
      // hook must never echo it into a terminal, a CI log, or a PR comment.
      expect(
        commit.output.includes(secret),
        `${spec.name} printed the matched credential verbatim — --redact is ` +
          `not in effect`,
      ).toBe(false);
    },
    14 * 60_000,
  );

  /**
   * THE SAME CREDENTIAL, THE OTHER COMMIT SHAPE — gco-devkit#500.
   *
   * The leg above stages with `git add` and commits. That is one of the two ways
   * a commit reaches this hook, and for five years it was the only one the suite
   * ever drove. The other is `git commit -a` (and `git commit <path>`, and
   * `--amend`), where git does NOT touch `.git/index`: it builds a TEMPORARY
   * index and names it to the hook through `GIT_INDEX_FILE`. `docker run`
   * forwards no environment, so the in-container git read the committed index,
   * found nothing staged, and gitleaks reported `scanned ~0 bytes (0)` ·
   * `no leaks found` · exit 0. Measured before the fix: five of seven credential
   * cells landed, and every gate in this repository stayed green throughout.
   *
   * The axis that mattered was the SHAPE of the commit, not the hook, the payload
   * or the glob — none of which this file was short of. That is why this leg
   * exists and why it changes exactly one thing from the leg above.
   *
   * WHAT THIS LEG CANNOT SEE, and do not read it as covering: the symlinked-cwd
   * half of the same fix. Git names the temporary index by `$PWD`, so a checkout
   * reached through a symlink yields a path that exists on the host and not
   * inside the container — which makes a naive fix refuse CLEAN commits. This
   * scaffold lives under `os.tmpdir()` (`/var/folders/…`, itself a symlink to
   * `/private/var`), but node's `spawn({ cwd })` does not rewrite `PWD`, so git
   * falls back to `getcwd()` and names the realpath. The cell is therefore
   * unreachable from this harness and is covered only by the manual matrix in
   * `devkit/planning/2026/09/20260923-staged-scan-index-file/plan.md`.
   *
   * NO RULE-ID ASSERTION, and that is measured rather than overlooked. The pinned
   * invocation runs `gitleaks git --staged . --redact --no-color --no-banner`,
   * which emits three lines — commits scanned, bytes scanned, `leaks found: N` —
   * and no per-finding block, so no `RuleID` reaches this output. Asserting one
   * would mean adding `-v` to the script every repository runs at every commit.
   * `leaks found: [1-9]` plus the could-not-run exclusions below is what this
   * output can carry.
   */
  it.skipIf(gate.skip)(
    'BLOCKS a real `git commit -a` — the shape that never touches .git/index',
    async () => {
      const worktree = getWorktree();
      const secret = mutations.generateSecretFixture();

      // The file must already be TRACKED and clean-committed: `git commit -a`
      // stages modifications to tracked files and nothing else, so an untracked
      // probe would make this leg pass with an empty diff — vacuous in exactly
      // the way the defect was.
      await writeWorktreeFile(
        worktree,
        PROBE,
        '# t3 secret-scan probe — carries no credential.\n',
      );
      await gitStage(worktree, [PROBE]);
      const baseline = await gitCommit(
        worktree,
        'test: track the t3 secret-scan probe',
        10 * 60_000,
      );
      expect(
        baseline.exitCode,
        `the clean baseline commit must LAND — the -a leg needs a tracked, ` +
          `unmodified probe to modify:\n${baseline.output.slice(-2000)}`,
      ).toBe(0);

      await writeWorktreeFile(
        worktree,
        PROBE,
        mutations.secretProbeContent(secret),
      );

      // NOT `gitStage` — the whole point is that nothing calls `git add`.
      const before = (await git(worktree, ['rev-parse', 'HEAD'])).stdout.trim();
      const commit = await git(
        worktree,
        ['commit', '-a', '-m', 'test: attempt a -a commit of a t3 secret-scan fixture'],
        10 * 60_000,
      );
      expect(
        commit.exitCode,
        `${spec.name} should have BLOCKED a \`git commit -a\` carrying a ` +
          `credential:\n${commit.output.slice(-2000)}`,
      ).not.toBe(0);

      const after = (await git(worktree, ['rev-parse', 'HEAD'])).stdout.trim();
      expect(after, `HEAD moved despite the hook "blocking"`).toBe(before);

      // Same anti-vacuity split as the leg above: the script is fail-CLOSED, so a
      // non-zero exit alone cannot tell a DETECTION from an abort — and there are
      // several aborts it could be (the host index check, the empty identity, the
      // bounded wait for the staged state, a git read error). Name the detection,
      // reject every abort.
      const emitted = withoutCommandEcho(commit.output);
      expect(
        emitted,
        `the \`-a\` commit must have been blocked by a DETECTION, not by either ` +
          `fail-closed assertion aborting:\n${emitted.slice(-2000)}`,
      ).toMatch(/leaks found: [1-9]/);
      for (const needle of [
        'the scan did not run',
        'ERR_PNPM_NO_SCRIPT',
        'Command "',
      ]) {
        expect(
          emitted,
          `${spec.name} \`-a\` BLOCKS output must NOT contain ${JSON.stringify(needle)} — ` +
            `that is a could-not-run exit, not a detection:\n${emitted.slice(-1500)}`,
        ).not.toContain(needle);
      }

      expect(
        commit.output.includes(secret),
        `${spec.name} printed the matched credential verbatim — --redact is ` +
          `not in effect`,
      ).toBe(false);
    },
    16 * 60_000,
  );

  // ── The stale file view, gco-devkit#570 ────────────────────────────────────
  //
  // Docker Desktop's file share serves a file git has just replaced by
  // lock-and-rename (`.git/index`, `.git/HEAD`, a branch ref) as the OLD inode
  // for about a second, when an earlier container looked it up: `[ -r ]`
  // succeeds and `open()` gets ENOENT. The in-container git then reports `not a
  // git repository` (a clean commit refused) or reads an empty index (gitleaks
  // scans ~0 bytes and a staged credential LANDS). Each leg below provokes it
  // the way the two rows above were first seen red: a scan container, then git
  // rewrites the file, then an immediate commit.
  //
  // No background amplifier: a container `stat`-ing those files in a loop was
  // measured to keep the view FRESH (shipped script 0/20 reproductions with it,
  // 18/20 without), so the legs rely on the scan containers' own lookups.
  //
  // The legs pin no rule id (see the `-a` leg's header: none reaches this
  // output) and read `withoutCommandEcho(...)` for every `did not run` check,
  // because the echoed script body carries every refusal string.

  it.skipIf(gate.skip)(
    'Leg A — BLOCKS a credential re-staged on the path a scan container just read (5 cycles)',
    async () => {
      const worktree = getWorktree();
      const cycles = await staleIndexCredentialCycles(worktree, spec.name, STALE_VIEW_CYCLES);
      expect(cycles, 'Leg A ran fewer cycles than planned').toBe(STALE_VIEW_CYCLES);
    },
    20 * 60_000,
  );

  it.skipIf(gate.skip)(
    'Leg B — LANDS a clean commit straight after a branch round trip rewrote HEAD (5 cycles)',
    async () => {
      const worktree = getWorktree();
      const before = (await git(worktree, ['rev-parse', 'HEAD'])).stdout.trim();
      try {
        const cycles = await staleHeadCleanCycles(worktree, WORK_BRANCH, STALE_VIEW_CYCLES);
        expect(cycles, 'Leg B ran fewer cycles than planned').toBe(STALE_VIEW_CYCLES);
      } finally {
        // `resetWorktree` resets to HEAD, not to a baseline: drop the landed commits.
        await git(worktree, ['reset', '--hard', before]);
      }
    },
    20 * 60_000,
  );

  it.skipIf(gate.skip)(
    'Leg C — Legs A and B once each from a linked worktree (HEAD and index under .git/worktrees/)',
    async () => {
      await withMutatedCopy(
        getWorktree(),
        async (copy) => {
          const linked = path.join(path.dirname(copy), 'linked');
          const branch = 't3-linked';
          const add = await git(copy, ['worktree', 'add', '-b', branch, linked]);
          expect(add.exitCode, `git worktree add failed:\n${add.output}`).toBe(0);
          // The hook scripts live in the common gitdir and run lefthook from the
          // checkout's root `node_modules`; the linked checkout borrows the copy's.
          await symlink(path.join(copy, 'node_modules'), path.join(linked, 'node_modules'));
          const gitDir = (await git(linked, ['rev-parse', '--absolute-git-dir'])).stdout.trim();
          expect(gitDir, 'the linked checkout must keep HEAD and index under .git/worktrees/').toMatch(
            /\/\.git\/worktrees\/[^/]+$/,
          );

          const credential = await staleIndexCredentialCycles(linked, spec.name, 1);
          const clean = await staleHeadCleanCycles(linked, branch, 1);
          expect([credential, clean], 'Leg C ran fewer cycles than planned').toEqual([1, 1]);
        },
        { label: 'secret-scan-linked-worktree' },
      );
    },
    20 * 60_000,
  );

  it.skipIf(gate.skip)(
    'Leg D — REFUSES when git cannot read an object the staged diff needs after the identity matched',
    async () => {
      await withMutatedCopy(
        getWorktree(),
        async (copy) => {
          // The unreadable object is HEAD's copy of the probe, the diff's preimage.
          // git diff may take a blob from the work tree instead of the object store,
          // but only the index entry's blob and only when the file's stat matches
          // it, which a native-Linux bind mount can give the container. No work-tree
          // file holds the preimage, so every host has to read the object. Removing
          // the staged blob would need the work-tree file gone as well, and that is
          // an unstaged change: lefthook's `git stash create` then fails on the
          // missing object before the scan runs.
          await writeWorktreeFile(copy, PROBE, `# t3 secret-scan probe, clean, ${randomUUID()}\n`);
          await gitStage(copy, [PROBE]);
          const baseline = await gitCommit(copy, 'test: track the t3 secret-scan probe', 10 * 60_000);
          expect(baseline.exitCode, `the clean baseline commit must LAND:\n${baseline.output.slice(-2000)}`).toBe(0);
          const preimage = (await git(copy, ['rev-parse', `HEAD:${PROBE}`])).stdout.trim();

          const secret = mutations.generateSecretFixture();
          await writeWorktreeFile(copy, PROBE, mutations.secretProbeContent(secret));
          await gitStage(copy, [PROBE]);
          await rm(path.join(copy, '.git', 'objects', preimage.slice(0, 2), preimage.slice(2)));

          const before = (await git(copy, ['rev-parse', 'HEAD'])).stdout.trim();
          const commit = await gitCommit(copy, 'test: attempt a commit with an unreadable blob', 10 * 60_000);
          const emitted = withoutCommandEcho(commit.output);
          expect(commit.exitCode, `the commit must be refused:\n${emitted.slice(-2000)}`).not.toBe(0);
          // A commit that lands exits non-zero here too: its summary diffs against
          // the removed preimage. HEAD and the refusal are what tell them apart.
          const after = (await git(copy, ['rev-parse', 'HEAD'])).stdout.trim();
          expect(after, `HEAD moved:\n${emitted.slice(-2000)}`).toBe(before);
          expect(
            stagedScanRefusals(emitted),
            `${spec.name} must refuse on the git read error gitleaks exits 0 on:\n${emitted.slice(-2000)}`,
          ).toEqual(['git could not read the repository inside the container']);
        },
        { label: 'secret-scan-removed-blob' },
      );
    },
    20 * 60_000,
  );

  it.skipIf(gate.skip)(
    `Leg E — BLOCKS every credential commit while another process keeps rewriting the index (${WRITER_CYCLES} cycles)`,
    async () => {
      const worktree = getWorktree();
      const cycles = await concurrentWriterCredentialCycles(worktree, spec.name, WRITER_CYCLES);
      expect(cycles, 'Leg E ran fewer cycles than planned').toBe(WRITER_CYCLES);
    },
    20 * 60_000,
  );
}

/** Cycles per stale-view leg (6b.2). */
const STALE_VIEW_CYCLES = 5;

/**
 * Leg E's cycles. The unfixed body let about 1 credential in 14 through under
 * this writer (3 of 42, measured by direct runs), so 40 cycles miss it about
 * 1 time in 20. The leg guards the a9593b9 shape, the live index read twice
 * (red in 2 of 2 runs). It cannot tell a scan of the copy from a scan of the
 * live index: with gitleaks pointed back at the live index, it stayed green on
 * Docker Desktop 4.90.0 / virtiofs. Only `secret-scan-staged-behaviour.test.ts`
 * cell (i) proves that gitleaks scans the copy.
 */
const WRITER_CYCLES = 40;
/** A cycle whose commit lost `index.lock` to the writer before any hook ran. */
const WRITER_LOCK_RETRIES = 5;

/** Every `scan:secrets:staged` refusal reason in the (echo-stripped) output. */
function stagedScanRefusals(emitted: string): string[] {
  return [...emitted.matchAll(/scan:secrets:staged: the scan did not run - (.+)$/gm)].map(
    (m) => (m[1] ?? '').trim(),
  );
}

/**
 * Leg A's cycle: a forced scan of a clean probe (a container reads the index),
 * the credential re-staged on the SAME path (git replaces the index), an
 * immediate plain `git commit`. Returns the cycles completed.
 */
async function staleIndexCredentialCycles(checkout: string, name: string, planned: number): Promise<number> {
  const probe = 'docs/t3-stale-view-probe.txt';
  let completed = 0;
  for (let cycle = 1; cycle <= planned; cycle++) {
    await writeWorktreeFile(checkout, probe, `# stale-view probe ${cycle} — no credential.\n`);
    await gitStage(checkout, [probe]);
    const scan = await lefthookRunForced(checkout, 'pre-commit', name);
    expect(scan.exitCode, `cycle ${cycle}: the clean forced scan must pass:\n${scan.output.slice(-2000)}`).toBe(0);

    const secret = mutations.generateSecretFixture();
    await writeWorktreeFile(checkout, probe, mutations.secretProbeContent(secret));
    await gitStage(checkout, [probe]);
    const before = (await git(checkout, ['rev-parse', 'HEAD'])).stdout.trim();
    const commit = await gitCommit(checkout, `test: stale-view credential cycle ${cycle}`, 10 * 60_000);
    const emitted = withoutCommandEcho(commit.output);

    expect(commit.exitCode, `cycle ${cycle}: the credential commit must be blocked:\n${emitted.slice(-2000)}`).not.toBe(0);
    expect((await git(checkout, ['rev-parse', 'HEAD'])).stdout.trim(), `cycle ${cycle}: HEAD moved`).toBe(before);
    expect(stagedScanRefusals(emitted), `cycle ${cycle}: a refusal is not a detection:\n${emitted.slice(-2000)}`).toEqual([]);
    expect(emitted, `cycle ${cycle}: blocked without a detection:\n${emitted.slice(-2000)}`).toMatch(/leaks found: [1-9]/);
    expect(commit.output.includes(secret), `cycle ${cycle}: the credential was printed`).toBe(false);

    const unstage = await git(checkout, ['rm', '-q', '--cached', probe]);
    expect(unstage.exitCode, unstage.output).toBe(0);
    completed += 1;
  }
  return completed;
}

/**
 * Leg E's cycle: a credential staged, then a background writer (`touch` a
 * tracked file, `git status`) that renames a fresh `.git/index` in over and over,
 * as an editor or a file watcher does, while a plain `git commit` runs. `git
 * commit` releases `index.lock` before the hook, so the writer lands inside the
 * scan: between the container's identity check and gitleaks' own read of the
 * index is where the stale view let a credential through (gco-devkit#570 review,
 * M1). Every cycle must be BLOCKED by a detection.
 *
 * A commit that could not take `index.lock` because the writer held it never
 * reached the hook; that attempt is retried, and only that one.
 */
async function concurrentWriterCredentialCycles(checkout: string, name: string, planned: number): Promise<number> {
  const probe = 'docs/t3-concurrent-writer-probe.txt';
  const touched = 'package.json';
  const tracked = await git(checkout, ['ls-files', '--error-unmatch', touched]);
  expect(tracked.exitCode, `the writer must touch a tracked file:\n${tracked.output}`).toBe(0);
  let completed = 0;
  let lockRetries = 0;
  for (let cycle = 1; cycle <= planned; cycle++) {
    const secret = mutations.generateSecretFixture();
    await writeWorktreeFile(checkout, probe, mutations.secretProbeContent(secret));
    await gitStage(checkout, [probe]);
    const before = (await git(checkout, ['rev-parse', 'HEAD'])).stdout.trim();

    let commit: Awaited<ReturnType<typeof gitCommit>> | undefined;
    for (let attempt = 0; attempt <= WRITER_LOCK_RETRIES && commit === undefined; attempt++) {
      const stopWriter = startIndexWriter(checkout, touched);
      let result: Awaited<ReturnType<typeof gitCommit>>;
      try {
        result = await gitCommit(checkout, `test: concurrent-writer credential cycle ${cycle}`, 10 * 60_000);
      } finally {
        await stopWriter();
      }
      const lostLock = result.output.includes("index.lock': File exists") && !/leaks found/i.test(result.output);
      if (lostLock) lockRetries += 1;
      else commit = result;
    }
    expect(commit, `cycle ${cycle}: every attempt lost index.lock to the writer`).toBeDefined();
    if (commit === undefined) break;
    const emitted = withoutCommandEcho(commit.output);

    expect(commit.exitCode, `cycle ${cycle}: the credential commit must be blocked:\n${emitted.slice(-2000)}`).not.toBe(0);
    expect((await git(checkout, ['rev-parse', 'HEAD'])).stdout.trim(), `cycle ${cycle}: HEAD moved`).toBe(before);
    expect(stagedScanRefusals(emitted), `cycle ${cycle}: a refusal is not a detection:\n${emitted.slice(-2000)}`).toEqual([]);
    expect(emitted, `cycle ${cycle}: blocked without a detection:\n${emitted.slice(-2000)}`).toMatch(/leaks found: [1-9]/);
    expect(commit.output.includes(secret), `cycle ${cycle}: the credential was printed`).toBe(false);

    const unstage = await git(checkout, ['rm', '-q', '--cached', probe]);
    expect(unstage.exitCode, unstage.output).toBe(0);
    completed += 1;
  }
  console.info(`Leg E (${name}): ${completed} cycles, ${lockRetries} commit attempts retried on index.lock`);
  return completed;
}

/** Start a process group that keeps rewriting the index; the returned function stops it. */
function startIndexWriter(checkout: string, touched: string): () => Promise<void> {
  const writer = spawn('/bin/sh', ['-c', `while :; do touch '${touched}'; git status >/dev/null 2>&1; done`], {
    cwd: checkout,
    detached: true,
    stdio: 'ignore',
  });
  const exited = new Promise<void>((resolve) => writer.once('exit', () => resolve()));
  return async () => {
    if (writer.pid !== undefined) {
      try {
        process.kill(-writer.pid, 'SIGKILL');
      } catch {
        // already gone
      }
    }
    await exited;
    // A killed `git status` can leave its lock behind; the next step must not inherit it.
    await rm(path.join(checkout, '.git', 'index.lock'), { force: true });
  };
}

/**
 * Leg B's cycle: `git switch main` and back (git rewrites `.git/HEAD` twice),
 * a clean file staged, an immediate commit. Each must LAND. Returns the cycles
 * completed.
 */
async function staleHeadCleanCycles(checkout: string, branch: string, planned: number): Promise<number> {
  let completed = 0;
  for (let cycle = 1; cycle <= planned; cycle++) {
    await mustSwitch(git(checkout, ['switch', 'main']), 'main');
    await mustSwitch(git(checkout, ['switch', branch]), branch);
    const file = `docs/t3-stale-head-${cycle}.txt`;
    await writeWorktreeFile(checkout, file, `# stale-HEAD probe ${cycle} — no credential.\n`);
    await gitStage(checkout, [file]);
    const before = (await git(checkout, ['rev-parse', 'HEAD'])).stdout.trim();
    const commit = await gitCommit(checkout, `docs: stale-HEAD clean cycle ${cycle}`, 10 * 60_000);
    const emitted = withoutCommandEcho(commit.output);

    expect(stagedScanRefusals(emitted), `cycle ${cycle}: a clean commit was refused:\n${emitted.slice(-2000)}`).toEqual([]);
    expect(commit.exitCode, `cycle ${cycle}: the clean commit must land:\n${emitted.slice(-2000)}`).toBe(0);
    expect((await git(checkout, ['rev-parse', 'HEAD'])).stdout.trim(), `cycle ${cycle}: HEAD did not move`).not.toBe(before);
    expect(emitted, `cycle ${cycle}: landed without a scan verdict:\n${emitted.slice(-2000)}`).toMatch(/no leaks found/i);
    completed += 1;
  }
  return completed;
}

/**
 * Commit-msg hook (`commitlint`). The hook fires on EVERY commit (no glob), so
 * the BLOCKS / FIRES axes collapse into the bad/good message pair.
 *
 *   - BAD MSG: `git commit -m "<non-conventional>"` fails.
 *   - GOOD MSG: `git commit -m "<conventional>"` lands.
 */
function registerCommitMsgTests(
  getWorktree: () => string,
  spec: HookSpec,
  commitMsg: NonNullable<HookSpec['commitMsg']>,
): void {
  it.skipIf(gate.skip)(
    'COMMIT-MSG — a non-conventional message fails commitlint',
    async () => {
      const worktree = getWorktree();
      await writeWorktreeFile(worktree, commitMsg.probePath, commitMsg.probeContent);
      await gitStage(worktree, [commitMsg.probePath]);
      const bad = await gitCommit(worktree, commitMsg.bad, 8 * 60_000);
      expect(
        bad.exitCode,
        `${spec.name}: non-conventional message must FAIL:\n${bad.output.slice(-1500)}`,
      ).not.toBe(0);
    },
    10 * 60_000,
  );

  it.skipIf(gate.skip)(
    'COMMIT-MSG — a conventional message passes commitlint',
    async () => {
      const worktree = getWorktree();
      await writeWorktreeFile(worktree, commitMsg.probePath, commitMsg.probeContent);
      await gitStage(worktree, [commitMsg.probePath]);
      const good = await gitCommit(worktree, commitMsg.good, 8 * 60_000);
      expect(
        good.exitCode,
        `${spec.name}: conventional message must PASS commitlint + pre-commit (docs-only):\n${good.output.slice(-2000)}`,
      ).toBe(0);
    },
    10 * 60_000,
  );
}

/** A key no English message has, planted into the pseudo catalog by the i18n-check BLOCKS leg. */
const I18N_CHECK_ORPHAN_KEY = 't3.lefthook.orphan';

/** The pseudo catalog every product carries (`templates/root/i18n/`). */
const PSEUDO_CATALOG = 'i18n/en-XA.json';

/** What `gco-i18n sync` commits, and what scope shrink compares with `origin/main`. */
const RESOLVED_SETS = 'i18n/resolved-sets.json';

/**
 * Run `body`, then put the branch back where it stood, whether or not a commit
 * landed: a landed `i18n-scope` trailer would excuse every later shrink in
 * `origin/main..HEAD`, and a landed shrink would change the next hook's tree.
 */
async function thenResetTo(worktree: string, body: () => Promise<void>): Promise<void> {
  const before = (await git(worktree, ['rev-parse', 'HEAD'])).stdout.trim();
  try {
    await body();
  } finally {
    const reset = await git(worktree, ['reset', '--hard', before]);
    if (reset.exitCode !== 0) {
      throw new Error(`language-gate reset to ${before} failed:\n${reset.output}`);
    }
  }
}

/**
 * Stage a scope shrink: one language the product ships, omitted in the spec and
 * re-synced, so `i18n/resolved-sets.json` no longer lists it, and its catalog
 * deleted, as `check` requires of a language no component ships (an `orphan`
 * otherwise, which `i18n-check` blocks at pre-commit, before `i18n-scope` runs
 * at commit-msg). Returns the tag.
 */
async function stageScopeShrink(worktree: string): Promise<string> {
  const sets = JSON.parse(await readFile(path.join(worktree, RESOLVED_SETS), 'utf-8')) as {
    components: Record<string, { shipped: string[] }>;
  };
  const shipped = Object.values(sets.components).flatMap((c) => c.shipped);
  // A registry language beside English, never a pseudo-locale: `omit` takes
  // only a language inside the product's tier set.
  const tag = shipped.find((t) => t !== 'en' && !/-X[A-Z]$/.test(t));
  if (tag === undefined) {
    throw new Error(`no shipped language to omit in ${RESOLVED_SETS}: ${shipped.join(', ')}`);
  }
  const specPath = path.join(worktree, '.gco.spec.json');
  const spec = JSON.parse(await readFile(specPath, 'utf-8')) as { i18n: Record<string, unknown> };
  const omit = Array.isArray(spec.i18n['omit']) ? (spec.i18n['omit'] as string[]) : [];
  spec.i18n['omit'] = [...omit, tag];
  await writeFile(specPath, `${JSON.stringify(spec, null, 2)}\n`, 'utf-8');
  const sync = await runCommand('pnpm', ['exec', 'gco-i18n', 'sync'], { cwd: worktree, timeout: 5 * 60_000 });
  expect(sync.exitCode, `gco-i18n sync after omitting ${tag}:\n${sync.output.slice(-2000)}`).toBe(0);
  const after = await readFile(path.join(worktree, RESOLVED_SETS), 'utf-8');
  expect(after, `sync left ${tag} in ${RESOLVED_SETS}`).not.toContain(`"${tag}"`);
  const catalog = `i18n/${tag}.json`;
  await rm(path.join(worktree, catalog));
  // `git add` on a deleted tracked path stages its removal.
  await gitStage(worktree, ['.gco.spec.json', RESOLVED_SETS, catalog]);
  return tag;
}

/**
 * The product's language gates, both through REAL commits, the only path that
 * proves git calls them at all.
 *
 * `i18n-check` (pre-commit, `gco-i18n check`): a docs-only commit on the
 * baseline, a scaffold `pseudoFill` found full, passes with lefthook's pass
 * marker on the command, and a key planted in the pseudo catalog that no
 * English message has blocks it, the output naming the key.
 *
 * `i18n-scope` (commit-msg, `--class scope-shrink --base origin/main`): a commit
 * that omits a shipped language blocks, naming the language; the same commit
 * with an `i18n-scope: <reason>` trailer passes. The base resolves because
 * `initGitScaffold` points `refs/remotes/origin/main` at the baseline.
 *
 * NO-OP-SAFE is N/A for both (glob-less; header). Each leg resets the branch to
 * where it stood (`thenResetTo`).
 */
function registerLanguageGateTests(
  getWorktree: () => string,
  spec: HookSpec,
  gateKind: NonNullable<HookSpec['languageGate']>,
): void {
  if (gateKind === 'check') {
    it.skipIf(gate.skip)(
      'CLEAN-PASSES — a docs-only commit on the full baseline passes gco-i18n check',
      async () => {
        const worktree = getWorktree();
        await thenResetTo(worktree, async () => {
          const probe = 'docs/t3-i18n-check-probe.md';
          await writeWorktreeFile(worktree, probe, '# t3 i18n-check probe\n');
          await gitStage(worktree, [probe]);
          const commit = await gitCommit(worktree, 'docs: add a t3 i18n-check probe', 10 * 60_000);
          expect(commit.exitCode, `a clean product failed the commit:\n${commit.output.slice(-2500)}`).toBe(0);
          expect(
            lefthookReportedPass(commit.output, spec.name),
            `${spec.name} did not report a pass — it may not have run:\n${commit.output.slice(-2500)}`,
          ).toBe(true);
        });
      },
      12 * 60_000,
    );

    it.skipIf(gate.skip)(
      'BLOCKS a commit whose pseudo catalog holds a key English does not have',
      async () => {
        const worktree = getWorktree();
        await thenResetTo(worktree, async () => {
          const catalogPath = path.join(worktree, PSEUDO_CATALOG);
          const catalog = JSON.parse(await readFile(catalogPath, 'utf-8')) as Record<string, unknown>;
          expect(Object.keys(catalog).length, `${PSEUDO_CATALOG} is empty`).toBeGreaterThan(0);
          catalog[I18N_CHECK_ORPHAN_KEY] = '[ŧ3 öŕƥĥàñ]';
          await writeFile(catalogPath, `${JSON.stringify(catalog, null, 2)}\n`, 'utf-8');
          await gitStage(worktree, [PSEUDO_CATALOG]);
          const before = (await git(worktree, ['rev-parse', 'HEAD'])).stdout.trim();
          const commit = await gitCommit(worktree, 'chore: plant an orphan pseudo key', 10 * 60_000);
          expect(commit.exitCode, `${spec.name} let an orphan key through:\n${commit.output.slice(-2500)}`).not.toBe(0);
          expect((await git(worktree, ['rev-parse', 'HEAD'])).stdout.trim(), 'HEAD moved').toBe(before);
          expect(
            lefthookReportedBlock(commit.output, spec.name),
            `the block was not ${spec.name}'s:\n${commit.output.slice(-2500)}`,
          ).toBe(true);
          expect(commit.output).toContain(I18N_CHECK_ORPHAN_KEY);
        });
      },
      12 * 60_000,
    );
    return;
  }

  it.skipIf(gate.skip)(
    'BLOCKS a commit that removes a shipped language without an i18n-scope trailer',
    async () => {
      const worktree = getWorktree();
      await thenResetTo(worktree, async () => {
        const tag = await stageScopeShrink(worktree);
        const before = (await git(worktree, ['rev-parse', 'HEAD'])).stdout.trim();
        const commit = await gitCommit(worktree, `chore: stop shipping ${tag}`, 10 * 60_000);
        expect(commit.exitCode, `${spec.name} let a scope shrink through:\n${commit.output.slice(-2500)}`).not.toBe(0);
        expect((await git(worktree, ['rev-parse', 'HEAD'])).stdout.trim(), 'HEAD moved').toBe(before);
        expect(
          lefthookReportedBlock(commit.output, spec.name),
          `the block was not ${spec.name}'s:\n${commit.output.slice(-2500)}`,
        ).toBe(true);
        expect(commit.output).toContain(`scope shrink: ${tag} left`);
      });
    },
    12 * 60_000,
  );

  it.skipIf(gate.skip)(
    'TRAILER-PASSES — the same shrink with an i18n-scope trailer commits',
    async () => {
      const worktree = getWorktree();
      await thenResetTo(worktree, async () => {
        const tag = await stageScopeShrink(worktree);
        const commit = await gitCommit(
          worktree,
          `chore: stop shipping ${tag}\n\ni18n-scope: t3 acceptance probe of the trailer`,
          10 * 60_000,
        );
        expect(commit.exitCode, `the trailer did not excuse the shrink:\n${commit.output.slice(-2500)}`).toBe(0);
        expect(
          lefthookReportedPass(commit.output, spec.name),
          `${spec.name} did not report a pass — it may not have run:\n${commit.output.slice(-2500)}`,
        ).toBe(true);
      });
    },
    12 * 60_000,
  );
}

/** The argument form the scaffolded `commit-msg` hook must ship. */
const COMMITLINT_FIXED_FORM = 'npx commitlint --edit {1}';
/** The form it used to ship, and the one this proof blinds the gate with. */
const COMMITLINT_BROKEN_FORM = 'npx commitlint --edit $1';

/**
 * The MERGE-COMMIT half of the commit-msg gate — and the blinding proof for it.
 *
 * WHY A MERGE, AND NOT A PLAIN COMMIT. Lefthook substitutes `{1}`, not `$1`: it
 * does not export hook arguments as shell positionals, so under `$1` commitlint
 * receives NOTHING and falls back to its own lookup of `COMMIT_EDITMSG`
 * (`@commitlint/read` lstats `.git`, follows the `gitdir:` pointer when it is a
 * file, and throws on ENOENT — it does not silently pass, and an earlier reading
 * that said otherwise was wrong). On an ordinary commit git nominates that SAME
 * file, so both forms lint the same bytes and the gate works either way.
 *
 * On a MERGE git nominates `.git/MERGE_MSG` instead. Under `$1` commitlint never
 * sees it and lints the STALE `COMMIT_EDITMSG` — the previous, valid message —
 * so every local merge commit's message goes unchecked while the hook reports
 * green. Measured, both forms run INSIDE the hook as it fires:
 *
 * | git-nominated `$1`                    | `$1` form | `{1}` form |
 * |---------------------------------------|-----------|------------|
 * | `.git/COMMIT_EDITMSG`, bad message    | exit 1    | exit 1     |
 * | `.git/MERGE_MSG`, bad merge message   | **exit 0**| exit 1     |
 *
 * A plain-commit negative therefore cannot distinguish the two forms and would
 * pass against the broken config — proving nothing. Hence the merge.
 *
 * WHY THE PROOF RUNS BOTH LEGS. The `$1` leg is not decoration: it is the
 * "observe the negative failing first" discipline, executed rather than asserted.
 * It re-introduces the exact defect into the scaffold copy's `lefthook.yml` and
 * requires the merge to SUCCEED — if it did not, this test would be green for a
 * reason unrelated to the argument form (a merge that fails for any other reason,
 * a commitlint that rejects everything) and the `{1}` leg would prove nothing.
 * Post-hoc inspection cannot substitute: git DELETES `MERGE_MSG` once the merge
 * completes, so the only place to measure is inside the firing hook.
 */
function registerCommitMsgMergeTest(
  getWorktree: () => string,
  spec: HookSpec,
  commitMsg: NonNullable<HookSpec['commitMsg']>,
): void {
  it.skipIf(gate.skip)(
    'COMMIT-MSG — a non-conventional MERGE message is blocked under `{1}` and ' +
      'SLIPS THROUGH under `$1` (the shipped-form blinding proof)',
    async () => {
      const worktree = getWorktree();
      const lefthookPath = path.join(worktree, 'lefthook.yml');
      const baseline = (
        await git(worktree, ['rev-parse', 'HEAD'])
      ).stdout.trim();

      const SOURCE_BRANCH = 't3-merge-source';

      /**
       * Rebuild a two-branch divergence from the baseline under one argument
       * form and attempt the merge. Returns the merge's result.
       */
      const mergeLeg = async (
        form: string,
      ): Promise<Awaited<ReturnType<typeof git>>> => {
        // Back to a known state — the previous leg may have landed a merge.
        // The merge TARGET is WORK_BRANCH, never `main`: the scaffold now ships
        // `prevent-commit-to-main`, which blocks the divergent target commit
        // below and would abort this proof on its own pre-condition. Nothing in
        // this test's subject — `{1}` vs `$1` for `commitlint --edit` — needs
        // `main`, so the guard stays intact and the fixture moves instead.
        await git(worktree, ['checkout', WORK_BRANCH]);
        await git(worktree, ['reset', '--hard', baseline]);
        await git(worktree, ['clean', '-fd']);
        await git(worktree, ['branch', '-D', SOURCE_BRANCH]); // may not exist

        // Swap the argument form INTO the working tree (never committed, so the
        // reset above always restores the shipped text).
        const shipped = await readFile(lefthookPath, 'utf-8');
        if (!shipped.includes(COMMITLINT_FIXED_FORM)) {
          throw new Error(
            `lefthook.yml no longer ships \`${COMMITLINT_FIXED_FORM}\` — this ` +
              `proof has no subject. Found:\n${shipped}`,
          );
        }
        await writeFile(
          lefthookPath,
          shipped.replace(COMMITLINT_FIXED_FORM, form),
          'utf-8',
        );

        // A commit on a side branch…
        const branch = await git(worktree, ['checkout', '-b', SOURCE_BRANCH]);
        if (branch.exitCode !== 0) {
          throw new Error(`could not branch: ${branch.output}`);
        }
        await writeWorktreeFile(
          worktree,
          'docs/t3-merge-source.md',
          '# t3 merge source\n',
        );
        await gitStage(worktree, ['docs/t3-merge-source.md']);
        const sourceCommit = await gitCommit(
          worktree,
          'docs: add a t3 merge source file',
        );
        if (sourceCommit.exitCode !== 0) {
          throw new Error(
            `pre-condition failed: the conventional side-branch commit must ` +
              `land (exit ${sourceCommit.exitCode}):\n${sourceCommit.output.slice(-1500)}`,
          );
        }

        // …and a divergent commit on the work branch, so the merge is genuine.
        await git(worktree, ['checkout', WORK_BRANCH]);
        await writeWorktreeFile(
          worktree,
          'docs/t3-merge-target.md',
          '# t3 merge target\n',
        );
        await gitStage(worktree, ['docs/t3-merge-target.md']);
        const targetCommit = await gitCommit(
          worktree,
          'docs: add a t3 merge target file',
        );
        if (targetCommit.exitCode !== 0) {
          throw new Error(
            `pre-condition failed: the conventional main commit must land ` +
              `(exit ${targetCommit.exitCode}):\n${targetCommit.output.slice(-1500)}`,
          );
        }

        // The merge. `--no-ff` forces a merge COMMIT, which is what makes git
        // nominate `.git/MERGE_MSG` and run `commit-msg` (git >= 2.24).
        return git(
          worktree,
          ['merge', '--no-ff', SOURCE_BRANCH, '-m', commitMsg.badMerge],
          10 * 60_000,
        );
      };

      // ── Leg 1: the BROKEN form. The bad merge message must slip through. ──
      const broken = await mergeLeg(COMMITLINT_BROKEN_FORM);
      expect(
        broken.exitCode,
        `BLINDING PROOF FAILED: under \`${COMMITLINT_BROKEN_FORM}\` the bad ` +
          `merge message was expected to SLIP THROUGH (exit 0) — that is the ` +
          `defect step 3.11 exists to close. It did not, so the \`{1}\` leg ` +
          `below cannot attribute its own result to the argument form:\n` +
          broken.output.slice(-2000),
      ).toBe(0);

      // ── Leg 2: the SHIPPED form. The same message must be rejected. ────────
      const fixed = await mergeLeg(COMMITLINT_FIXED_FORM);
      expect(
        fixed.exitCode,
        `${spec.name}: a non-conventional MERGE message must FAIL under ` +
          `\`${COMMITLINT_FIXED_FORM}\`:\n${fixed.output.slice(-2000)}`,
      ).not.toBe(0);
      expect(
        fixed.output,
        `the merge must have been rejected BY COMMITLINT, not by a merge ` +
          `conflict or a missing binary:\n${fixed.output.slice(-2000)}`,
      ).toMatch(/subject may not be empty|type may not be empty|✖|commitlint/i);

      // Leave the worktree on the baseline AND on WORK_BRANCH for whatever runs
      // next. `resetWorktree` restores content but never the branch, so leaving
      // `main` checked out here would hand the next registered hook a fixture
      // sitting on the one branch the guards block.
      await git(worktree, ['checkout', WORK_BRANCH]);
      await git(worktree, ['reset', '--hard', baseline]);
      await git(worktree, ['clean', '-fd']);
      await git(worktree, ['branch', '-D', SOURCE_BRANCH]);
    },
    20 * 60_000,
  );
}

/**
 * Run the §6.5 hook protocol for the 4 MOBILE pre-commit hooks against ONE
 * mobile-only scaffold (`create`- or `add`-built). Mirrors `hookProtocol` but
 * scoped to the mobile hook set: a mobile-only project has no worker/go/openapi,
 * so the openapi-codegen prime + Go-tools setup the full-stack protocol needs
 * are irrelevant here — the beforeAll is just install + git init.
 */
function mobileHookProtocol(mode: GenerationMode): void {
  describe(`${mode}-built mobile-only scaffold`, () => {
    let scaffold: GeneratedScaffold;
    let gitRepo: GitScaffold;
    let worktree: string;

    beforeAll(async () => {
      if (mobileHookGate.skip) return;
      const scenario = getScenario('mobile-only');
      scaffold =
        mode === 'create'
          ? await generateViaCreate(scenario, { generateLockfile: true })
          : await generateViaAdd(scenario, { generateLockfile: true });
      worktree = await installCopy(scaffold.projectDir, `lefthook-mobile-${mode}`);
      // The pseudo-filled fixture, for the reason `hookProtocol` gives.
      const fill = await pseudoFill(worktree, path.dirname(worktree));
      console.log(`[run-lefthook] ${mode} pseudo-filled: ${fill.calls} fake calls, ${fill.written} catalogs written`);
      gitRepo = await initGitScaffold(worktree);
    }, 30 * 60_000);

    afterAll(async () => {
      if (gitRepo) await cleanupGitScaffold(gitRepo);
      if (scaffold) await cleanupDir(scaffold.scenarioDir);
    });

    // ── D7 — the create/add mobile hook set is identical (drift guard) ──────
    it.skipIf(mobileHookGate.skip)(
      'lefthook.yml carries the 4 mobile hooks (D7 — buildMobileHooks ran)',
      async () => {
        const lefthook = await readFile(
          path.join(scaffold.projectDir, 'lefthook.yml'),
          'utf-8',
        );
        // The WHOLE mobile table in both modes — same reasoning as the
        // full-stack D7 check: after the add-path trim this is the only place
        // the add-built mobile scaffold is checked for the 3 hooks it no longer
        // executes.
        for (const hook of MOBILE_HOOKS.map((h) => h.name)) {
          expect(
            lefthook.includes(`${hook}:`),
            `${mode}-built lefthook.yml is missing mobile hook "${hook}" (D7 drift)`,
          ).toBe(true);
        }
      },
    );

    // ── Per-hook nested describes (the §6.5 dimensions) ─────────────────────
    // `create` runs the whole mobile table; `add` runs the one retained hook.
    for (const spec of hooksFor(MOBILE_HOOKS, mode, ADD_PATH_MOBILE_HOOK)) {
      describe(`hook ${spec.name} — ${spec.description}`, () => {
        beforeEach(async () => {
          if (mobileHookGate.skip) return;
          await resetWorktree(worktree);
        });

        if (spec.fixture) {
          registerGlobbedHookTests(
            () => worktree,
            () => scaffold.projectDir,
            spec,
            spec.fixture,
            mobileHookGate,
          );
        }
        if (spec.relatedUnit) {
          registerRelatedUnitTests(
            () => worktree,
            spec,
            spec.relatedUnit,
            mobileHookGate,
          );
        }
      });
    }

    // ── Sanity-check: the mobile table is the expected size ─────────────────
    // CREATE ONLY — see the full-stack meta-assertion above for why this is
    // deleted on the trimmed block rather than made mode-aware.
    if (mode === 'create') {
      const totalDimensions = MOBILE_HOOKS.reduce(
        (acc, h) => acc + dimensionsFor(h).length,
        0,
      );
      it.skipIf(mobileHookGate.skip)(
        `mobile dimensions table covers ${String(totalDimensions)} §6.5 assertions across ${String(MOBILE_HOOKS.length)} hooks`,
        () => {
          expect(MOBILE_HOOKS.length).toBe(4);
          // 16, the measured table (14 before gco-devkit#240's two related
          // legs) — `>= 12` passed with two dimensions gone.
          expect(totalDimensions).toBeGreaterThanOrEqual(16);
        },
      );
    }
  });
}

describe('run — lefthook hook protocol (§6.5) [run]', () => {
  // §6.5 — run the full protocol on BOTH entry points (D7 add-vs-create drift).
  hookProtocol('create');
  hookProtocol('add');
});

describe('run — mobile lefthook hook protocol (§6.5) [run]', () => {
  // §6.5 — the 4 mobile pre-commit hooks on BOTH entry points (D7 drift).
  mobileHookProtocol('create');
  mobileHookProtocol('add');
});
