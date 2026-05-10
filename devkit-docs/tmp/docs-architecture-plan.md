# GCO Documentation Architecture Plan

**Status**: Approved design, ready for implementation.
**Last updated**: 2026-05-10

---

## 1. Background

Today, the devkit (`tools/create-gco-app`) scaffolds ~92 markdown files into every new project under
`templates/root/docs/`. Those files cover universal GCO standards (rules, how-tos, overviews) plus AI agent runtime
protocols, all bundled together. Once scaffolded, the project owns its copy and silently drifts from upstream — edits to
a doc in the devkit reach only future projects.

The setup also blends two audiences under one tree: humans browsing in their IDE and AI agents reading via `gco-mcp`.
AI-runtime material (procedural prompts) clutters the human view; human-facing rules require careful scoping for agent
consumption.

This plan reorganizes docs so that universal standards live once in the devkit as a publishable package, project repos
stay lean with only project-specific content, and a shared validator enforces conventions across both corpora.

## 2. Goals

1. Universal GCO docs maintained in **one source of truth**; updates propagate to existing projects.
2. Scaffolded projects contain **only project-specific content**.
3. **Same conventions** enforced on both corpora via a shared validator.
4. **AI-only material** clearly separated by living under `ai/` scopes.

> **Out of scope**: devkit dogfooding (running gco-mcp inside the devkit and treating devkit-docs as a project corpus).
> Defer until a real need arises.

## 3. Final architecture

### 3.1 Repo layout (after migration)

```
gco-devkit/
├── gco-docs/                       # @galanov-and-co/gco-docs (publishable corpus)
│   ├── package.json
│   ├── README.md                   # what this package is, how to consume
│   ├── INDEX.md                    # curated human discovery entrypoint
│   ├── src/
│   │   └── index.ts                # exports docsRoot
│   ├── dist/                       # gitignored, built artifact (compiled index.js)
│   ├── rules/
│   │   ├── _scope.md               # (only if root has files)
│   │   ├── code-style.md
│   │   ├── git.md
│   │   ├── tech-stack.md
│   │   ├── documentation.md
│   │   ├── ai/                     # AI workflow rules (the change protocol)
│   │   │   ├── _scope.md
│   │   │   └── workflow.md
│   │   ├── frontend/
│   │   │   ├── _scope.md
│   │   │   └── styling.md, code-quality.md, ...
│   │   ├── backend/, workers/, devops/, packages/
│   ├── how-to/
│   │   ├── ai/                     # AI procedures (12 files)
│   │   │   ├── _scope.md
│   │   │   ├── bootstrap-mvp.md, code-review.md, commit-message.md, create-pr.md,
│   │   │   ├── execute-plan.md, merge-pr.md, plan.md, quality-check.md,
│   │   │   ├── update-docs.md, update-scaffold.md, validate-animation.md, validate-ui.md
│   │   ├── frontend/, ...
│   └── overview/
│       ├── local-dev-mcp.md        # describes the GCO local MCP (universal)
│       ├── assistant-adapters.md   # describes assistant integration (universal)
│       ├── bootstrap-mvp.md        # describes MVP spec format (universal)
│       ├── frontend/, workers/, devops/, packages/
├── devkit-docs/                    # devkit-internal, NEVER published
│   ├── overview/
│   │   └── repository-structure.md
│   └── planning/                   # devkit's own initiatives
├── packages/
│   └── openapi-toolkit/            # existing
├── tools/
│   ├── gco-docs-check/             # @galanov-and-co/gco-docs-check (validator + schema)
│   ├── gco-mcp/                    # @galanov-and-co/gco-mcp (no internal docs corpus)
│   └── create-gco-app/             # scaffolder
├── .github/workflows/
│   └── gco-project-checks.yml      # reusable CI workflow consumed by projects
└── pnpm-workspace.yaml             # globs include 'gco-docs', existing packages/tools
```

