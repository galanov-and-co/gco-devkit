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

Prompts for: project name, GitHub org, root domain, component selection (frontend/worker/backend/d1),
and whether to include e2e tests. Runs `pnpm install` and `git init` automatically.

## Non-Interactive Mode

```bash
npx @galanov-and-co/create-gco-app create <project-name> \
  --org galanov-and-co \
  --domain my-product.dev \
  --frontend main \
  --worker api \
  --backend api \
  --no-e2e
```

All `--frontend`, `--worker`, `--backend`, `--d1` flags are repeatable for multiple components of the
same type. Use `--no-install` to skip `pnpm install`, `--no-git` to skip `git init`.

## What Gets Created

- Root config files: `package.json`, `pnpm-workspace.yaml`, `lefthook.yml`, `compose.yaml`, `.mcp.json`,
  `CLAUDE.md`, `.claude/`, `.codex/`, `docs/`
- One directory per selected component (e.g. `frontend/main/`, `cloudflare/workers/api/`)
- Per-component GitHub Actions workflows in `.github/workflows/`
- Root CI workflows, Release Please config, Dependabot config
- e2e scaffold in `e2e/` (if selected)

## After Scaffolding

```bash
cd <project-name>
pnpm install        # if --no-install was used
git init && git add . && git commit -m "chore: initial scaffold"
```

Then follow `docs/core/how-to/setup.md` to configure secrets and deploy targets.

## Adding Components Later

```bash
npx @galanov-and-co/create-gco-app add worker notifications
npx @galanov-and-co/create-gco-app add backend payments
```

## Updating the Scaffold

When create-gco-app releases a new version, run `npx @galanov-and-co/create-gco-app update` from the
project root. See `docs/core/how-to/ai/update-scaffold.md` for the full update workflow.
