I want you to perform a parity comparison between a newly scaffolded app and the
legacy project template. The goal is to catch anything that slipped through the
migration from the old project template to `create-gco-app`.

Use the migration context in
`/Users/agalanov/Code/gco-devkit/docs/tmp/scaffold-migration-context.md`.

## Context

<NEW_SCAFFOLDED_APP_PATH> = /Users/agalanov/Code/gco-devkit/tools/create-gco-app/.scaffolded-dev-app
<LEGACY_TEMPLATE_PATH> = /Users/agalanov/Code/new-project-template
<SCENARIO> = Root-only scaffold, no components
<KNOWN_INTENTIONAL_DIFFERENCES> =
- New scaffold may contain local `@galanov-and-co/*` `pnpm.overrides` when generated in dev mode.
- New scaffold uses generated catalog dependency specs.
- Project identity values may differ.

Examples for `<SCENARIO>`:

- Root-only scaffold, no components
- One worker: `worker:api`
- One worker plus D1: `worker:api,d1:main`
- One Go service: `go:api`
- One frontend: `frontend:main`
- Full stack: `frontend:main,worker:api,go:api,d1:main,e2e`

## Objective

Compare the two trees and identify meaningful differences in generated project
structure, config, scripts, dependency policy, documentation, CI/CD, local dev
workflow, and tool behavior. Distinguish intentional generator-era differences
from likely migration gaps.

Do not make edits unless I explicitly ask for fixes. This is a review and
triage pass.

## Scope

Focus on:

- Files that exist in one tree but not the other
- Root config files and workspace setup
- `package.json`, `pnpm-workspace.yaml`, `.npmrc`, Renovate, Release Please,
  Lefthook, TypeScript, ESLint, Prettier, Playwright, Docker Compose, MCP, and
  agent docs
- Component-specific files for this scenario
- Script names, command behavior, dependency specs, catalog entries, pnpm
  settings, build approvals, and local dev expectations
- Generated docs and README content
- CI/workflow files and release metadata

Ignore or de-prioritize:

- `node_modules/`, lockfiles, `dist/`, coverage, caches, generated temp files
- Pure formatting churn unless it changes behavior or readability materially
- Expected scaffold identity differences such as project name, domain, org,
  version, generated timestamps, absolute local paths, or local `link:` overrides
- Differences already known to be intentional:
  `<KNOWN_INTENTIONAL_DIFFERENCES>`

## Method

1. First inspect both directory trees and produce a compact file inventory diff.
2. Then compare key root files semantically, not just textually.
3. Then compare scenario-specific component files, if any.
4. Classify every meaningful difference as one of:
    - `Likely gap`: should probably be fixed in `create-gco-app`
    - `Intentional change`: acceptable migration-era difference
    - `Needs decision`: product/architecture choice is unclear
    - `Benign drift`: harmless or low-value difference
5. For each `Likely gap`, suggest the concrete file/template in
   `gco-devkit/tools/create-gco-app` that likely needs to change.

## Output Format

Start with findings, ordered by severity:

- `Severity`: Critical / High / Medium / Low
- `Classification`: Likely gap / Intentional change / Needs decision / Benign drift
- `Where`: file paths in both trees, with line references when useful
- `Difference`: concise description
- `Why it matters`: behavioral or migration impact
- `Suggested action`: exact next step or template likely responsible

Then include:

- `Open questions`: only decisions that cannot be inferred from the repos
- `Intentional differences observed`: short list
- `Suggested verification commands`: commands I can run locally for this scenario

Be strict about migration parity, but do not flag superficial differences unless
they indicate a real behavior, maintenance, or user-experience risk.
