# @packages/eslint-local

Custom ESLint plugin for enforcing project-specific rules across the monorepo.

## Features

### `test-filename-pattern` Rule

Enforces strict test filename patterns and forbids `.spec` files.

**Required Pattern:** `^.+\.(unit|integration|e2e|vrt)\.test\.(ts|js)$`

**Examples:**

- `user-service.unit.test.ts` - Valid
- `api.integration.test.js` - Valid
- `checkout.e2e.test.ts` - Valid
- `button.vrt.test.ts` - Valid
- `user-service.test.ts` - Invalid: Missing test type
- `api.spec.ts` - Invalid: `.spec` files forbidden
- `checkout-test.ts` - Invalid: Wrong format

### `schema-ownership` Rule

Enforces that each domain module only imports from its own domain schema sub-path. Prevents cross-domain schema access
in a modulith architecture.

**Convention:** Files in `src/{module}/` must import from `@d1/main/schema/{module}`, not from another
domain's sub-path.

**Options:**

| Option            | Type       | Default              | Description                                       |
| ----------------- | ---------- | -------------------- | ------------------------------------------------- |
| `schemaPackage`   | `string`   | `"@d1/main/schema"`  | Schema package import prefix                      |
| `allowBareImport` | `string[]` | `[]`                         | Modules allowed to use bare schema package import |
| `exemptDirs`      | `string[]` | `[]`                         | Directory names exempt from ownership check       |

**Examples:**

```typescript
// users module -- valid: importing own domain schema
import { users__profiles } from "@d1/main/schema/users";

// users module -- invalid: importing another domain's schema
import { orders__items } from "@d1/main/schema/orders"; // Error
```

**Configuration:**

```javascript
{
  files: ['cloudflare/workers/api/src/**/*.ts'],
  plugins: { local },
  rules: {
    'local/schema-ownership': [
      'error',
      {
        schemaPackage: '@d1/main/schema',
        allowBareImport: [],        // modules allowed to import bare package
        exemptDirs: ['middleware', 'test-utils', 'test-config'],
      },
    ],
  },
}
```

### `module-boundary` Rule

Enforces barrel-only imports for cross-module access in a modulith architecture. Prevents deep imports into another
module's internals.

**Convention:** Files must import from `@/modules/{module}` (barrel), not deep paths like
`@/modules/{module}/components/Foo`. Intra-module relative imports are always allowed.

Covers `ImportDeclaration`, `ExportNamedDeclaration` (re-exports), and `ExportAllDeclaration` (re-exports).

**Options:**

| Option                | Type       | Default     | Description                                                                   |
| --------------------- | ---------- | ----------- | ----------------------------------------------------------------------------- |
| `modulesDir`          | `string`   | `"modules"` | Directory name under `src/` containing modules                                |
| `allowedInfraModules` | `string[]` | `[]`        | Infrastructure modules that others may depend on (barrel-only still enforced) |

**Examples:**

```typescript
// valid: barrel import from another module
import { OrderSummary } from "@/modules/orders";

// invalid: deep import into another module's internals
import { OrderSummary } from "@/modules/orders/components/OrderSummary"; // Error

// valid: intra-module relative import
import { formatDate } from "../utils/date";
```

**Configuration:**

```javascript
{
  files: ['frontend/src/**/*.{ts,tsx,astro}'],
  plugins: { local },
  rules: {
    'local/module-boundary': [
      'error',
      {
        modulesDir: 'modules',
        allowedInfraModules: [],   // add infrastructure modules here, e.g. ['auth']
      },
    ],
  },
}
```

## Installation

```bash
pnpm add -D @packages/eslint-local@workspace:*
```

Ensure peer dependencies are installed:

- `eslint ^9.39.0`

## Usage

### Basic Usage

```javascript
import local from "@packages/eslint-local";

export default [
  {
    files: ["**/*.{test,spec}.{ts,js}"],
    plugins: {
      local,
    },
    rules: {
      "local/test-filename-pattern": "error",
    },
  },
];
```

### Usage with @packages/config-eslint

```javascript
import { createTestConfig, prettierConfig } from "@packages/config-eslint";
import local from "@packages/eslint-local";
import globals from "globals";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ...createTestConfig(local, globals.browser, import.meta.dirname),
    files: ["**/*.{test,spec}.{ts,js}"],
  },

  prettierConfig,
);
```

## Custom Pattern

You can optionally provide a custom regex pattern for `test-filename-pattern`:

```
{
  files: ['**/*.{test,spec}.{ts,js}'],
  plugins: { local },
  rules: {
    'local/test-filename-pattern': [
      'error',
      { pattern: '^.+\\.(unit|integration)\\.test\\.(ts|js)$' }
    ],
  },
}
```

## Development

### Build

```bash
pnpm build
```

This compiles TypeScript source files from `src/` to `dist/` using the TypeScript compiler.

### Test

```bash
pnpm test
```

Runs ESLint rule tests using Vitest with Node.js environment. Build runs automatically before tests.

**Important:** Tests import from `dist/`, so `pnpm build` must run before `pnpm test`.

### Project Structure

```
packages/eslint-local/
├── src/
│   ├── plugin/
│   │   ├── index.ts                    # Plugin entry point
│   │   └── rules/
│   │       ├── module-boundary.ts      # Barrel-only cross-module import enforcement
│   │       ├── schema-ownership.ts     # Domain-scoped schema import enforcement
│   │       └── test-filename-pattern.ts  # Test filename convention enforcement
│   └── utils/
│       └── path.ts                     # Path utilities
├── dist/                               # Compiled output (generated)
├── tests/
│   └── rules/
│       ├── module-boundary.unit.test.ts
│       ├── schema-ownership.unit.test.ts
│       └── test-filename-pattern.unit.test.ts
├── tsconfig.json
├── package.json
└── README.md
```

## Why These Rules?

### `test-filename-pattern`

Enforcing consistent test filename patterns provides:

1. **Clear Test Type Identification** - Immediately see if a test is unit, integration, e2e, or visual regression
2. **Better Test Organization** - Tests are self-documenting in file explorers and grep results
3. **Tooling Integration** - Test runners can easily glob for specific test types
4. **Convention Over Configuration** - Team members don't need to guess naming conventions

### `schema-ownership` and `module-boundary`

These rules enforce the modulith architecture fitness invariants:

1. **Domain Isolation** - Modules own their data; cross-domain schema access is blocked at lint time
2. **Public API Enforcement** - Barrel imports ensure module consumers use the intended public API
3. **Refactoring Safety** - Internal module changes never break external consumers
4. **Architecture Documentation** - ESLint config serves as machine-checked architecture documentation

See the Modulith Architecture Rules (`core/rules/workers/modulith.md` in the
[gco-wiki](https://github.com/galanov-and-co/gco-wiki) corpus) for the full architectural context.

## Related Packages

- **@packages/config-eslint** - Shared ESLint base configurations
- **@packages/config-prettier** - Shared Prettier configuration
- **@d1/main** - D1 package (schema + migrations, used with `schema-ownership` rule)