### 3.2 Three corpora, two consumers

- **`gco-docs/`** — universal corpus. Publishable as `@galanov-and-co/gco-docs`. Both humans (browsing the devkit) and
  agents (via gco-mcp) read it.
- **`devkit-docs/`** — devkit-internal documentation (architecture, contribution guide, devkit-specific planning). Never
  published. Read only when working on the devkit itself.
- **Project's local `docs/`** (in each scaffolded project) — project-specific content (rules, how-tos, overviews,
  planning). Read by humans browsing that project and by gco-mcp running in that project.

`gco-mcp` consumes two corpora at runtime: `gco-docs` (via npm dependency) + the project's local `docs/` (via filesystem
scan from `cwd`). It has no internal docs corpus.

### 3.3 Scaffolded project shape (post-migration)

```
my-project/
├── CLAUDE.md, AGENTS.md, .mcp.json, .claude/   # unchanged
├── docs/
│   ├── INDEX.md            # curated entrypoint for humans
│   ├── README.md           # one-paragraph orientation
│   ├── rules/              # project-specific rules
│   │   └── ai/             # (only if project has its own AI procedures)
│   ├── how-to/
│   ├── overview/
│   └── planning/
└── ...
```

No `core/` (lives in gco-docs). No `product/` wrapper. AI-specific project docs (rare) live under `rules/ai/`,
`how-to/ai/`, `overview/ai/`.

## 4. Component specifications

### 4.1 `gco-docs/` package

**Purpose**: universal GCO documentation corpus, published as `@galanov-and-co/gco-docs`.

**`package.json` shape**:

```json
{
  "name": "@galanov-and-co/gco-docs",
  "main": "dist/index.js",
  "type": "module",
  "exports": {
    ".": "./dist/index.js"
  },
  "files": [
    "dist",
    "rules",
    "how-to",
    "overview",
    "INDEX.md",
    "README.md"
  ],
  "scripts": {
    "build": "tsc",
    "test": "gco-docs-check .",
    "prepublishOnly": "pnpm build && gco-docs-check ."
  },
  "devDependencies": {
    "@galanov-and-co/gco-docs-check": "workspace:*"
  }
}
```

**Resolver in `src/index.ts`**:

```ts
import {fileURLToPath} from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
// Compiled: dist/index.js → docsRoot is package root (parent of dist/)
// In dev with workspace link, same resolution holds.
export const docsRoot = path.resolve(here, '..');
```

No build-time manifest generation. Consumers (gco-mcp) walk `docsRoot` at runtime — same pattern the current scanner
already uses. Markdown files ship in the package via the `files` array.

**Versioning**: standard release-please conventional commits. `feat!:` or `BREAKING CHANGE:` triggers major bump.

### 4.2 `tools/gco-docs-check/` (validator)

**Purpose**: validate documentation conventions across all corpora.

**Package**: `@galanov-and-co/gco-docs-check`

**Bin**: `gco-docs-check [path]` (default = cwd; otherwise validate the given root)

**Layout**:

```
tools/gco-docs-check/
├── package.json
│   bin: { "gco-docs-check": "./dist/cli.js" }
├── src/
│   ├── schema.ts          # Zod schemas — single source of truth
│   ├── validate.ts        # validateDocs(root) → Issue[]
│   ├── cli.ts             # bin entry; supports --format=json
│   └── index.ts           # re-exports schema + validate for programmatic use
└── tests/                 # fixture-based unit tests
```

**Output formats**:

- Default: human-readable text (file path, line, severity, message).
- `--format=json`: array of `{path, line?, severity, code, message}`.

**Consumers**:

- `gco-docs`: devDep; runs in `pnpm test` and `prepublishOnly`.
- `gco-mcp`: imports schema for typing only.
- Scaffolded projects: devDep; lefthook pre-push entry.

**Validation rules**: see Section 5.

### 4.3 `tools/gco-mcp/` (updates)

