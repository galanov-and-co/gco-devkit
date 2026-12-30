# @galanov-and-co/ui-checks

Checks for a website or a UI library, as ordinary Playwright tests in the project:

- **Page check:** opens every page on a small phone, a phone, a tablet and a laptop, in the languages and themes that
  break layouts, and names every problem with its element.
- **Comparison with `main`:** photographs `main` and this branch with the same browser, and fails on a difference that
  nobody declared.
- **Review shots:** a picture of every page for somebody to look at.

## Set up

Every page needs its language at the start of its address, `/en/sign-in`, and the site the checks open has two more:
`en-XA` (longer English) and `ar-XB` (right-to-left English). `@galanov-and-co/i18n` from 4.4.0 makes their texts:

```ts
// src/locales.ts
import { pseudoText } from '@galanov-and-co/i18n/pseudo';

// Only `astro build --mode visual`, the build for the checks, has the last two.
const extra = import.meta.env.MODE === 'visual' ? ['en-XA', 'ar-XB'] : [];
export const locales = ['en', 'de', ...extra];

export const textIn = (locale: string, texts: { en: string; [locale: string]: string }) =>
  locale === 'en-XA' || locale === 'ar-XB' ? pseudoText(texts.en, locale) : texts[locale];
```

```astro
---
// src/pages/[locale]/sign-in.astro
import { locales, textIn } from '../../locales.ts';

export const getStaticPaths = () => locales.map((locale) => ({ params: { locale } }));
const { locale } = Astro.params;
const title = textIn(locale, { en: 'Sign in', de: 'Anmelden' });
---

<!doctype html>
<html lang={locale} dir={locale === 'ar-XB' ? 'rtl' : 'ltr'}>
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width" />
    <title>{title}</title>
  </head>
  <body style="font-family: system-ui">
    <main><h1>{title}</h1></main>
  </body>
</html>
```

