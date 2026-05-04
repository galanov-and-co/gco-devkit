# @galanov-and-co/config-typescript

Shared TypeScript configuration.

## Base Compiler Options

See [base.json](./base.json).

## Usage Examples

**Direct extension:**

```json
{
  "extends": "@galanov-and-co/config-typescript/base.json",
  "compilerOptions": {
    "moduleResolution": "bundler",
    "types": [
      "@cloudflare/workers-types"
    ]
  }
}
```

**Hybrid extension (with framework config):**

```json
{
  "extends": [
    "astro/tsconfigs/strict",
    "@galanov-and-co/config-typescript/base.json"
  ],
  "compilerOptions": {
    "jsx": "react-jsx"
  }
}
```

Multiple configs apply left-to-right (later overrides earlier).

**package.json:**

```json
{
  "devDependencies": {
    "@galanov-and-co/config-typescript": "latest",
    "typescript": "^6.0.0"
  }
}
```

Requires TypeScript 5.0+ for array extends support.

## First Publish

To publish the initial version, run from this directory:

```bash
pnpm publish --no-git-checks
```