**Changes**:

1. **No internal docs corpus.** Remove any `src/docs/` if present. AI workflow protocols are read from
   `gco-docs/rules/ai/` and `gco-docs/how-to/ai/` (via the gco-docs dependency).
2. **New dependency**: `@galanov-and-co/gco-docs` (regular runtime dep; consumed via
   `import { docsRoot } from '@galanov-and-co/gco-docs'`).
3. **Loader behavior**: scan two corpora at every MCP startup (no cached manifest, matches current scanner pattern):
    - Universal core — from `gco-docs`'s `docsRoot`
    - Project-specific — from `process.cwd() + '/docs'`
4. **`projectGuide()` response**:
    - Inlines `rules/ai/workflow.md` from gco-docs (the always-on protocol).
    - States precedence rule: *"Where project-specific rules contradict universal core, project-specific takes
      precedence."*
    - Lists the catalog in two labeled sections: `Universal core` and `Project-specific`.
5. **`docsIndex()` response**: same two-section catalog format. Sample shape:
   ```
   ## Universal core
   ### rules/
   - rules/code-style.md — <description>
   - rules/git.md — <description>
   #### rules/frontend (<scope description from _scope.md>)
   - rules/frontend/styling.md — <description>
   ...
   ### how-to/
   ...

   ## Project-specific
   ### rules/
   - rules/api/billing.md — <description>
   ...
   ```
6. **`docs([paths])` behavior**:
    - Resolves each path against both sources independently.
    - If a path exists in only one source, returns that document with the source-labeled header.
    - If the same path exists in both, returns **both** documents (concatenated), each with its own source-labeled
      header. Agent applies the precedence rule from `projectGuide`/`workflow.md`.
    - Wire format example for a path present in both:
      ```
      > Source: `rules/git.md` (source: core)
 
      <core content>
 
      > Source: `rules/git.md` (source: project)
 
      <project content>
      ```
    - **Miss hints preserved**: when a path doesn't resolve, the existing scanner emits "Available scopes: …" / "
      Available files in X: …" hints to help agents self-correct. This behavior carries over unchanged.
7. **Local dev workflow** (gco-docs ↔ gco-mcp): pnpm workspace symlinks `node_modules/@galanov-and-co/gco-docs` to
   `gco-devkit/gco-docs/`. Edits to gco-docs markdown are reflected on the next gco-mcp startup with no rebuild — the
   runtime scan picks them up directly.

### 4.4 `devkit-docs/`

**Purpose**: documentation specific to the devkit itself.

Renamed from existing `/docs/`. Same content shape (overview/, planning/), unchanged except for location.

Not published. Not consumed by any package. Read by humans (and agents working on the devkit) directly.

### 4.5 `tools/create-gco-app/` (scaffolder updates)

**Template changes** under `templates/root/`:

- **Remove** `templates/root/docs/core/` entirely.
- **Drop** the `product/` wrapper — content sits directly under `templates/root/docs/`.
- **Resulting scaffolded `docs/` shape**: `INDEX.md`, `README.md`, `rules/` (empty or minimal), `how-to/` (empty or
  minimal), `overview/` (empty or minimal), `planning/` (empty).

**Scaffolded `package.json`** — adds:

- `"@galanov-and-co/gco-docs-check": "<version>"` to `devDependencies`.

**Scaffolded `lefthook.yml`** — adds pre-push block:

```yaml
pre-push:
  commands:
    scaffold-check:
      run: pnpm exec create-gco-app check
    docs-check:
      run: pnpm exec gco-docs-check ./docs
```

**Scaffolded `.github/workflows/gco-project-checks.yml`** (new caller, templated):

```yaml
on:
  pull_request:
  push:
    branches: [ main ]

jobs:
  checks:
    uses: <%= it.org %>/gco-devkit/.github/workflows/gco-project-checks.yml@main
```

