# @galanov-and-co/config-eslint

Shared ESLint configuration for strict TypeScript projects.

## Installation

```bash
pnpm add -D @galanov-and-co/config-eslint
```

Ensure peer dependencies are installed in your project.

## Usage

### Basic Usage (Backend Example)

```javascript
import {baseJsConfig, createTsConfig, prettierConfig} from '@galanov-and-co/config-eslint';
import {defineConfig} from 'eslint/config';
import globals from 'globals';

export default defineConfig([
    {ignores: ['dist', 'coverage', 'node_modules']},

    baseJsConfig,

    {
        ...createTsConfig(globals.serviceworker, import.meta.dirname),
        files: ['src/**/*.ts'],
    },

    prettierConfig,
]);
```

## Exported Configs

### `baseJsConfig`

Base JavaScript configuration for config/script files with import ordering.

### `baseTsConfig`

TypeScript type-checked configuration with Promise plugin and import ordering.

### `prettierConfig`

Prettier conflict resolution. **Always apply last** in your config array.

### `createTsConfig(globals, rootDir, rules?)`

Helper function to create TypeScript config with runtime-specific globals.

### `createTestConfig(plugin, globals, rootDir, rules?)`

Helper function to create test file config with custom plugin.

## First Publish

To publish the initial version, run from this directory:

```bash
pnpm publish --no-git-checks
```
