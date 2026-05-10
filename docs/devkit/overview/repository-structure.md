# Repository Structure

`gco-devkit` groups reusable project standards by the kind of component they provide:

| Directory      | Purpose                                                                                                                        |
|----------------|--------------------------------------------------------------------------------------------------------------------------------|
| `configs/`     | Shared tool presets and policy configuration, such as TypeScript, ESLint, Prettier, Playwright, and Renovate.                  |
| `docs/gco/`    | Universal GCO documentation corpus (`@galanov-and-co/gco-docs`) consumed by `gco-mcp` at runtime in every scaffolded project.  |
| `packages/`    | Reusable libraries and plugins consumed by generated projects.                                                                 |
| `tools/`       | Executable CLIs, scaffold generators, local automation, and MCP or assistant-facing utilities.                                 |
| `.github/`     | GitHub-required workflows and reusable composite actions. Keep shared actions here so existing `uses:` references stay stable. |
| `docs/devkit/` | Documentation for this devkit repository (architecture notes and planning). Never published.                                   |

`tools/create-gco-app/templates/` stays colocated with `create-gco-app` because those templates are packaged and
released with the scaffold generator. Generated projects may still use their own `packages/` directory; that convention
is separate from this repository's internal layout.
