# @galanov-and-co/gco-docs-check

Validator for GCO documentation conventions. Runs against any corpus that follows the `rules/` / `how-to/` / `overview/` (and optionally `planning/`) layout — the universal `gco-docs` package and each scaffolded project's local `docs/` directory.

## Usage

```sh
# Validate the current directory's docs corpus
pnpm exec gco-docs-check

# Validate a specific path
pnpm exec gco-docs-check ./docs

# JSON output for tooling
pnpm exec gco-docs-check ./docs --format=json
```

Exit code: `0` if no errors, `1` if any errors. Warnings alone do not fail the run.

## Programmatic use

```ts
import { validateDocs, type ValidationIssue } from '@galanov-and-co/gco-docs-check';

const issues: ValidationIssue[] = validateDocs('./docs', { allowPlanning: true });
```

## Conventions enforced

See the validator rules table in the GCO documentation architecture spec (`docs/devkit/tmp/docs-architecture-plan.md`, §5.5). Twenty-two checks across structural layout, frontmatter shape, content shape, cross-references, and token budgets.
