# @galanov-and-co/eslint-rules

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

Enforces that each domain module uses only its own tables, unless a listed function needs another module's. Prevents
cross-domain schema access in a modulith architecture.

**Convention:** Files in `src/{module}/` must import from `<schemaPath>/{module}`, not from another domain's
sub-path, for every schema path in `schemaPaths`: one per D1 database the worker binds. A re-export
(`export { … } from`, `export * from`) is checked as an import is. An import that starts with none of them is not
checked. Where two paths overlap, an import is checked against the longest one it starts with. A table name in a string
or a template, `users__profile`, is held to the same when `src/users/` exists.

**Options:**

| Option               | Type                  | Default    | Description                                                                                               |
| -------------------- | --------------------- | ---------- | --------------------------------------------------------------------------------------------------------- |
| `schemaPaths`        | `string[]`            | (required) | Schema import prefixes, one per bound database, with no trailing `/`; ESLint refuses a config without one |
| `crossModuleQueries` | `CrossModuleQuery[]`  | `[]`       | The functions that may use other modules' tables                                                          |
| `exemptDirs`         | `string[]`            | `[]`       | Directory names exempt from ownership check                                                               |

ESLint refuses the 3.x `schemaPackage` option and the 4.x `allowBareImport`.

**A listed query** is one function where a single query across modules is worth the exception:

```typescript
{
  file: "orders/repository.ts",       // under src/
  function: "ordersWithBuyers",       // a function at the top level of that file
  tables: ["users__profile"],         // the other modules' tables it uses
  reason: "one read for the order list",
}
```

Only that function may use those tables: it names them in SQL, or the file imports them by name
(`import { profile } from "@d1/main/schema/users"`). The export stands for the table `<module>__<export>`, case and
underscores aside. A bare or namespace import and a re-export are always refused, and so is an entry whose function is
gone.

**Examples:**

```typescript
// users module -- valid: importing own domain schema, from either database
import { users__profiles } from "@d1/main/schema/users";
import { users__events } from "@d1/audit/schema/users";

// users module -- invalid: importing another domain's schema
import { orders__items } from "@d1/main/schema/orders"; // Error
import { orders__events } from "@d1/audit/schema/orders"; // Error
```

**Configuration:**

A scaffolded worker reads the list from its generated bindings file, so a new binding reaches the rule with no edit:

```javascript
import rules from '@galanov-and-co/eslint-rules';

import { bindings } from './src/worker.generated.ts';
import { crossModuleQueries } from './tests/cross-module-queries.ts';

const d1Bindings = bindings.filter((binding) => binding.kind === 'd1');

{
  files: ['src/**/*.ts'],
  plugins: { local: rules },
  rules: {
    'local/schema-ownership': [
      'error',
      {
        schemaPaths: d1Bindings.map((binding) => `${binding.package}/schema`),
        crossModuleQueries, // from './tests/cross-module-queries.ts'
        exemptDirs: ['middleware', 'test-utils', 'test-config'],
      },
    ],
  },
}
```

### `require-d1-session` Rule

Enforces that D1 access goes through the D1 Sessions API, never the raw binding.

**Convention:** Flags any member access whose property is written out as `DB_<NAME>`, the env name a worker's
`src/worker.generated.ts` gives each D1 database it binds, or a bare `DB`: `c.env.DB_AUDIT`, `env['DB_AUDIT']`,
`` env[`DB_AUDIT`] ``, `env.DB`. A variable used as a key, such as `map[DB_NAME]`, is not flagged.

**Options:**

| Option        | Type       | Default | Description                                              |
| ------------- | ---------- | ------- | -------------------------------------------------------- |
| `exemptFiles` | `string[]` | `[]`    | File path substrings where raw binding access is allowed |

**Examples:**

```typescript
// valid: the session the d1-session middleware sets for database main
const db = c.get("d1_main");

// invalid: a raw binding, generated or bare
const raw = c.env.DB_MAIN; // Error
const legacy = c.env.DB; // Error
```

### `keep-objects-asleep` Rule

Keeps Durable Objects asleep: a Durable Object bills for every second it is awake. In the files a host's lint
config names as object code, flags what keeps one awake:

| Flagged | Why | Instead |
| ------- | --- | ------- |
| the runtime's `setTimeout`, `setInterval`: bare, through `globalThis` or `self`, or destructured from them; or imported from `timers`, `timers/promises` or their `node:` forms (`promises.setTimeout` included) | a pending timer holds the object awake until it fires | the object's alarm, which lets it sleep until the time comes |
| the runtime's `scheduler.wait(ms)` | the same: the object waits awake | the alarm |
| an `.accept()` call with no argument or one object literal, `accept({ allowHalfOpen: true })`: the standard WebSocket accept | the socket holds the object awake while it is open | for a server socket from `WebSocketPair`, `ctx.acceptWebSocket()`, the hibernation API, which lets it sleep between messages; a client socket has none, so it needs the exception |
| an outbound WebSocket: `new WebSocket(...)`, or a `fetch` upgrade's socket at its accept: `resp.webSocket.accept()` where `resp` is an awaited `fetch` call (`fetch(…)` or `x.fetch(…)`) or declared from one (`const resp = await fetch(url)`, `await env.FEED.fetch(request)`, `await stub.fetch(request)`), or `ws.accept()` with `ws` declared from such a `resp.webSocket` (`const ws = resp.webSocket`, `const { webSocket } = resp`) | it can never hibernate | nothing; keep it only with the exception |

A runtime global is one no declaration in the file shadows: a lint config that declares the runtime's globals, as a
host's does with `globals.serviceworker`, does not hide it. A timer's type (`ReturnType<typeof setTimeout>`) and
`clearTimeout` pass. A key written as a string or a template with no expression counts as the name it spells:
`` globalThis[`setTimeout`] `` and `socket['accept']()` are flagged as their dotted forms are.

Plain AST cannot tell every case. An `.accept()` with a variable for its options (`accept(opts)`) passes. A socket
the rule cannot trace to a fetch response gets the accept message, which names both remedies: a server socket kept in
a `webSocket` property (`this.webSocket.accept()`) is one, so is one on a session an awaited helper returns
(`const session = await this.getSession(id)`), and so is a client socket from a helper that wraps the fetch
(`await this.connect(url)`) or traced back further than one declaration. The object's own `this.accept()` passes. A method of another kind that is named `accept` and takes no
argument or one object literal (`invite.accept()`, `this.invites.accept({ userId })`) is flagged: silence it with
`// eslint-disable-next-line local/keep-objects-asleep -- not a WebSocket`, not with `keep-awake`, so the
`keep-awake` grep lists only real exceptions.

**The exception.** The rule sets a default, not a ban. A line that genuinely needs one of these carries
`// keep-awake: <reason>` on the line directly above it, alone on that line. The comment passes only with a reason,
so every exception shows in review and one grep finds them all; without a reason it fails with its own message, and
a comment anywhere else (a blank line between, the end of a line, a block comment) does not count.

**Options:** none. The rule is plain AST: which files are object code is the host's lint config, which turns the
rule on for those files only. Every Durable Object host create-gco-app generates turns it on for `src/**/*.ts`, its
entry `src/index.ts` and its test files aside.

```typescript
setTimeout(() => this.tick(), 1000); // Error: use the alarm
server.accept(); // Error: use ctx.acceptWebSocket(server)
await scheduler.wait(1000); // Error: use the alarm
const feed = new WebSocket(url); // Error: outbound
res.webSocket.accept(); // Error: outbound, from a fetch upgrade

// keep-awake: batch sends every 50 ms while messages flow
this.flush = setInterval(() => this.send(), 50); // Valid

// keep-awake:
setTimeout(run, 50); // Error: the comment needs a reason
```

### Durable Object Lifecycle Rules

Four rules keep a Durable Object host's lifecycle machinery in the class shell, `src/object-shell.ts`, which
create-gco-app generates: product code that reached past it could write to an object not set up, create an object a
stray call reached, or wipe one without deleting what it made outside itself.

| Rule | Flags | Allowed |
| ---- | ----- | ------- |
| `storage-in-shell` | the `storage` of `ctx` or of any `.ctx` (`ctx.storage`, `this.ctx.storage`, `object.ctx.storage`), and Drizzle's raw client, the `$client` of `db` or any `.db` (`this.db.$client`): written out (`ctx['storage']` too) or destructured (`const { storage } = this.ctx`, `const { ctx: { storage } } = this`) | anywhere in `src/object-shell.ts`; product code uses `this.db`, or the `db` of the object a hook or task is given |
| `no-set-alarm` | every read of `setAlarm`, written out or destructured, whatever it is read from | nowhere: the scheduler package owns the alarm, so work for later is a task through the shell's `scheduleTask()` |
| `delete-all-in-erase` | every read of `deleteAll`, written out or destructured, whatever it is read from | directly in the module function `erase` of `src/object-shell.ts`, the shell's one erase, which deletes external data and the alarm first; not a nested function or arrow inside it, not a class method. Elsewhere call `eraseObject()` |
| `migrate-in-schema-helpers` | a value read of `migrate` imported from a Drizzle migrator (`drizzle-orm/<driver>/migrator`), named, renamed or through a namespace, read (`migrator.migrate`) or destructured (`const { migrate } = migrator`), and a re-export of it (`export { migrate } from`, `export * from`) | directly in the module functions `createSchema` and `upgradeSchema` of `src/object-shell.ts`; a type (`typeof migrate`) passes anywhere |