**Scaffolded `CLAUDE.md` / `AGENTS.md`**: unchanged in essence — they already point at gco-mcp via `projectGuide()`.
Tweak language so it's accurate for the new flow (no reference to `docs/core/`).

### 4.6 CI workflow

**Reusable workflow at devkit `.github/workflows/gco-project-checks.yml`**:

```yaml
on:
  workflow_call:

jobs:
  checks:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: pnpm/action-setup@v4
      - uses: actions/setup-node@v4
        with:
          node-version: '<configured>'
          cache: pnpm
      - run: pnpm install --frozen-lockfile
      - run: pnpm exec create-gco-app check
      - run: pnpm exec gco-docs-check ./docs
```

Updates to check logic land once in the devkit and flow to all projects on next CI run. No re-scaffolding required.

## 5. Document conventions and validator rules

### 5.1 Directory structure

```
{rules,how-to,overview}/
  ├── {category-root-files}.md     # files at category root (e.g., rules/code-style.md)
  └── {scope}/                     # scope subdir (e.g., rules/frontend/)
      ├── _scope.md                # required: describes the scope
      └── {scope-files}.md
```

- Allowed top-level dirs: `rules/`, `how-to/`, `overview/`. Project docs additionally allow `planning/`.
- Allowed nesting: one scope subdir under each category. No deeper nesting.
- `ai/` is treated as a regular scope subdir under any category. AI-specific procedures live under `rules/ai/`,
  `how-to/ai/`, `overview/ai/`.

### 5.2 Frontmatter schema

```yaml
---
description: <required, non-empty string, 10-200 chars>
project-guide-inline: <optional, boolean, default false>
---
```

- `description` is required for every `.md` file (including `_scope.md`).
- `project-guide-inline: true` marks docs whose content is inlined directly into `projectGuide()` output. Subject to
  token budget.
- Field name uses kebab-case to match existing files (no migration churn).
- No `audience` field — AI specificity is signaled by location (under `ai/` scope).
- Unknown fields trigger a warning (catches typos like `descritpion`).

### 5.3 Cross-references

- Internal references via `docs([...])` paths must resolve to actual files.
- Relative markdown links (`[x](../y.md)`) must resolve.
- Frontmatter `related: [path]` entries (if used) must resolve.

### 5.4 Token budget

- Files marked `inlineInProjectGuide: true` together must total ≤ 2000 tokens.
- Total `projectGuide()` response should not exceed 6000 tokens (warn).

### 5.5 Full check list

| #                   | Check                                                                                                                                                                 | Severity |
|---------------------|-----------------------------------------------------------------------------------------------------------------------------------------------------------------------|----------|
| **Structural**      |                                                                                                                                                                       |          |
| 1                   | Top-level dirs are only `rules/`, `how-to/`, `overview/` (plus `planning/` in project)                                                                                | error    |
| 2                   | Scope subdirs are directly under category, no deeper nesting                                                                                                          | error    |
| 3                   | Every scope **subdirectory** (under a category) contains a `_scope.md`. Files at category root do not require a category-level `_scope.md`.                           | error    |
| 4                   | Scope dir names are kebab-case                                                                                                                                        | error    |
| 5                   | Filenames are kebab-case + `.md` extension                                                                                                                            | error    |
| 6                   | Files at category root (no scope) are allowed                                                                                                                         | n/a      |
| 7                   | No `core/` or `product/` wrapper directories anywhere                                                                                                                 | error    |
| 8                   | Each top-level category (`rules/`, `how-to/`, `overview/`) contains at least one `.md` file (smoke check; catches an empty corpus that would otherwise pass silently) | warn     |
| **Frontmatter**     |                                                                                                                                                                       |          |
| 9                   | Every `.md` has YAML frontmatter                                                                                                                                      | error    |
| 10                  | `description` present, non-empty                                                                                                                                      | error    |
| 11                  | `description` length 10–200 chars                                                                                                                                     | warn     |
| 12                  | `project-guide-inline: bool` if present is well-typed                                                                                                                 | error    |
| 13                  | No unknown frontmatter fields                                                                                                                                         | warn     |
| **Content**         |                                                                                                                                                                       |          |
| 14                  | File body non-empty (after frontmatter)                                                                                                                               | error    |
| 15                  | First content line is an H1 (`# Title`)                                                                                                                               | warn     |
| 16                  | Files in `rules/` follow `## N. [Rule Name]` heading pattern                                                                                                          | warn     |
| 17                  | `_scope.md` body's first line is non-empty (scope description)                                                                                                        | error    |
| **Cross-reference** |                                                                                                                                                                       |          |
| 18                  | Paths in `docs([...])` references resolve within the same corpus                                                                                                      | error    |
| 19                  | Relative markdown links resolve                                                                                                                                       | error    |
| 20                  | Frontmatter `related: [path]` entries resolve                                                                                                                         | error    |
| **Token budget**    |                                                                                                                                                                       |          |
| 21                  | Sum of `project-guide-inline: true` files ≤ 2000 tokens                                                                                                               | error    |
| 22                  | Estimated `projectGuide()` response ≤ 6000 tokens                                                                                                                     | warn     |

