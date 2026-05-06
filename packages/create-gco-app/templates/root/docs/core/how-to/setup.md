---
description: "Initial project setup — transition from template defaults to a product-specific configuration"
---

# Setup How-To

**Last Updated:** 2026-03-31
**Overview:** [Setup Overview](../overview/setup.md)

---

## Commands

| Command                                   | Purpose                                                      |
|-------------------------------------------|--------------------------------------------------------------|
| `pnpm run setup:apply`                    | Interactive guided setup — prompts which facets to configure |
| `pnpm run setup:apply -- --facet {facet}` | Set up specified facet only                                  |
| `pnpm run setup:check`                    | Verify all configured facets are production-ready            |
| `pnpm run setup:check -- --facet {facet}` | Check specified facet only                                   |

**CLI flags** (passed through to facet scripts):

| Flag             | Effect                                         |
|------------------|------------------------------------------------|
| `--facet <name>` | Target specific facet (repeatable)             |
| `--yes`          | Skip interactive prompts, use provided flags   |
| `--dry-run`      | Preview changes without writing files          |
| `--force`        | Override template guard and re-apply setup     |
| `--show-state`   | Print current facet state and exit |

**Shared setup flags** (collected once by coordinator and forwarded to all facets as `SETUP_*` env vars):

| Flag | Meaning |
|------|---------|
| `--project-name` | Human-readable product name |
| `--project-slug` | Kebab-case project slug |
| `--github-org` | GitHub account/org |
| `--github-repo` | GitHub repository name |
| `--prod-domain` | Production domain (no protocol) |
| `--staging-domain` | Staging domain (defaults to `staging.<prod-domain>`) |
| `--author-name` | Root package author |

---

## When to Use

- **After copying template** — run `pnpm run setup:apply` to bootstrap all facets
- **After adding a new facet** — register in `facets.ts`, run `pnpm run setup:apply -- --facet <name>`
- **In CI** — run `pnpm run setup:check` to verify template values are replaced before deploy

## Facets

- `root` — root metadata, release config, changelog reset, deploy workflow placeholders
- `frontend` — frontend package/env/robots/PSI plus template placeholders in page/layout/config
- `backend` — Go module and import path replacement
- `workers` — package naming (reused as worker and release component), D1 database name replacement, and route domain replacement

---

## Adding a New Facet

1. Create init script at `<facet>/scripts/setup/<facet>-init.ts`
    - Follow patterns in [
      `cloudflare/workers/scripts/setup/workers-init.ts`](../../../cloudflare/workers/scripts/setup/workers-init.ts):
      `parseArgs`, validation loop, state persistence, `--dry-run`, `--force`
    - Use `<FACET>_ROOT` env var for path resolution

2. Create readiness check at `<facet>/scripts/setup/<facet>-readiness-check.ts`
    - Exit 0 on pass, exit 1 on failure, exit 2 when all values are template defaults
    - Follow patterns in [
      `cloudflare/workers/scripts/setup/workers-readiness-check.ts`](../../../cloudflare/workers/scripts/setup/workers-readiness-check.ts)

3. Register in [`utils/setup/facets.ts`](../../../utils/setup/facets.ts) — add entry to `FACETS` array:

   ```
   {
     name: '<facet>',
     dir: '<facet>',
     initScript: 'scripts/setup/<facet>-init.ts',
     readinessScript: 'scripts/setup/<facet>-readiness-check.ts',
     envKey: '<FACET>_ROOT',
   }
   ```

4. State files are centralized in `utils/setup/.bootstrap/` by default
    - Standalone facet execution (outside monorepo coordinator flow) may fall back to `<facet>/.bootstrap/`

5. Add integration tests in `utils/tests/setup/` — cover init (flags, validation, dry-run) and readiness (pass, fail,
   skip)

6. Update `<facet>/README.md` with setup commands

No changes to `coordinator.ts` or `readiness-coordinator.ts` required — they read from the `FACETS` registry.
