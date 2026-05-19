# Scaffold Migration Context

`tools/create-gco-app` is the new project bootstrapping tool for GCO projects. It is
intended to replace the previous workflow where a new project was started by
copying the legacy project template repository and customizing it by hand.

The legacy template remains an important parity baseline during the migration:
it represents behavior, configuration, scripts, documentation, CI/CD wiring,
local development workflow, and dependency policy that existing projects already
relied on. The newly scaffolded app does not need to be text-identical to the
legacy template, but it should preserve the same intended behavior unless a
difference is explicitly intentional.