---
description: "Create a new gco project using the scaffold generator CLI"
---

# Scaffold a New Project

**Last Updated:** 2026-05-06

## When to Use

When starting a new project on the gco stack. This replaces the old "clone the template repo" approach.

## Interactive Mode

```bash
npx @galanov-and-co/create-gco-app create
```

Prompts for: project name, GitHub org, root domain, component selection (frontend/worker/go),
database selection (d1/postgres), and whether to include e2e tests. Runs `pnpm install` and `git init` automatically.

## Non-Interactive Mode

```bash
npx @galanov-and-co/create-gco-app create <project-name> \
  --org galanov-and-co \
  --domain my-product.dev \
  --frontend main \
  --worker api \
  --go api \
  --d1 main \
  --postgres main \
  --no-e2e
```

`--frontend`, `--worker`, `--go` flags select components. `--d1` and `--postgres` flags select DB resources.
All flags are repeatable for multiple entries of the same type. Use `--no-install` to skip `pnpm install`, `--no-git` to skip `git init`.

## What Gets Created

- Root config files: `package.json`, `pnpm-workspace.yaml`, `lefthook.yml`, `compose.yaml`, `.mcp.json`,
  `CLAUDE.md`, `.claude/`, `.codex/`, `docs/`
- One directory per selected component (e.g. `frontend/main/`, `edge/workers/api/`)
- Per-component GitHub Actions workflows in `.github/workflows/`
- Root CI workflows, Release Please config, Renovate config
- e2e scaffold in `e2e/` (if selected)

## After Scaffolding

```bash
cd <project-name>
pnpm install        # if --no-install was used
git init && git add . && git commit -m "chore: initial scaffold"
```

Then follow `how-to/setup.md` to configure secrets and deploy targets.

## Adding Components Later

```bash
npx @galanov-and-co/create-gco-app add worker notifications
npx @galanov-and-co/create-gco-app add go payments
```

## Adding DB Resources Later

```bash
# Add a new D1 or Postgres database
npx @galanov-and-co/create-gco-app add database d1 analytics
npx @galanov-and-co/create-gco-app add database postgres billing

# Add a named schema to an existing database
npx @galanov-and-co/create-gco-app add schema analytics events
```

## Updating the Scaffold

When create-gco-app releases a new version, run `npx @galanov-and-co/create-gco-app update` from the
project root. See `how-to/ai/update-scaffold.md` for the full update workflow.
