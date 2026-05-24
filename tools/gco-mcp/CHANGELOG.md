# Changelog

## [2.0.0](https://github.com/galanov-and-co/gco-devkit/compare/gco-mcp-v1.0.0...gco-mcp-v2.0.0) (2026-05-24)


### ⚠ BREAKING CHANGES

* **gco-mcp:** docs() input paths no longer accept docs/{core|product}/ prefixes. Tools and consumers that build paths must use corpus-relative paths.

### Bug Fixes

* rename project-guide-mcp to gco-mcp and fix naming for GH actions ([3636250](https://github.com/galanov-and-co/gco-devkit/commit/3636250686798d189048f7970abbf1d01b81edb0))


### Code Refactoring

* **gco-mcp:** scan two corpora at runtime, two-section catalog response ([20cb1b6](https://github.com/galanov-and-co/gco-devkit/commit/20cb1b66b70f5f462dcbc4300f4952b806c1f489))

## 1.0.0 (2026-05-07)


### Features

* extract 8 tooling packages from template repo (Phase 2) ([574d36f](https://github.com/galanov-and-co/gco-devkit/commit/574d36fcb037702babf87e40cb9efde0a891d607))


### Bug Fixes

* **project-guide-mcp:** add prepare script so dist builds on pnpm install ([5212fa1](https://github.com/galanov-and-co/gco-devkit/commit/5212fa1f1df7894374e6d2dc3e669aa08a577d1a))
