# gco-devkit

Shared developer tooling packages, presets, and automation for Galanov & Co projects. Published npm packages use the
`@galanov-and-co` namespace.

## Structure

Configs, reusable packages, tools, and GitHub automation live under `configs/`, `packages/`, `tools/`, and `.github/`.
The repository-structure reference and all shared knowledge now live in the centralized
[`galanov-and-co/gco-wiki`](https://github.com/galanov-and-co/gco-wiki) knowledge hub — see its `wiki/devkit/` section.

> **Knowledge lives in gco-wiki.** The former `docs/gco` corpus and `docs/devkit` docs have been migrated to
> [`galanov-and-co/gco-wiki`](https://github.com/galanov-and-co/gco-wiki). Make knowledge edits there, served in each
> project by the `@galanov-and-co/gco-wiki-mcp` server.

## Published Packages

| Package                                  | Path                             | Description                                                |
|------------------------------------------|----------------------------------|------------------------------------------------------------|
| `@galanov-and-co/config-typescript`      | `configs/typescript/`            | Shared TypeScript base configuration                       |
| `@galanov-and-co/config-eslint`          | `configs/eslint/`                | Shared ESLint configuration for strict TypeScript projects |
| `@galanov-and-co/config-prettier`        | `configs/prettier/`              | Shared Prettier configuration                              |
| `@galanov-and-co/config-playwright`      | `configs/playwright/`            | Shared Playwright configuration for E2E and VRT suites     |
| `@galanov-and-co/config-stylelint`       | `configs/stylelint/`             | Shared Stylelint configurations for GCO web frontends      |
| `@galanov-and-co/eslint-rules`           | `packages/eslint-rules/`         | Custom ESLint plugin for project-specific rules            |
| `@galanov-and-co/i18n`                   | `packages/i18n/`                 | Locale-aware Intl wrappers, BCP 47 tags, capability probe  |
| `@galanov-and-co/issues`                 | `packages/issues/`               | GCO work-tracking verbs (capture, groom, start) as a library with a CLI |
| `@galanov-and-co/llm`                    | `packages/llm/`                  | Vendor-neutral `prompt()` over the Claude Agent SDK and the Codex app-server |
| `@galanov-and-co/agent`                  | `packages/agent/`                | Agents behind one generic core, each harness its own package: `createAgent`, `run()`, routing, the event log |
| `@galanov-and-co/agent-pi`               | `packages/agent-pi/`             | The Pi harness of `@galanov-and-co/agent`, on Node and in a Worker: `pi()` |
| `@galanov-and-co/agent-claude`           | `packages/agent-claude/`         | The Claude harness of `@galanov-and-co/agent`: `claude()` |
| `@galanov-and-co/agent-codex`            | `packages/agent-codex/`          | The Codex harness of `@galanov-and-co/agent`: `codex()` |
| `@galanov-and-co/openapi-toolkit`        | `packages/openapi-toolkit/`      | OpenAPI codegen and client helpers                         |
| `@galanov-and-co/workers-logging`        | `packages/workers-logging/`      | Structured logging helper for Cloudflare Workers           |
| `@galanov-and-co/do-scheduler`           | `packages/do-scheduler/`         | The one owner of a Durable Object's alarm: tasks once or on a cron, in a table it creates itself, retries with backoff |
| `@galanov-and-co/ui`                     | `packages/ui/`                   | The products' shared UI library: today the look as CSS source (tokens, theme, font, base styles, component classes) |
| `@galanov-and-co/mail`                   | `packages/mail/`                 | Hands a mail to gco-mail's queues from any Worker: `mailer`, `fromCustomer`, and `fakeMailer` for tests |
| `@galanov-and-co/failed-queue`           | `packages/failed-queue/`         | Shows a project's failed Cloudflare queues, looks at their messages, and sends them all again |
| `@galanov-and-co/ui-checks`              | `packages/ui-checks/`            | Checks of a website or UI library as Playwright tests: a page check, a screenshot comparison with `main`, and screenshots to review |
| `@galanov-and-co/headless-components`    | `packages/headless-components/`  | UI components that only behave, without a look: a nested menu for keyboard, touch and right-to-left |
| `@galanov-and-co/create-gco-app`         | `tools/create-gco-app/`          | Scaffold generator CLI                                     |
| `@galanov-and-co/start-stack`            | `tools/start-stack/`             | Docker Compose stack orchestration                         |
| `@galanov-and-co/check-stale-overrides`  | `tools/check-stale-overrides/`   | Stale pnpm override checker                                |
| `@galanov-and-co/capture-animation`      | `tools/capture-animation/`       | Browser animation capture utility                          |
| `@galanov-and-co/gco-doctor`             | `tools/gco-doctor/`              | Project compliance and production-readiness checker        |

## Installing a Package

The packages are on GitHub Packages, not on the public npm registry. Add the registry to the project's `.npmrc`:

```ini
@galanov-and-co:registry=https://npm.pkg.github.com
```

and a classic GitHub token with the scope `read:packages` to your own `~/.npmrc`:

```ini
//npm.pkg.github.com/:_authToken=<token>
```

## Publishing Initial Versions

The release workflow (Release Please) handles subsequent releases automatically. For the **initial publish** of each
package, run from the repo root:

```bash
# Authenticate with GitHub Packages first (requires NODE_AUTH_TOKEN or gh auth)
export NODE_AUTH_TOKEN=$(gh auth token)

# Examples
pnpm --filter "@galanov-and-co/config-typescript" publish --no-git-checks
pnpm --filter "@galanov-and-co/create-gco-app" publish --no-git-checks
```

Or from each individual package directory:

```bash
cd tools/create-gco-app && pnpm publish --no-git-checks
```

## Development

```bash
pnpm install
```

## Release Process

Releases are automated via Release Please. Merge conventional commits to `main` to trigger release PRs. Each package
releases independently (`separate-pull-requests: true`).

## Contributing

Contributions from outside Galanov & Co are not open yet.

## Licence

The code is licensed under Apache-2.0; see [LICENSE](LICENSE). The scaffold templates in
[`tools/create-gco-app/templates/`](tools/create-gco-app/templates/) are licensed under MIT-0, so a generated project
owes Galanov & Co no notice. [NOTICE](NOTICE) lists the third-party material this repository carries and its licences.