Every one exempts test files (`*.test.ts` and the other `.test.` names), so a test can drive the machinery: the
seeded upgrade test calls the migrator, and scheduler tests arm the alarm. The shell is any file whose path ends in
`/src/object-shell.ts` (or is `src/object-shell.ts` relative, with Windows separators read as `/`), wherever the lint
runs from: a file of that name anywhere but directly under a `src/` folder is not the shell.

Plain AST cannot trace a value under another name: `const c = this.ctx; c.storage`, a constructor whose state
parameter is not named `ctx` (`constructor(state, env) { state.storage.kv.put(…) }`; the generated classes name it
`ctx`) and a `storage` destructured from a parameter pass, and so does a migrator loaded with a dynamic `import()`.
A method of another kind named `setAlarm` or `deleteAll` is flagged: silence that line with
`// eslint-disable-next-line local/<rule> -- <reason>`.

**Options:** none. Which files are host code is the host's lint config, which turns the rules on in a block scoped as
`keep-objects-asleep`'s.

```typescript
await this.ctx.storage.kv.put('k', 1); // Error (storage-in-shell): use this.db
const { storage } = this.ctx; // Error (storage-in-shell)
this.db.$client.sql.exec('SELECT 1'); // Error (storage-in-shell): the raw storage
await ctx.storage.setAlarm(at); // Error (no-set-alarm), in the shell too: schedule a task
await ctx.storage.deleteAll(); // Error (delete-all-in-erase) outside the shell's erase
await migrate(drizzle(ctx.storage), migrations); // Error (migrate-in-schema-helpers) outside the two helpers

addItem(this.db, name); // Valid
await schedule(object, 'expire', { at }); // Valid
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
| `directComponents`    | `boolean`  | `false`     | `.astro` and `.svelte` files: import directly, never list in an index file    |

**Examples:**

```typescript
// valid: barrel import from another module
import { OrderSummary } from "@/modules/orders";

// invalid: deep import into another module's internals
import { OrderSummary } from "@/modules/orders/components/OrderSummary"; // Error

// valid: intra-module relative import
import { formatDate } from "../utils/date";
```

For websites, turn on `directComponents`: an index file loads the CSS of every component it lists. A component then comes
from its own file, and any index file inside a module that lists one is an error.

```typescript
// valid: a component from its own file
import OrderCard from "@/modules/orders/components/OrderCard.astro";

// invalid in src/modules/orders/index.ts
export { default as OrderCard } from "./components/OrderCard.astro"; // Error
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

### `no-global-regex-test-predicate` Rule

Forbids a `g`- or `y`-flagged regex as a `.test()` predicate. `test()` on such a regex advances its `lastIndex` and
starts the next call from there, so a predicate reused across subjects (`subjects.filter((s) => RE.test(s))`) silently
skips some.

**Options:** none.

```typescript
/docker/g.test(path);                                 // Error: an inline global regex
const RE = /docker/gm; paths.filter((p) => RE.test(p)); // Error: a const bound to one
const RE = /docker/m; paths.filter((p) => RE.test(p));  // Valid
while ((match = GLOBAL.exec(text))) {}                // Valid: `.exec()` iteration is not checked
```

It sees a regex literal and a `const` (or a `let` never reassigned) bound to one. A regex built with
`new RegExp(source, flags)` is out of its reach: drop `g` and `y` from such a predicate by hand.

### `no-hardcoded-user-string` Rule

Forbids user-facing copy written as a literal in markup instead of resolved through the message
catalog (`portfolio/rules/i18n.md` §2).

**Covers three markup dialects**, which is the point of the rule — the frontend template's copy lives
in `.astro`, and a JSX-only rule would report none of it:

| Dialect             | Parser                | Text node    | Attribute         |
| ------------------- | --------------------- | ------------ | ----------------- |
| `.astro`            | `astro-eslint-parser` | `JSXText`    | `JSXAttribute`    |
| `.svelte`           | `svelte-eslint-parser`| `SvelteText` | `SvelteAttribute` |
| `.tsx` / `.jsx`     | default (espree)      | `JSXText`    | `JSXAttribute`    |

Configure the parser per file type, or the rule sees nothing:

```javascript
import astroParser from 'astro-eslint-parser';
import svelteParser from 'svelte-eslint-parser';

export default [
  {
    files: ['**/*.astro'],
    languageOptions: { parser: astroParser },
    plugins: { local },
    rules: { 'local/no-hardcoded-user-string': 'warn' },
  },
  {
    files: ['**/*.svelte'],
    languageOptions: { parser: svelteParser },
    plugins: { local },
    rules: { 'local/no-hardcoded-user-string': 'warn' },
  },
];
```

**Attributes checked** — a fixed list, no options: `alt`, `aria-label`, `label`, `placeholder`,
`title`, and React Native's `accessibilityLabel` and `accessibilityHint`. `class`, `data-testid`,
`href` and everything else carry developer strings and are not reported. Only static string values
report; `title={meta.title}` already routes through code.

**Script shapes checked** — copy a rendered-page sweep cannot see:

| Shape | Reported | Not reported |
| ----- | -------- | ------------ |
| Astro `client:*` island | every string-literal prop (`message="Hello there"`) | developer props (`class`, `className`, `id`, `key`, `slot`, `href`, `src`, `style`, `testID`, `name`, `data-*`), a single lowercase token (`variant="primary"`) |
| React Native `Alert.alert` / `Alert.prompt` | the title, the message, each button's `text` | expressions (`t('…')`) |
| Router screen options | `title`, `headerTitle`, `headerBackTitle`, `tabBarLabel`, `drawerLabel` in an `options`/`screenOptions` object (or an arrow function returning one) or a `setOptions(…)` argument | the same keys outside screen options |
| Exported object or array (`export const X = { … }`, `export default { … }`, through `as const`, `satisfies`, `Object.freeze`) | a value under a user-facing key (the attributes above and the router keys) by the markup heuristic; any other value when it is a phrase (has whitespace) and not a class string | `mode: 'cors'`, `className: 'flex-1 items-center'`, values inside functions, unexported objects |

The exported-object visitor is #234 (a): copy kept in a plain `.ts` module was structurally invisible to the
markup visitors. It is a phrase heuristic, so developer prose kept in an exported object (an SQL statement, a
prompt, a design note) reports too: lint such modules with the rule off, or silence the line with a reason.

**Examples:**

```astro
<p>Your application is ready.</p>          <!-- Error: hardcoded text -->
<Counter label="Count" />                  <!-- Error: hardcoded `label` -->
<img alt="A smiling team" src="/t.jpg" />  <!-- Error: hardcoded `alt` -->

<p>{m.home_intro()}</p>                    <!-- Valid: resolved through the catalog -->
<span>42</span>                            <!-- Valid: no letters -->
<code>submit-button</code>                 <!-- Valid: a code token -->
<a href="/en/about">https://x.com</a>      <!-- Valid: a URI reference -->
<style>.hero { color: red; }</style>       <!-- Valid: a stylesheet body -->
```

**Sound and incomplete by design.** Text with no letters, and single tokens shaped like code (a URI, a
path, a kebab/snake/dotted identifier) are skipped. A one-word brand name still reports — silence it
with an `eslint-disable-next-line` that says why, so the exception is visible in review rather than
inferred from a heuristic.

### `no-physical-direction-class` Rule

Forbids Tailwind/Uniwind utilities that do not follow the writing direction (`portfolio/rules/i18n.md` §5)
and, on React Native, the case utilities React Native applies without the locale.

**Options:** `{ direction?: boolean, textCase?: boolean }`.

