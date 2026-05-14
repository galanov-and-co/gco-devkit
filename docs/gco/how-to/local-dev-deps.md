---
description: "Use a local gco-devkit checkout from a generated project during development"
---

# Local Devkit Dependencies

**Last Updated:** 2026-05-13

Use this workflow when iterating on `@galanov-and-co/*` packages in `gco-devkit` and testing the change from a generated
consumer project before publishing.

## Use Local Dependencies

Run from inside the generated consumer project:

```bash
npx @galanov-and-co/create-gco-app dev use-local-deps --devkit-path ../gco-devkit
pnpm install
```

The command validates the devkit checkout, then writes `pnpm.overrides` entries for `@galanov-and-co/*` packages to the
consumer root `package.json`. Existing non-`@galanov-and-co/*` overrides are preserved.

## Restore Published Dependencies

```bash
npx @galanov-and-co/create-gco-app dev use-published-deps
pnpm install
```

This removes only `@galanov-and-co/*` overrides and leaves unrelated overrides unchanged.

## Build Outputs

Some devkit packages expose `dist/` files or bins. If a local edit is not visible in the consumer, rebuild the devkit
packages:

```bash
cd ../gco-devkit
pnpm -r --filter './docs/gco' --filter './packages/*' --filter './configs/*' --filter './tools/*' run --if-present build
```