## 6. Discovery flow (agent)

1. **Session start** → SessionStart hook calls `projectGuide()`.
    - Output includes:
        - Project orientation (description, current planning state).
        - Inlined content of `rules/ai/workflow.md` from gco-docs.
        - Precedence rule: *"Where project-specific docs contradict universal core, project-specific takes precedence."*
        - Two-section knowledge catalog: `Universal core` and `Project-specific`.
2. **Task starts** → agent picks contextually based on task scope.
    - Standards work: `docs(['rules/frontend/styling.md', 'rules/frontend/code-quality.md'])`.
    - AI procedures: `docs(['how-to/ai/plan.md'])` or `docs(['how-to/ai/code-review.md'])`.
3. **Re-discovery** → `docsIndex()` returns the two-section catalog.
4. **Fetch** → `docs([paths])`. If a path exists in both sources, returns both with source labels. Agent applies
   precedence rule.

No special prefix in path namespace. `ai/` is a regular scope subdir; paths look like any other (`rules/ai/workflow.md`,
`how-to/ai/plan.md`).

## 7. Migration plan

### 7.1 Devkit migration (in-repo, sequenced)

The devkit itself follows the new structure. Sequence below.

### 7.2 Existing scaffolded projects

Skipped per agreed scope. There are no significant existing projects to migrate; if any appear, manual update is
acceptable.

## 8. Implementation sequence

Each step is independently mergeable. Steps with no listed dependencies can run in parallel.

