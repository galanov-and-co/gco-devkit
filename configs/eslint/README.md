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

Base JavaScript configuration for config/script files with import ordering and `i18nRestrictedSyntax`.

### `baseTsConfig`

TypeScript type-checked configuration with Promise plugin, import ordering and `i18nRestrictedSyntax`.

### `prettierConfig`

Prettier conflict resolution. **Always apply last** in your config array.

### `i18nRestrictedSyntax`

The `no-restricted-syntax` entries `baseJsConfig` and `baseTsConfig` turn on (`portfolio/rules/i18n.md` §4):

| Reported | Use instead |
| -------- | ----------- |
| `new Intl.X(…)`, and `Intl.X(…)` for a formatter, collator or locale constructor, `globalThis.Intl` included | `@galanov-and-co/i18n` formatters with an explicit locale |
| `.localeCompare(…)`, with or without a locale | `createComparator(locale)`, or a code-unit comparator for ASCII identifiers |
| `.replace(/\D/g, …)`, `.replaceAll(/\D/g, …)` | `toAsciiDigits` first, then strip: `toAsciiDigits(v).replace(/\D/g, '')` passes |
| a regex with a negated class that keeps digits and no letters: `[^0-9]`, `[^\d]`, `[^0-9.]`, `[^\d\s]` | the same; a slug class (`[^a-z0-9-]`) and `[^\p{Nd}]` pass |

Write the strip's regex inline, as the direct argument of the `replace` after `toAsciiDigits(…)`. A hoisted class
(`const RE = /[^0-9]/g; toAsciiDigits(v).replace(RE, '')`) is still reported where it is written, and a hoisted
`/\D/` is not seen at all, with or without the helper.

Flat config replaces a rule's options wholesale, so a later block that declares its own `no-restricted-syntax`
for the same files drops these entries, and so does a `no-restricted-syntax` passed in `createTsConfig`'s or
`createTestConfig`'s `rules`. Spread them into the local list:

```javascript
import {i18nRestrictedSyntax} from '@galanov-and-co/config-eslint';

{
    files: ['src/**/*.ts'],
    rules: {
        'no-restricted-syntax': ['error', ...i18nRestrictedSyntax, {selector: '…', message: '…'}],
    },
},
```

### `createTsConfig(globals, rootDir, rules?, options?)`

Creates the TypeScript config with runtime-specific globals. `options`:

| Option | Default | Effect |
| ------ | ------- | ------ |
| `plugin` | none | Registers it as `local` and turns on `local/no-physical-direction-class` |
| `platform` | `'web'` | `'web'`: `{direction: true, textCase: false}`; `'mobile'`: `{direction: false, textCase: true}` |

Pass the project's own `@galanov-and-co/eslint-rules` plugin, the object its other blocks register as `local`;
this package does not depend on eslint-rules. Without `plugin`, only `i18nRestrictedSyntax` is added. `rules`
apply after the direction rule, so they can override it. Any other `platform` throws a `TypeError`.

```javascript
import localRules from '@galanov-and-co/eslint-rules';

createTsConfig(globals.browser, import.meta.dirname, {}, {plugin: localRules});
createTsConfig(globals.node, import.meta.dirname, {}, {plugin: localRules, platform: 'mobile'});
```

### `createTestConfig(plugin, globals, rootDir, rules?)`

Creates the test file config with the custom plugin; `local/no-physical-direction-class` is off in it, even over
a source block for the same files.

## Plain CSS Websites and UI Libraries

`@galanov-and-co/config-eslint/ui` adds the component rules to a project's existing ESLint configuration. Spread one of
these in before `prettierConfig`:

```javascript
import {createUiLibraryConfig, createWebsiteUiConfig} from '@galanov-and-co/config-eslint/ui';

// website/web/eslint.config.js
...createWebsiteUiConfig({
  uiLibrary: '@packages/ui-library',
  approvedPackages: ['cally'],
  nonUiPackages: ['astro-seo'],
}),

// packages/ui-library/eslint.config.js
...createUiLibraryConfig({approvedPackages: ['cally']}),
```

`approvedPackages` is the same list in both: the open source packages the UI library may use, none by default. The
website needs it to recognise them. `@galanov-and-co/headless-components` is always on it.

