# @galanov-and-co/vitest-no-skips

A tiny, dependency-free vitest reporter that **fails the run on any skipped test
that is not on an explicit allowlist**.

## Why

An authored or conditional skip (`it.skip`, `describe.skipIf`, `it.todo`) exits
`0` and reads as benign in vitest's summary — a skip is indistinguishable from a
healthy pass. A hook that throws (e.g. a `beforeAll`) marks its tests `skipped`
too; the file goes red, but the `N skipped` summary hides which tests never
actually ran. This reporter forces every skip to be either an explicit,
greppable allowlist entry or a failure — nothing silently in between.

## Usage

Add it to a package's `vitest.config.ts` alongside `'default'`:

```ts
import { defineConfig } from 'vitest/config';
import { NoUnexpectedSkips } from '@galanov-and-co/vitest-no-skips';

export default defineConfig({
  test: {
    reporters: ['default', new NoUnexpectedSkips()],
  },
});
```

Reference it as a `workspace:*` devDependency.

## Allowlisting a legitimate skip

A deliberate, env-gated skip is permitted by an `allow` entry. An entry matches
only when **both** its `file` glob (the test's absolute module path) **and** its
`fullName` glob (the test's `fullName`) match — so a future, *un*-gated skip
added to the same file still fails the run:

```ts
new NoUnexpectedSkips({
  allow: [
    {
      file: '**/client-codegen.integration.test.ts',
      fullName: 'client codegen integration*',
    },
  ],
});
```

The only glob metacharacter is `*` (`**` is equivalent), meaning "any
characters, including `/`".

## Contract

- Implements the vitest 4 `Reporter.onTestRunEnd` hook.
- Collects every skipped `TestCase` via `module.children.allTests('skipped')`.
- Prints each non-allowlisted skip (file + `fullName`), noting whether it is an
  authored skip or an involuntary one (a hook likely threw), then sets
  `process.exitCode = 1`.
- Leaves the exit code untouched when the only skips are allowlisted.