| Option | Default | Tokens | Where they are matched |
| ------ | ------- | ------ | ---------------------- |
| `direction` | `true` | inline-axis physical utilities: `ml-*`, `mr-*`, `pl-*`, `pr-*`, `scroll-m[lr]-*`, `scroll-p[lr]-*`, `left-*`, `right-*`, `translate-x-*`, `text-left`, `text-right`, `float-left`/`-right`, `clear-left`/`-right`, `border-l`/`border-r` (and `-*`), `rounded-l`/`-r`/`-tl`/`-tr`/`-bl`/`-br` (and `-*`), `bg-`/`object-`/`origin-` `left`/`right` positions | every whitespace-separated token of class shape in every string literal, template quasi and Svelte attribute value; a token under an `rtl:` or `ltr:` variant is exempt |
| `textCase` | `false` | `uppercase`, `lowercase`, `capitalize` | a class-shaped literal (two or more tokens, each of Tailwind's class shape: lowercase letters, digits, `-:/.!`, anything inside `[...]` or `(...)`), a JSX `className` (or Svelte `class`) value or any literal inside a `className` expression (`cn(…)` arguments included), or a `textTransform` value |

Block-axis (`mt-*`, `top-*`), sizing (`w-*`) and symmetric (`mx-*`, `inset-x-*`, `border-x`) utilities pass.
The shared config runs `{ direction: true, textCase: false }` for web (frontend and Worker) code and
`{ direction: false, textCase: true }` for React Native, which mirrors physical styles once `I18nManager` is set,
and turns the rule off in tests (`@galanov-and-co/config-eslint`, `createTsConfig`'s `platform`).

```typescript
const CARD = `ml-4 text-left ${tone}`;            // Error (web): `ml-4`, `text-left`
const CARD = 'ms-4 text-start mt-4 top-0 rtl:-translate-x-4'; // Valid
const TIER = 'bg-[#1A1A2E] uppercase';             // Error (mobile): `uppercase`
<Text className={cn('uppercase', x)} />            // Error (mobile)
const style = { textTransform: 'uppercase' };      // Error (mobile), also through `as`, `satisfies` or `? :`
const HINT = 'Type your name in uppercase.';       // Valid: prose, not a class string
track('uppercase');                                // Valid: one word, not a class string
```

A lowercase phrase that is class-shaped (`'type it in uppercase'`) is an accepted false positive on mobile:
silence it with `// eslint-disable-next-line local/no-physical-direction-class -- <reason>`. A template quasi
whose value is an expression (`` `ml-${size}` ``) cannot be judged and passes.

The centring idiom `left-1/2 -translate-x-1/2` is reported on both tokens. Centre with `inset-x-0 mx-auto` (and a
width), or write an `rtl:` pair; `start-1/2` with the translate kept moves the box the wrong way in right-to-left.

## Installation

```bash
pnpm add -D @galanov-and-co/eslint-rules
```

Ensure peer dependencies are installed:

- `eslint ^9.39.0 || ^10.0.0`

## Usage

### Basic Usage

```javascript
import local from "@galanov-and-co/eslint-rules";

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

### Usage with @galanov-and-co/config-eslint

```javascript
import { createTestConfig, prettierConfig } from "@galanov-and-co/config-eslint";
import local from "@galanov-and-co/eslint-rules";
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
│   │       ├── delete-all-in-erase.ts  # deleteAll only in the class shell's erase
│   │       ├── keep-objects-asleep.ts  # No timer or awake-holding WebSocket in Durable Object code
│   │       ├── migrate-in-schema-helpers.ts  # Drizzle's migrator only in the shell's schema helpers
│   │       ├── module-boundary.ts      # Barrel-only cross-module import enforcement
│   │       ├── no-hardcoded-user-string.ts  # User-facing copy must resolve through the catalog
│   │       ├── no-physical-direction-class.ts  # Logical direction classes; locale-aware case on mobile
│   │       ├── no-set-alarm.ts         # No setAlarm in host code: the scheduler owns the alarm
│   │       ├── require-d1-session.ts   # D1 access through the Sessions API, never a raw binding
│   │       ├── schema-ownership.ts     # Domain-scoped schema import enforcement
│   │       ├── storage-in-shell.ts     # ctx.storage only in the class shell
│   │       └── test-filename-pattern.ts  # Test filename convention enforcement
│   └── utils/
│       ├── ast.ts                      # Plain-AST readings the rules share
│       ├── class-tokens.ts             # Tailwind class-string shape
│       ├── durable-object.ts           # Shared by the Durable Object lifecycle rules
│       └── path.ts                     # Path utilities
├── dist/                               # Compiled output (generated)
├── tests/
│   ├── fixtures/
│   │   └── object-shell.ts.txt         # A generated host's class shell, linted clean by the lifecycle rules
│   └── rules/
│       ├── delete-all-in-erase.unit.test.ts
│       ├── keep-objects-asleep.unit.test.ts
│       ├── migrate-in-schema-helpers.unit.test.ts
│       ├── module-boundary.unit.test.ts
│       ├── no-hardcoded-user-string.unit.test.ts
│       ├── no-physical-direction-class.unit.test.ts
│       ├── no-set-alarm.unit.test.ts
│       ├── require-d1-session.unit.test.ts
│       ├── schema-ownership.unit.test.ts
│       ├── storage-in-shell.unit.test.ts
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

See the Modulith Architecture Rules (`portfolio/rules/edge/modulith.md` in the
[gco-wiki](https://github.com/galanov-and-co/gco-wiki) corpus) for the full architectural context.

## Related Packages

- **@galanov-and-co/config-eslint** - Shared ESLint base configurations
- **@galanov-and-co/config-prettier** - Shared Prettier configuration
- **@d1/main** - D1 package (schema + migrations, used with `schema-ownership` rule)
