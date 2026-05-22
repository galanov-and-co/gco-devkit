I need a comprehensive parity audit of `create-gco-app` across all component
configurations, building on the methodology and exemplar from the root-only audit we
already completed.

## Required reading (load these first)

1. **Migration context:** `/Users/agalanov/Code/gco-devkit/docs/devkit/tmp/scaffold-migration-context.md`
2. **Parity-review prompt template:**
   `/Users/agalanov/Code/gco-devkit/docs/devkit/tmp/scaffold-parity-comparison-prompt.md`
3. **Exemplar (style + structure target):**
   `/Users/agalanov/Code/gco-devkit/docs/devkit/tmp/create-gco-app-root-only-parity-review-2026-05-21.md`
   — match its tone, severity/classification taxonomy, table conventions, and lean
   prose. It covered only root-only; this audit covers everything.
4. **Scaffolder generator source:** `/Users/agalanov/Code/gco-devkit/tools/create-gco-app/`
5. **Legacy template (baseline where applicable):** `/Users/agalanov/Code/new-project-template/`

## Goal

Produce one lean doc at
`/Users/agalanov/Code/gco-devkit/docs/devkit/tmp/create-gco-app-full-parity-audit-<YYYY-MM-DD>.md`
containing all gaps observed across the scenario matrix, grouped by theme with
scenario tags, plus mitigation options per finding. No "Resolution (decided …)" blocks
— decisions happen later in a collaborative pass.

## Tooling reality check

- The scaffold generator CLI is `pnpm -C tools/create-gco-app dev …` (the `dev`
  subcommand), but its only children are `use-local-deps` and `use-published-deps`.
  **There is no `dev check` command.** Don't invoke one.
- The dev scaffold script is `pnpm -C tools/create-gco-app scaffold:dev -- --components <spec>`.
  It overwrites `tools/create-gco-app/.scaffolded-dev-app/` each run.
- The compliance checker is `@galanov-and-co/gco-doctor`. From any cwd run:
  `( cd <scaffold-dir> && node /Users/agalanov/Code/gco-devkit/tools/gco-doctor/dist/cli.js )`.
  It reads `.gco.spec.json` from cwd and works without `pnpm install` in the scaffold.
- Make sure `tools/gco-doctor/dist/` is built before the audit:
  `pnpm -C tools/gco-doctor build`. The `scaffold:dev` script already builds devkit
  tools on each run, so this is usually fresh.

## Scenario matrix

Scaffold each via `pnpm -C tools/create-gco-app scaffold:dev -- --components <spec>`.
The dev scaffold tool overwrites `.scaffolded-dev-app/` each run, so **copy the output
into a per-scenario directory immediately after each scaffold**, e.g.:

```bash
pnpm -C tools/create-gco-app scaffold:dev -- --components <spec>
rsync -a --delete tools/create-gco-app/.scaffolded-dev-app/ \
  /tmp/gco-parity-audit/<scenario-slug>/
```

Then iterate. Cover these 13 scenarios at minimum:

| Slug            | `--components` spec                           | Has legacy baseline?  |
|-----------------|-----------------------------------------------|-----------------------|
| root-only       | `none`                                        | yes (root only)       |
| single-worker   | `worker:api`                                  | yes (workers/api)     |
| worker-plus-d1  | `worker:api,d1:main`                          | yes                   |
| multi-worker    | `worker:api,worker:edge`                      | no — consistency only |
| go-only         | `go:api`                                      | yes (backend/api)     |
| multi-go        | `go:api,go:worker`                            | no — consistency only |
| frontend-only   | `frontend:main`                               | yes (frontend)        |
| multi-frontend  | `frontend:main,frontend:admin`                | no — consistency only |
| single-postgres | `go:api,postgres:main`                        | yes (backend + pg)    |
| multi-postgres  | `go:api,postgres:main,postgres:analytics`     | no — consistency only |
| one-schema-d1   | `worker:api,d1:main`                          | yes                   |
| multi-schema-d1 | `worker:api,d1:main,d1:audit`                 | no — consistency only |
| full-stack      | `frontend:main,worker:api,go:api,d1:main,e2e` | yes (closest match)   |

Add scenarios if you uncover meaningful gaps in the matrix while working
(e.g. `e2e`-only). Don't expand beyond ~16 total — keep the audit tractable.

