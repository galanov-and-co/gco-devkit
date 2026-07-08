# Update the create-gco-app acceptance suite

Use this prompt whenever you change the scaffolder in a way that affects what
projects it emits or which quality checks they ship with — a new component
type, a new database, a new lint/test/scan tool, a new lefthook hook, a new
CI step. The acceptance suite must stay in lockstep with what the scaffolder
emits; if it drifts, the suite passes vacuously and we lose the only thing
proving the scaffolded checks actually work.

## Why this suite exists

Unit tests answer "did the scaffolder produce correct files?" Acceptance
tests answer "do the projects it produces ACTUALLY WORK?" A check can be
perfectly well-formed AND completely vacuous — `vitest --passWithNoTests`
exits 0 on zero tests, a docker-mounted Playwright that can't find its deps
silently does nothing, an axe wrapper that discards the HTTP status scans a
404 page and reports zero violations. All real bugs we found. Every emitted
check must fire non-vacuously AND fail when the bug class it claims to catch
is present. That's what this suite proves.

## Required reading (load before changes)

1. `tools/create-gco-app/acceptance/scenarios.ts` — the matrix
2. `tools/create-gco-app/acceptance/global-setup.ts` — how the two shared
   scaffolds are pre-built
3. `tools/create-gco-app/acceptance/harness/index.ts` — the public harness
   API (positiveCheck / negativeCheck / withMutatedCopy / loadSharedScaffolds
   / requireTier / requireCapabilities / runCheck / Tier)
4. `docs/devkit/tmp/create-gco-app-execution-plan-2026-05-22.md` §6 — the
   authoritative spec (§6.1 three-phase, §6.3 per-check table, §6.4 no-op
   rule, §6.5 lefthook protocol, §6.7 create+add + per-instance)
5. The most recent acceptance commit (`git log --oneline --
   tools/create-gco-app/acceptance/`) for the current architecture state

## Mental model — three phases, every check

1. **Generate** — scaffold a real project into a temp dir, linked to the
   CURRENT devkit checkout via `useLocalDeps`. The suite proves THIS branch,
   not published packages.
2. **Positive + no-op proof** — run the check, assert exit 0 AND assert it
   DID REAL WORK: vitest reported >0 tests, eslint linted >0 files, semgrep
   scanned >0 paths, axe got HTTP 200 not 404, codegen-check ran with a
   non-empty generated dir, etc. Plain exit-0 is not enough — that is the
   false-confidence trap (§6.4).
3. **Phase 3 — negative** — on a fresh COPY (`withMutatedCopy`, never the
   shared scaffold), apply ONE known-violation mutation, run ONLY that
   check, assert NON-ZERO exit. Different exit codes between Phase 2 and
   Phase 3 prove the gate works. `negativeCheck` throws if the mutation
   exits 0 — never silence that.

Four documented exemptions: `performance:lighthouse` (env-sensitive),
`osv-scan` (needs live CVE DB), `gco-doctor` (its negative IS the
placeholder lifecycle), and `expo-doctor` (mobile — needs the live Expo
registry; version-drift decays a pinned negative fixture exactly like
`osv-scan`, and it is `pnpm dlx` not a scaffolded script, so §6.6 treats it as
infra). The mobile suite additionally documents scope exemptions for native
builds / Maestro E2E / store submission (external services + macOS host +
emulator — verified in Phase 9). Don't add more without writing down why —
the full rationale for each lives in the owning acceptance test header
(`t3-mobile-checks.acceptance.test.ts` for the mobile set).

## Tiering — match cost to coverage

- **T1 — structural, seconds, no install.** Dangling refs, compose config,
  lefthook glob sanity, CI command mapping. Iterates ALL scenarios — broad
    + cheap is exactly the right tradeoff here.
- **T2 — install + typecheck, minutes.** Runs `pnpm install` +
  `tsc --noEmit` + `go build` + `drizzle-kit check` against the SHARED
  scaffolds only (root-only + full-multi-stack).
- **T3 — full execution, slow.** Real eslint/vitest/playwright/axe/
  semgrep/lefthook against the SHARED scaffolds. Phase 3 mutators run
  against throwaway copies.

## Architecture — two shared scaffolds, not 13

`global-setup.ts` pre-builds:

- `root-only` — absence sentinel (scaffolder works with NOTHING selected)
- `full-multi-stack` — the superset (2 frontends + 2 workers + 2 Go services
    + 2 D1 + 2 postgres). Per-instance §6.7 assertions point at its named
      instances — F5/F13/F15 (port collision, CI concurrency, unbound-DB
      discoverability) all fire here.