The packages are on GitHub Packages, which
[needs a token](https://github.com/galanov-and-co/gco-devkit#installing-a-package).

```bash
pnpm add -D @galanov-and-co/ui-checks @galanov-and-co/i18n @playwright/test @axe-core/playwright
pnpm exec playwright install chromium
```

Add these files. The settings are a website's; [a UI library](#a-ui-library) has its own.

```ts
// visual/checks.ts: import only types here, and no other file of the project, because `build-main` reads it too
import type { Checks } from '@galanov-and-co/ui-checks';

export const checks: Checks = {
  screens: 'pages',
  languages: ['en', 'de'], // the site's own, without en-XA and ar-XB
  build: 'dist', // the folder visual:build writes
  // Serves the folder in $BUILD at the port in $PORT, with the site's 404 page.
  serve: 'astro preview --outDir $BUILD --port $PORT --host 127.0.0.1 --ignore-lock',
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

The checks serve two builds at once. Without `--ignore-lock` (since Astro 7.3), `astro preview` allows one per project,
and so does `vite preview` without `--bypass-lock` (since Vite 8.4; an older one refuses the flag). A script of your own
works too: `node visual/serve.ts $BUILD $PORT`. The checks refuse a command without `$BUILD`, and before the tests they
read a file they write into each build, `ui-checks-build.txt`, from its server, to be sure that each serves its own. If
you add `launchOptions` to the Playwright config, keep the `args` that `checksConfig` sets: without them Chromium
sometimes draws the same page in two ways.

A site below a base path needs `base: '/admin'` and `build: 'dist/admin'`, the same as `base` and `outDir` in
`astro.config.ts`, and `--base $BASE` in `serve`: then a build of `main` from before the site moved there is still
served from its old path. If `base` differs from the one in `astro.config.ts`, the page check fails with missing files.
`screens.yaml` leaves the base path out.

`visual/compare.vrt.test.ts` calls `compareWithMain(checks)` and `visual/review-shots.e2e.test.ts` calls
`reviewShots(checks)` in the same way. Keep the names of the test files: CI builds once and then runs
`playwright test page-check` and `playwright test compare` itself, because the project's scripts build again.

```yaml
# visual/screens.yaml
sign-in: { path: /sign-in } # opens /en/sign-in, /en-XA/sign-in and so on
```

The list can say more about a page:

```yaml
home: { path: / } # opens /en/
sign-in:
  path: /sign-in
  states:
    - default # the page as it is
    - wrong-code # opens /sign-in?state=wrong-code
    - expired: token=old # opens /sign-in?token=old
terms: { path: /terms, languages: [en] } # exists in English only
not-found: { path: /nowhere, status: 404 } # answers with an error on purpose
```

`astro preview` of a static site answers every address without a page with the one `404.html` at the root, so there
`/nowhere` checks the default language only: list a "not found" page with one file per language by its own address,
`{ path: /404/ }`.

List each page by the address it stays on. The checks fail for one that a server or a script moves to another address,
such as a sign-in page that sends the visitor on, and name both addresses. Only the last slash may differ, and the page
may change its query and hash. To check the page behind a redirect, list the address it ends on.

```jsonc
// package.json, whose "type" is "module"
"scripts": {
  // The site with sample data: the same content in every build. A page that shows the time gets a fixed one there.
  "visual:build": "astro build --mode visual",
  "visual:check": "pnpm visual:build && playwright test page-check -c visual/playwright.config.ts",
  "visual:compare": "pnpm visual:build && ui-checks build-main && playwright test compare -c visual/playwright.config.ts",
  "visual:shots": "pnpm visual:build && playwright test review-shots -c visual/playwright.config.ts"
}
```

Add `.visual` to `.gitignore`: everything the checks write goes there.

## Page check

| View        | Size     | Theme  | Languages                                                                   |
| ----------- | -------- | ------ | --------------------------------------------------------------------------- |
| Small phone | 320x640  | main   | `en-XA`, and `ta` or else `de`, and `my` or else `th`, if the site has them |
| Phone       | 375x812  | second | `ar-XB`, and `ja` if the site has it                                        |
| Tablet      | 768x1024 | main   | `en`                                                                        |
| Laptop      | 1280x800 | main   | `en`                                                                        |

A page that has none of a view's languages opens there in the first language it lists.

It reports what moves while the page loads, data loaded without `aria-busy`, sideways scrolling, text cut off, touch
targets under 44 px (24 px on the laptop; a link within a sentence may be smaller, and nothing in an `inert` part
counts, because nobody can press it), accessibility problems, text with
too little contrast, missing files, fonts the project never ships, and script errors. Where a picture or gradient lies
behind a text, or something overlaps it, the check measures the contrast from the pixels and ignores the worst 1% of
them. Of a text that is partly covered, the letters that show count. It skips a text that is completely covered,
off-screen or a single character. While a dialog with `aria-modal="true"` or a popover with a painted `::backdrop` is
open, only the texts in it are measured, because the rest is out of use. It looks at a page as it is once its animations
have ended. It also fails for a page in `src/pages` (`.astro`, `.md`, `.mdx`, `.html`) that `screens.yaml` doesn't list,
and finds no page anywhere else. The language belongs in the first folder, `src/pages/[locale]/` or `src/pages/[lang]/`.
A listed address counts only for the page that answers it, so list one also for `[slug].astro`. Leave
`src/pages/500.astro` out: it stands for a failing server and has no address with a language, so the check skips it. If
the styles name a font on purpose that visitors have, list it in `systemFonts`.

`.visual/report/page-check.md` lists each problem once, with the pages and views that have it, and so does
[the report page](#the-report-page).

**Before a launch,** open every page in every language: `UI_CHECKS_LANGUAGES=all pnpm visual:check`.

## Comparison with `main`

`ui-checks build-main` builds `main` in a temporary folder with that commit's own `visual:build`: the commit where this
branch left `origin/main`, so the repository needs a remote, or on a GitHub pull request the first parent of its merge
commit, the current `main`. If
`main` has no `visual:build` yet, every page counts as new. The comparison then photographs each page on a phone and a
desktop, in English, `en-XA` and `ar-XB`, and the home page also in one language per further writing system.

Declare a change you meant to make in a new file, whose name `main` doesn't have yet. On GitHub the failed check gives
you the file to copy, with the changed screens in it.

```yaml
# visual/changes/blue-button.yaml
- screens: [sign-in/wrong-code, terms] # one state, or a page with all its states; '*' is every page
  change: The main button is blue
  why: The new brand colour
```

An entry covers every language. For a change meant for only some, add them, such as `languages: [ar-XB]`: a difference
in another language then still fails the check. The file from GitHub names them if a screen changed only in some.

The check fails on a difference that no new file declares, a page that doesn't open, and a declared page or language
that doesn't exist. `.visual/report/summary.md` shows each different change once, as a picture (`main`, this branch, the
changed pixels in red), the biggest first, and names the other views and pages that have only changes already listed. It
also lists what `main` has and the branch dropped: pages, languages and themes. Look at the declared and new ones too: a
declaration also covers what you didn't mean to change. "Not compared" lists the pages that didn't open, and errors
outside the pages, such as a server that didn't start.

## The report page

`.visual/ui-checks.html` shows the results of both checks with their pictures, in one file that needs no other: open it
in a browser. First come the problems of the page check, then the changed screens, the biggest difference first, with
`main`, this branch and the changed pixels side by side, then the new screens, in the order of the project's list. Select
a picture to see it in full size. Each check replaces only its own part of the page.

The pictures on the page are compressed. The exact ones are the PNG files in `.visual/report`.

## A UI library

The checks open the stories of a built Storybook instead of pages:

```ts
export const checks: Checks = {
  screens: 'stories',
  themes: ['light', 'dark'], // the main one first
  build: 'storybook-static',
  serve: 'vite preview --outDir $BUILD --port $PORT --host 127.0.0.1 --strictPort --bypass-lock',
};
```

`visual:build` is `storybook build`, and there is no `screens.yaml`; in change files a story is `component-menu/open`,
from its id `component-menu--open`. The preview file takes the toolbar settings that the checks use, and the texts in
the test languages, from this package:

```ts
// .storybook/preview.ts
import { pseudoText } from '@galanov-and-co/i18n/pseudo';
import { storySettings } from '@galanov-and-co/ui-checks/storybook';
import { definePreview } from '@storybook/svelte-vite'; // or your framework's

export default definePreview({
  addons: [],
  ...storySettings({ themes: ['light', 'dark'], pseudoText }),
});
```

It brings `globalTypes`, `initialGlobals` and `decorators`; to add your own, merge them. `themes` is the list from
`visual/checks.ts`. For more than one, a decorator or addon of yours applies the chosen theme, `globals.theme`. Text in
`code` or below `translate="no"` stays English.

A Storybook without these settings, or whose toolbar lists other values, fails. The page check also fails for a
component in `src/components` without a story, and for a story that crashes, shows nothing or leaves for another story or
page. A story may set an address of its own. A link outside a sentence may be small if it has words and no background,
border or padding, because a story often shows it without its sentence.

## Class names as types

`ui-checks class-types` writes the types of all `src/**/*.module.css` to `generated/class-types`, so that a misspelt
class is a type error. Ignore `generated` in Git, and run the command before the type check. `astro check` doesn't read
`.svelte` files, so a site with Svelte components needs `svelte-check` too:

```jsonc
// package.json
"scripts": {
  "type-check": "ui-checks class-types && astro check && svelte-check --tsconfig ./tsconfig.json"
}
```

```jsonc
// tsconfig.json: "include" has to cover the generated folder
{
  "extends": "astro/tsconfigs/strict",
  "include": [".astro/types.d.ts", "**/*"],
  "exclude": ["dist"],
  "compilerOptions": { "rootDirs": [".", "./generated/class-types"] },
}
```

`astro check` needs the package `@astrojs/check`, and `svelte-check` the package of that name.

## In CI

- Check the pull request out with `fetch-depth: 2` and without a `ref`: `build-main` needs the merge commit GitHub makes,
  with its parents, and stops on anything else.
- Install Playwright's browser with `--with-deps`, and the package `fonts-noto-core` for Burmese and other letters the
  machine lacks. Without them the check measures empty boxes.
- To split a check over several machines, run each part with `--shard=1/3 --reporter=blob` and a file of its own in
  `PLAYWRIGHT_BLOB_OUTPUT_FILE`. Then `playwright merge-reports -c visual/playwright.config.ts <folder>` writes the
  same reports from all parts.

## Develop

```bash
pnpm test           # lists, languages, change files, pictures, class types
pnpm test:e2e       # every planted mistake, on pages and in a Storybook, and the comparison of two builds
pnpm quality:local  # everything
```

A new check needs a page with its mistake in `tests/planted.ts`.
