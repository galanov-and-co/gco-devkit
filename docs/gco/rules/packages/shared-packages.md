---
description: "Shared package rules, peer dependency model, and consumption patterns"
---
# Shared Packages

**Last Updated:** 2026-05-17

---

## 1. Package Structure

**External packages** (config + tooling) live in the [gco-devkit](https://github.com/galanov-and-co/gco-devkit)
monorepo and are published to GitHub Packages under the `@galanov-and-co/` namespace.

**Internal packages** in `packages/` are project-specific (e.g., `packages/openapi/` for schema definitions and
generated client code).

**Naming Convention:**

- External devkit packages: `@galanov-and-co/config-{tool}` (configs), `@galanov-and-co/{tool}` (tooling)
- D1 DB resource packages use namespace `@d1/` in workspace `edge/d1/*` (for example, `@d1/main`). Each schema is a subpath export: `@d1/<db>/schema/<schema>`.
- Postgres DB resource packages use namespace `@postgres/` in workspace `server/postgres/*` (for example, `@postgres/main`). These are not added to `pnpm-workspace.yaml` as they are Go-managed runtime resources; the `package.json` provides `db:migrate:*`, `db:status`, and `db:new` scripts.

**Workspace Configuration:**

See `pnpm-workspace.yaml` for all workspace patterns (`packages/*`, `edge/d1/*`, etc.).

**Package Contents:**

- `package.json` with dependencies (peer deps for configs, regular deps for tooling)
- Main file (`index.json`, `index.js`, or executable scripts)
- `README.md` with usage documentation

---

## 2. Dependency Management

Config packages declare peer dependencies only. Consuming packages install actual tool versions.

| Layer             | Responsibility                        | Example                                                                         |
|-------------------|---------------------------------------|---------------------------------------------------------------------------------|
| Config package    | `peerDependencies` only               | `"prettier": "^3.0.0"`                                                          |
| Consuming package | Actual dependency + versioned ref     | `"@galanov-and-co/config-prettier": "latest"`<br>`"prettier": "^3.8.1"`         |
| Internal package  | Actual dependency + workspace ref     | `"@packages/openapi": "workspace:*"`                                            |

**Protocol:** Use `workspace:*` only for internal packages in this repo. External devkit packages use version ranges (`latest` or `^x.y.z`).

---

## 3. Consumption Pattern

Shared packages provide base configuration with extension and override capabilities. Implementation varies by tool.

| Method               | When to Use                          |
|----------------------|--------------------------------------|
| **Direct Reference** | No domain-specific config needed     |
| **Extension**        | Domain-specific plugins/overrides    |
| **Hybrid Extension** | Combine framework + monorepo configs |

**Extension methods specifics can vary by the tool**
---

## 4. Adding New Shared Packages

For project-specific internal packages (rare):
1. **Create package:** `mkdir -p packages/{package-name}` + `package.json`, main file, `README.md`
2. **Add dependency:** `"@packages/{package-name}": "workspace:*"` in consuming package
3. **Use package:** Reference in config file (configs) or import in code (utilities)

For shared devkit packages, add them to [gco-devkit](https://github.com/galanov-and-co/gco-devkit) and publish.

For the canonical list of shared packages, browse the project's `packages/README.md` (path relative to the project root).