T1 still iterates all 12 §9 scenarios (it's free). T2/T3 read from
globalSetup via `loadSharedScaffolds()` and pay zero install cost per file.

**Read-only contract**: tests must NOT mutate the shared scaffolds' sources/
configs/package.json. Phase 3 negatives copy via `withMutatedCopy` and
mutate the copy. Idempotent artifacts (`dist/`, codegen output) are
tolerated.

## When you add X to the scaffolder, update the suite like this

| You added…                                               | Do this                                                                                                                                                                                                                                                                                                                                                                                 |
|----------------------------------------------------------|-----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| **New component type**                                   | Add it to `full-multi-stack` (×2 if it can be multi-instance — most things can) in `scenarios.ts`. Add per-instance check assertions in the matching T3 file (`workerChecks`-style helper). If T1 has scenario-shape assumptions, extend them.                                                                                                                                          |
| **New database type**                                    | Same as component — add 2× to `full-multi-stack`. Add T2 check (typecheck / db-check) and T3 check coverage. Verify the live-stack docker compose still comes up.                                                                                                                                                                                                                       |
| **New T1 structural rule**                               | Iterate `SCENARIOS` in a new test file under `acceptance/tests/t1-*`. Cheap; broad coverage is the goal.                                                                                                                                                                                                                                                                                |
| **New T2 typecheck/build target**                        | Add a `workItemsFor()` row in `t2-install-and-typecheck.acceptance.test.ts`. Phase 2 must include a no-op proof (>0 source files, dist/ non-empty, etc.). Phase 3 needs a one-line mutation that the type/build system catches.                                                                                                                                                         |
| **New T3 check (lint/test/scan/codegen)**                | Add Phase 2 + Phase 3 in the relevant T3 file. Phase 2 MUST parse the check's own output to prove non-vacuity (use the helpers in `harness/t3.ts`: `countEslintFiles`, `countTotalTests`, `countSemgrepScanned`, `countFilesRecursive`, etc.). Phase 3 MUST inject the specific bug class the check claims to catch — write the mutation in `harness/t3-mutations.ts` and reference it. |
| **New lefthook hook**                                    | Add an entry to the hook table in `t3-lefthook.acceptance.test.ts`. Per §6.5 you need: a CLEAN payload that satisfies the hook's rules, a VIOLATING payload it must block on, a NON-matching path it must skip on, and (for `--fix` hooks) a malformed-but-fixable payload that gets re-staged. Run the protocol on BOTH `create` and `add` modes — D7 drift is add-path-only.          |
| **New CI step / workflow**                               | The §6.6 mapping check picks up scripts automatically; verify `t3-ci-execution`'s 40-step loop catches your step. If your step needs prereq state (codegen, browsers, docker login), add the setup to the file's `beforeAll`.                                                                                                                                                           |
| **New scaffolder shape variation (e.g. a binding type)** | Add a §9-style scenario to `SCENARIOS` so T1 catches per-shape conditional-generation bugs. Don't add it to T2/T3 unless it exercises a genuinely new code path.                                                                                                                                                                                                                        |

## Anti-patterns — DO NOT do these

- **Don't relax assertions to make a test pass.** If Phase 3 doesn't fail
  the check, the check doesn't catch what it claims. The fix goes in the
  check or the scaffold, never the assertion.
- **Don't mark a real failure as `skip` / `xfail` / `it.todo`.** Either fix
  the underlying issue or document the exemption with the same rigor as
  the three §6.4 exemptions above.
- **Don't drop the no-op proof.** A check that runs against zero files and
  exits 0 is a false pass. Parse the reporter output; assert > 0.
- **Don't shrink `full-multi-stack` to dodge a failure.** It's the superset
  on purpose — single-instance scenarios can't catch F5/F13/F15-style
  multi-instance bugs.
- **Don't mutate the shared scaffold directly.** Use `withMutatedCopy`. A
  shared-scaffold pollution will silently corrupt every later test in the
  run.
- **Don't add Phase 2 without Phase 3.** A positive without a negative is
  exactly the vacuous-pass shape the suite was built to catch.

## Verify before opening a PR

```bash
# Fast typecheck + unit tests (always)
pnpm -C tools/create-gco-app build && pnpm -C tools/create-gco-app test

# T1 — seconds (always)
pnpm -C tools/create-gco-app vitest run --config vitest.acceptance.config.ts \
  acceptance/tests/t1-

# T2 — ~6 min (always; covers your check across both shared scaffolds)
pnpm -C tools/create-gco-app vitest run --config vitest.acceptance.config.ts \
  acceptance/tests/t2-

# T3 — the specific file your change touches (~10-30 min)
pnpm -C tools/create-gco-app vitest run --config vitest.acceptance.config.ts \
  acceptance/tests/t3-<scope>-checks

# Full T3 — ~50 min (before declaring "done")
pnpm -C tools/create-gco-app vitest run --config vitest.acceptance.config.ts \
  acceptance/tests/t3-
```

For T1-only iteration set `GCO_SKIP_SHARED_SCAFFOLDS=1` to skip
globalSetup's pre-install (~22s saved per run).

## Deliverable

A PR that:

- adds tests for every new emitted check (Phase 2 + Phase 3 + no-op proof)
- updates `full-multi-stack` if you added a multi-instance dimension
- keeps T1 broad, T2/T3 read-only on shared scaffolds
- runs the full T3 suite green locally before merge (lefthook fixture bugs
  and the live-stack docker-build cascade are pre-existing — separate
  triage items; flag if any NEW failure surfaces)