`nonUiPackages` lists what `.astro` and `.svelte` files may import besides the UI library and the framework: packages that
aren't UI, such as translations or search tags. None by default. Plain `.ts` files may import other packages, but not
their style sheets. Type imports are free.

| Reported | In | Use instead |
| -------- | -- | ----------- |
| an import of an approved or headless package | website | the component from the UI library |
| an import of a package on neither list, in `.astro` and `.svelte`; its style sheet in any file | website | the component from the UI library; `nonUiPackages` if it isn't UI |
| an import of the whole UI library, or its component exported again | website | the component's own file: `@packages/ui-library/button` |
| a relative path that leaves the package | website | the package's name |
| an import of a plain `.css` file that isn't the UI library's | website | the page's own `<style>` or a `.module.css` file |
| `<button>`, `<input>` (not hidden), `<select>`, `<textarea>`, `<dialog>` | website | the component from the UI library |
| `<style is:global>` | website | a change of the component |
| `<style is:inline>`, except for the order of the layers | website | a normal `<style>` |
| `style="…"`, `style={…}` and `style:…` that set more than custom properties | both | the CSS |
| an import from outside the library, or of a package that is not approved | UI library | a property; an approved package |
| `.astro` markup that is not accessible | both | see the rule's message |
| an exception without a reason, or no longer needed | both | `-- <reason>` after the rule's name, or no exception |

Stories, tests and settings of a UI library may import dev tools. Warnings of Svelte's compiler are
errors, accessibility among them; `<!-- svelte-ignore <code> -- <reason> -->` allows one. The component rules are named
`gco-ui/…`, so a project's own `no-restricted-imports` and `no-restricted-syntax` stay as they are.

Needs ESLint 10 and, next to the packages above, `eslint-plugin-astro`, `eslint-plugin-svelte`,
`eslint-plugin-jsx-a11y`, `@eslint-community/eslint-plugin-eslint-comments` and `svelte`. A project that doesn't import
`config-eslint/ui` needs none of them, so they are not peer dependencies: the lint names one that is missing. Turn on
[`directComponents`](../../packages/eslint-rules/README.md#module-boundary-rule) of `module-boundary` too.

`eslint-plugin-jsx-a11y` works with ESLint 10 but doesn't list it yet. With `strictPeerDependencies`, allow it:

```yaml
# pnpm-workspace.yaml
peerDependencyRules:
  allowedVersions:
    'eslint-plugin-jsx-a11y>eslint': '10'
```

## eslint-plugin-import-x 4.18: parent imports before siblings

The configs keep `alphabetize` on the shared `['parent', 'sibling', 'index']` group. From eslint-plugin-import-x 4.18.0
(un-ts/eslint-plugin-import-x#517), `import-x/order` sorts every `../` import before every `./` import in that group.
Up to 4.17.1 the order of a `./` and a `../` import depended on the Node version's sort, so the same file could pass on
one Node and fail on another. No rule option restores the old order, and this config adopts the new one.

The `^4.17.1` peer range admits 4.18, so a consumer's next resolution brings it in and lint reports the moved imports as
`import-x/order` warnings, which fail a `--max-warnings 0` run. Run `eslint . --fix` once and commit the result: the fix
only moves import lines.

## Migrating from 3.x

4.0 turns on `i18nRestrictedSyntax` in `baseJsConfig`, `baseTsConfig`, `createTsConfig` and `createTestConfig`.

1. **Run the lint.** Each hit is an inline `Intl` constructor, a `localeCompare` or a digit strip; fix it
   through `@galanov-and-co/i18n`. A deliberate one (a code-unit sort of ASCII ids written as `localeCompare`)
   takes `// eslint-disable-next-line no-restricted-syntax -- <reason>`.
2. **A local `no-restricted-syntax`** for the same files, in a later block or in `createTsConfig`'s `rules`:
   spread `i18nRestrictedSyntax` into it (above), or it silently drops the shared entries.
3. **The direction rule** (optional): pass `{plugin}` (and `platform: 'mobile'` for React Native) to
   `createTsConfig`. Pass the same plugin object the config registers elsewhere: a second copy of
   `@galanov-and-co/eslint-rules` fails the run with:

   ```
   ConfigError: Config (unnamed): Key "plugins": Cannot redefine plugin "local".
   ```

   `createTestConfig` sets the rule to `off`, which loads with an eslint-rules release that lacks it.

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
