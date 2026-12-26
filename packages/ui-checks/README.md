# @galanov-and-co/ui-checks

Checks for a website or a UI library, as ordinary Playwright tests in the project:

- **Page check:** opens every page on a small phone, a phone, a tablet and a laptop, in the languages and themes that
  break layouts, and names every problem with its element.
- **Comparison with `main`:** photographs `main` and this branch with the same browser, and fails on a difference that
  nobody declared.
- **Review shots:** a picture of every page for somebody to look at.

## Set up

```bash
pnpm add -D @galanov-and-co/ui-checks @playwright/test @axe-core/playwright
pnpm exec playwright install chromium
```

Add these files. The settings are a website's; [a UI library](#a-ui-library) has its own.

```ts
// visual/checks.ts: import only types here, and no other file of the project, because `build-main` reads it too
import type { Checks } from '@galanov-and-co/ui-checks';

export const checks: Checks = {
  screens: 'pages',
  languages: ['en', 'de', 'th'], // the site's own, without en-XA and ar-XB
  build: 'dist', // the folder visual:build writes
  serve: 'node scripts/serve.ts', // serves the folder in $BUILD at the port in $PORT, with the site's 404 page
};
```

```ts
// visual/playwright.config.ts
import { checksConfig } from '@galanov-and-co/ui-checks';
import { checks } from './checks.ts';

export default checksConfig(checks);
```

```ts
// visual/page-check.e2e.test.ts
import { pageCheck } from '@galanov-and-co/ui-checks';
import { checks } from './checks.ts';

pageCheck(checks);
```

`visual/compare.vrt.test.ts` calls `compareWithMain(checks)` and `visual/review-shots.e2e.test.ts` calls
`reviewShots(checks)` in the same way.

```yaml
# visual/screens.yaml
home: { path: / }
sign-in:
  path: /sign-in
  states:
    - default # the page as it is
    - wrong-code # opens /sign-in?state=wrong-code
    - expired: token=old # opens /sign-in?token=old
terms: { path: /terms, languages: [en] } # exists in English only
not-found: { path: /nowhere, status: 404 } # answers with an error on purpose
```

```jsonc
// package.json, whose "type" is "module"
"scripts": {
  // The site with sample data: the same content in every build.
  "visual:build": "astro build",
  "visual:check": "pnpm visual:build && playwright test page-check -c visual/playwright.config.ts",
  "visual:compare": "pnpm visual:build && ui-checks build-main && playwright test compare -c visual/playwright.config.ts",
  "visual:shots": "pnpm visual:build && playwright test review-shots -c visual/playwright.config.ts"
}
```

Add `.visual` to `.gitignore`: everything the checks write goes there.

The checks open `/en/sign-in` for the path `/sign-in`, so the site needs its language at the start of every address, and
the test languages `en-XA` (longer English) and `ar-XB` (right-to-left English) in the sample build.

## Page check

| View        | Size     | Theme  | Languages                                                                   |
| ----------- | -------- | ------ | --------------------------------------------------------------------------- |
| Small phone | 320x640  | main   | `en-XA`, and `ta` or else `de`, and `my` or else `th`, if the site has them |
| Phone       | 375x812  | second | `ar-XB`, and `ja` if the site has it                                        |
| Tablet      | 768x1024 | main   | `en`                                                                        |
| Laptop      | 1280x800 | main   | `en`                                                                        |

A page that has none of a view's languages opens there in the first language it lists.

It reports what moves while the page loads, data loaded without `aria-busy`, sideways scrolling, text cut off, touch
targets under 44 px (24 px on the laptop), accessibility problems, contrast it can't measure, missing files, fonts the
project never ships, and script errors. It also fails for a page in `src/pages` that `screens.yaml` doesn't list. If the
styles name a font on purpose that visitors have, list it in `systemFonts`.

**Before a launch,** open every page in every language: `UI_CHECKS_LANGUAGES=all pnpm visual:check`.

## Comparison with `main`

`ui-checks build-main` builds `main` in a temporary folder with that commit's own `visual:build`: the commit where this
branch left `origin/main`, or on a GitHub pull request the current `main`. If `main` has no `visual:build` yet, every
page counts as new. The comparison then photographs each page on a phone and a desktop, in English, `en-XA` and `ar-XB`,
and the home page also in one language per further writing system.

Declare a change you meant to make in a new file, whose name `main` doesn't have yet:

```yaml
# visual/changes/blue-button.yaml
- screens: [sign-in/wrong-code, terms/*] # one state, or every state of a page; '*' is every page
  change: The main button is blue
  why: The new brand colour
```

The check fails on a difference that no new file declares, a page that doesn't open, and a declared page that doesn't
exist. `.visual/report/summary.md` lists every change with its pictures (`main`, this branch, the changed pixels in
red), the biggest first. Look at the declared and new ones too: a declaration also covers what you didn't mean to
change.

## A UI library

The checks open the stories of a built Storybook instead of pages:

```ts
export const checks: Checks = {
  screens: 'stories',
  themes: ['light', 'dark'], // the main one first
  build: 'storybook-static',
  serve: 'vite preview --outDir $BUILD --port $PORT --host 127.0.0.1 --strictPort',
};
```

`visual:build` is `storybook build`, and there is no `screens.yaml`; in change files a story is `component-menu/open`,
from its id `component-menu--open`. The Storybook needs two toolbar settings: `theme` with the values above, and `text`
with `en`, `en-XA` and `ar-XB`. The page check also fails for a component in `src/components` without a story, and for a
story that crashes or shows nothing.

## Class names as types

`ui-checks class-types` writes the types of all `src/**/*.module.css` to `generated/class-types`, so that a misspelt
class is a type error. Run it before the type check, ignore `generated` in Git, and add to `tsconfig.json`:

```json
{ "compilerOptions": { "rootDirs": [".", "./generated/class-types"] } }
```

## In CI

- Check the pull request out with `fetch-depth: 2`: `build-main` needs the merge commit's first parent.
- Install Playwright's browser with `--with-deps`, and the package `fonts-noto-core` for Burmese and other letters the
  machine lacks. Without them the check measures empty boxes.
- To split a comparison, run each part with `--shard=1/3 --reporter=blob`, then join the parts with
  `playwright merge-reports -c visual/playwright.config.ts <folder>`, which writes the same report.

## Develop

```bash
pnpm test           # lists, languages, change files, pictures, class types
pnpm test:e2e       # every planted mistake, on pages and in a Storybook, and the comparison of two builds
pnpm quality:local  # everything
```

A new check needs a page with its mistake in `tests/planted.ts`.