| # | Step                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Depends on |
|---|--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|------------|
| 1 | Stand up `tools/gco-docs-check` — Zod schema, validator, CLI, fixture tests. No external deps.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | —          |
| 2 | Create `gco-docs/` at devkit root — `package.json`, `src/index.ts` resolver (no manifest, no build-script generator), README.md + INDEX.md skeletons. Add `gco-docs` to `pnpm-workspace.yaml` globs.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | —          |
| 3 | **Move + rewrite docs** from `templates/root/docs/core/` to `gco-docs/`: <br>• `core/rules/*` (incl. `ai/workflow.md`) → `gco-docs/rules/` <br>• `core/how-to/*` (incl. `ai/*` 12 files) → `gco-docs/how-to/` <br>• `core/overview/*` → `gco-docs/overview/` <br>• `core/overview/ai/{local-dev-mcp,assistant-adapters,bootstrap-mvp}.md` → `gco-docs/overview/` (NOT under ai/) <br>• **Rewrite all internal references** in moved files: replace `docs/core/...` paths in `docs([...])` calls and relative markdown links with new corpus-relative paths (e.g., `docs/core/overview/ai/bootstrap-mvp.md` → `overview/bootstrap-mvp.md`). The validator (step 1) catches anything missed. | 1, 2       |
| 4 | (Already done) Existing `/docs/` → `/devkit-docs/` rename. Update any remaining internal references that still point at `/docs/...`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | —          |
| 5 | Update `tools/gco-mcp/`: remove any internal docs corpus; depend on `@galanov-and-co/gco-docs`; rewrite loader for two-source two-section response (runtime scan, no manifest import); update `projectGuide()` and `docsIndex()` formats; update `docs([...])` to return both versions with source-labeled headers when a path exists in both corpora; preserve "Available scopes/files" miss hints.                                                                                                                                                                                                                                                                                       | 1, 2, 3    |
| 6 | Update `gco-docs/rules/ai/workflow.md` and `projectGuide()` output to state the precedence rule explicitly.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | 5          |
| 7 | Slim `tools/create-gco-app/templates/root/docs/`: remove `core/`, drop `product/` wrapper, leave `INDEX.md`, `README.md`, empty `rules/`, `how-to/`, `overview/`, `planning/`. Add `gco-docs-check` to scaffolded `devDependencies`. Add pre-push lefthook entry. Update scaffolded `CLAUDE.md`/`AGENTS.md` if any references to `docs/core/`.                                                                                                                                                                                                                                                                                                                                             | 1, 5       |
| 8 | Add reusable workflow at `.github/workflows/gco-project-checks.yml` (devkit). Add caller workflow template at `tools/create-gco-app/templates/.github/workflows/common/gco-project-checks.yml.eta`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | 7          |
| 9 | Add `gco-docs` and `gco-docs-check` to release-please configuration (devkit root). Standard conventional-commit semver.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | 1, 2       |

After step 9, the devkit is fully migrated and self-consistent. Future scaffolded projects automatically use the new
layout.

### 8.1 Build ordering

Cross-package build/test dependencies:

- `@galanov-and-co/gco-docs-check` builds independently (no workspace deps).
- `@galanov-and-co/gco-docs` test depends on `gco-docs-check`'s built bin (runs `gco-docs-check .`).
- `@galanov-and-co/gco-mcp` build depends on `gco-docs`'s built `dist/index.js` (imports `docsRoot`).

**Mechanism**: pnpm's `-r` (recursive) commands respect topological order based on workspace dependency graph. After
`pnpm install`:

- `pnpm -r build` builds in correct order (gco-docs-check → gco-docs → gco-mcp).
- `pnpm -r test` runs tests in topological order.

No turbo/wireit/nx is needed for this scale. If the dep graph grows, revisit.

## 9. Decisions log (with rationale)

