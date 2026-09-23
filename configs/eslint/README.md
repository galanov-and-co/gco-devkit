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

## Migrating from 2.x

3.0 orders imports through [`eslint-plugin-import-x`](https://github.com/un-ts/eslint-plugin-import-x) instead of
`eslint-plugin-import`, whose `import/order` fixer calls `SourceCode` methods ESLint 10 removed: on ESLint 10 one
out-of-order import pair aborted the whole run. The rule options are unchanged; the namespace is now `import-x`.

1. **Rename every `import/*` rule key and every `eslint-disable… import/order` directive to `import-x/*`.** A stale
   `import/order: 'off'` is silently accepted and does nothing, so `import-x/order` stays on. A stale non-`off`
   value fails the run with `could not find plugin "import"`. A stale directive is reported as
   `Definition for rule 'import/order' was not found`, and the finding it suppressed reports again.
2. **Swap the devDependency:** remove `eslint-plugin-import`, add `eslint-plugin-import-x` (`^4.17.1`). On pnpm 11,
   also allow the build of its native resolver, or the install fails with `ERR_PNPM_IGNORED_BUILDS`:

   ```yaml
   # pnpm-workspace.yaml
   allowBuilds:
     unrs-resolver: true
   ```

3. **Expo and other consumers that inherited an `import/resolver` setting** (for example from
   `eslint-config-expo`): import-x does not read `import/*` settings, so `@/` path-alias imports stop being
   classified as internal. Add the setting to the TypeScript block:

   ```javascript
   settings: { 'import-x/internal-regex': '^@/' },
   ```

   Measured on an Expo app: with this setting, and its one `import/order` directive renamed, the findings are
   unchanged (0 before, 0 after).

4. **A local import-x workaround** (a config that registers its own `eslint-plugin-import-x` as `import-x`):
   delete it. Registering the same installed copy again is accepted, but a second copy of the package fails the
   run with:

   ```
   ConfigError: Config (unnamed): Key "plugins": Cannot redefine plugin "import-x".
   ```

## First Publish

To publish the initial version, run from this directory:

```bash
pnpm publish --no-git-checks
```