## Method (per scenario)

For each scenario, in order:

1. Scaffold and copy to `/tmp/gco-parity-audit/<slug>/`.
2. Run lightweight checks (don't `pnpm install` — too slow at this scale):
    - `( cd /tmp/gco-parity-audit/<slug> && node /Users/agalanov/Code/gco-devkit/tools/gco-doctor/dist/cli.js )`
    - `docker compose -f /tmp/gco-parity-audit/<slug>/compose.yaml config` (if compose.yaml exists)
    - Static inspection of every generated file: `package.json`, `pnpm-workspace.yaml`,
      `lefthook.yml`, `compose.yaml`, `.github/workflows/*`, `.gco.spec.json`, plus all
      component dirs (`frontend/<name>/`, `edge/workers/<name>/`, `server/<name>/`,
      `edge/d1/<name>/`, etc.).
3. Compare against legacy where applicable (use the table above to know when).
4. For multi-instance scenarios: audit **internal consistency** — uniqueness of names,
   ports, paths, GHCR image refs, wrangler bindings, workspace entries, etc. Look for
   collisions, hardcoded singletons, "first instance wins" bugs.
5. Capture findings into a working notes file. Don't write to the final doc yet.

## Double-check pass

After completing all scenarios, run a **second pass** before drafting the final doc:

- Re-scaffold 2–3 scenarios at random and verify your earlier notes match (catches
  drift if you mis-recorded anything).
- For each finding, confirm scenario applicability is correct — under-tagging is worse
  than over-tagging.
- Cross-check against the root-only review (`...root-only-parity-review-2026-05-21.md`)
  — anything it caught that you didn't observe in the same scenario is a red flag.

## Subagent usage

- Use **parallel subagents** for independent inspection work: e.g., one subagent per
  ~3 scenarios doing file inventory + initial findings, all dispatched in a single
  message. Don't have them all scaffold (the dev scaffold tool can only have one
  `.scaffolded-dev-app/` at a time) — scaffold serially, then dispatch analysis in
  parallel against the per-scenario copies.
- Use a subagent for the second-pass verification on a sampled subset.
- Don't use subagents for the final consolidation/doc-writing — keep that in your
  main context so you can think holistically about deduplication.

## Output doc shape

Match the exemplar's lean style. Structure:

1. **Summary** — 4–6 lines: what's solid, what's gappy at a glance, biggest themes.
2. **Scenario matrix actually audited** — table with slug, command, baseline status,
   and 1-line "verdict" (clean / minor gaps / major gaps).
3. **Findings** — grouped by theme (e.g. "Script wiring", "Lefthook hooks",
   "Workflow generation", "Internal consistency in multi-instance"), each finding:
    - Severity (Critical/High/Medium/Low) · Classification (Likely gap / Intentional
      change / Needs decision / Benign drift)
    - **Scenarios affected:** comma-list of slugs
    - **Where:** file paths + line numbers in scaffold output + template source
    - **Difference / observation:** concise
    - **Why it matters:** behavioral/UX/maintenance impact
    - **Mitigation options:** 2–3 numbered options with tradeoffs, no recommended choice
4. **Intentional differences observed** — short list, scenario-tagged where relevant.
5. **Open questions** — items requiring product/architecture input.
6. **Verification commands** — copy-pastable bash for reproducing the scaffolds and
   the spot-checks.

**Lean discipline:**

- No restatement of background already in the migration-context doc.
- One finding per real problem; consolidate when the same gap appears across scenarios.
- Prefer tables for matrices.
- Cut narrative paragraphs that don't change reader behavior.
- If a section is empty, omit the heading.

## Out of scope

- Don't implement fixes. This is a triage doc.
- Don't re-litigate decisions already locked in by the root-only review.
- Don't audit per-facet things the legacy template doesn't have AND that aren't
  multi-instance (e.g. don't invent new categories — stick to the scenario matrix).
- Don't run full `pnpm install` / `pnpm quality:local` per scenario (too slow). Stop
  at static inspection + the lightweight checks listed above.

Start by reading the four required-reading files, then plan the scaffold sequence,
then execute. Ask me clarifying questions only if a scenario's intent is genuinely
ambiguous after reading the migration context.