| Decision                                                                                                                                                  | Rationale                                                                                                                                                                                                                               |
|-----------------------------------------------------------------------------------------------------------------------------------------------------------|-----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| `gco-docs` is a **publishable package** (not bundled into gco-mcp)                                                                                        | Independent versioning of content vs. MCP code; future consumers (docs site, other tools) can install standalone.                                                                                                                       |
| `gco-docs/` lives at **devkit root** (not under `packages/`)                                                                                              | Discoverability: humans browse it directly; package metadata is small enough not to clutter.                                                                                                                                            |
| `tools/gco-docs-check` (not under `packages/`)                                                                                                            | It's tooling, not a library. Matches `tools/` convention.                                                                                                                                                                               |
| **Schema lives in `gco-docs-check`** (single source of truth)                                                                                             | Imported by validator, gco-docs build, gco-mcp typing. No duplication.                                                                                                                                                                  |
| **gco-mcp has no internal docs corpus**                                                                                                                   | Simpler architecture; AI workflow material lives in `gco-docs/rules/ai/` and `gco-docs/how-to/ai/`, consumed like any other corpus content.                                                                                             |
| **`ai/` subdir is the only AI-only marker** (no `audience` frontmatter)                                                                                   | Convention via location is sufficient; avoids extra schema complexity.                                                                                                                                                                  |
| **No path prefix** (`core/` / `product/`) in MCP API                                                                                                      | Two-section catalog labels distinguish source; paths stay clean.                                                                                                                                                                        |
| **Same path in both sources returns both** in `docs([...])`                                                                                               | No implicit precedence in the loader; agent applies rule from `projectGuide`/`workflow.md`.                                                                                                                                             |
| **Precedence rule documented in `projectGuide()` + `workflow.md`** only                                                                                   | Two surfaces enough; repeating elsewhere is noise.                                                                                                                                                                                      |
| **Drop `product/` wrapper** in scaffolded projects                                                                                                        | Same shape as gco-docs (`rules/`, `how-to/`, `overview/`); visual consistency.                                                                                                                                                          |
| **`_scope.md` required for scope subdirectories** (back to legacy strictness)                                                                             | Catalog quality; without descriptions, scopes are ambiguous. Category-root files don't need a category-level `_scope.md`.                                                                                                               |
| **`description` non-empty required**                                                                                                                      | Same — catalog needs descriptions.                                                                                                                                                                                                      |
| **Frontmatter field name stays kebab-case** (`project-guide-inline`, not `inlineInProjectGuide`)                                                          | Avoids migration churn across ~78 existing files; the inconsistency with code-side camelCase is isolated to YAML parsing.                                                                                                               |
| **No build-time manifest**; gco-mcp scans `docsRoot` at runtime each startup                                                                              | Matches current scanner behavior; no build-step coupling between gco-docs and gco-mcp; live edits in dev mode flow naturally without rebuild. The manifest was a build-time optimization that introduced more complexity than it saved. |
| **Token budgets enforced** (legacy carryover)                                                                                                             | Prevent `projectGuide()` from blowing context window.                                                                                                                                                                                   |
| **No allowlist of scope names**                                                                                                                           | Premature constraint; new scopes are common; allowlist can be added later as a non-breaking change.                                                                                                                                     |
| **Versioning** via release-please conventional commits                                                                                                    | Standard, no custom infrastructure.                                                                                                                                                                                                     |
| **Pre-push hook** (not pre-commit) for `gco-docs-check`                                                                                                   | Validator is cheap but most commits don't touch docs; pre-push is the right granularity.                                                                                                                                                |
| **CI as a reusable workflow** in devkit, called by projects                                                                                               | One source of truth for check logic; updates flow without re-scaffolding.                                                                                                                                                               |
| **Skip migration for existing scaffolded projects**                                                                                                       | Negligible blast radius; manual update if/when needed.                                                                                                                                                                                  |
| **Devkit dogfooding deferred**                                                                                                                            | Out of scope for this plan; revisit when there's a concrete need to run gco-mcp inside the devkit and treat `devkit-docs/` as a project corpus.                                                                                         |
| **Keep INDEX.md and README.md as separate files**                                                                                                         | Different concerns: README = "what is this package", INDEX = "curated guide to the corpus". Clearer than one file doing both.                                                                                                           |
| **MCP does not read INDEX.md**                                                                                                                            | INDEX is human-only; MCP builds catalogs from filesystem + frontmatter.                                                                                                                                                                 |
| **Overview docs about the system itself** (`local-dev-mcp.md`, `assistant-adapters.md`, `bootstrap-mvp.md`) live in `gco-docs/overview/`, not under `ai/` | They describe universal patterns every GCO project relies on, not AI-only procedures.                                                                                                                                                   |
| **`devkit-docs/` strictly devkit-internal**                                                                                                               | Devkit-specific architectural docs; nothing universal lives here.                                                                                                                                                                       |
| **Build ordering via pnpm topological resolution** (no turbo/wireit)                                                                                      | Workspace dependency graph already encodes the order; `pnpm -r build` does the right thing at this scale.                                                                                                                               |

## 10. Open questions

None. All decisions resolved; implementation can begin.
