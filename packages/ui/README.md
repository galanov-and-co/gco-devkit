# @galanov-and-co/ui

The products' shared UI library. Today it holds the look as CSS source (design tokens, one light daisyUI theme, the
Hanken Grotesk font, base styles, component classes); a component joins when a second app needs the same one.

It ships source, never prebuilt CSS: each app's own Tailwind build compiles it, so a build holds only the classes and
tokens its pages use. There is no runtime.

## Use

Install it beside Tailwind 4 and daisyUI 5, which it takes as peers:

```json
{
  "dependencies": {
    "@galanov-and-co/ui": "^0.1.0",
    "daisyui": "5.8.3",
    "tailwindcss": "4.3.5"
  }
}
```

Wire it in the app's `src/styles/global.css`, in this order:

```css
@import 'tailwindcss' source(none);

@source '../**/*.{astro,svelte,tsx,ts,jsx,js,md,mdx,html}';
@source '../../node_modules/@galanov-and-co/ui/src/**/*.{astro,svelte}';

@import '@galanov-and-co/ui/theme.css';

@plugin 'daisyui' {
  themes: false;
  logs: false;
  include: button;
  exclude: properties;
}

@import '@galanov-and-co/ui/daisyui-theme.css';
@import '@galanov-and-co/ui/base.css';
@import '@galanov-and-co/ui/utilities.css';
```

- **`@source`:** scan the package's component sources only, `src/**/*.{astro,svelte}`, never the whole package. Its
  README and tests name every class, and a scan that reached them would put every class in the build. The package
  holds no components yet, so the line matches nothing until one joins.
- **`include`:** the app's own list of the daisyUI components its pages use, and nothing more; the package names
  none. `button` is needed by `btn`. A control used on a few pages styles itself in its own component's `<style>`.
- **`themes: false`:** `daisyui-theme.css` is the only theme. daisyUI's built-in `light` would ship a second set of
  colours that the package's theme overrides.
- **Order:** `theme.css` before `daisyui-theme.css`, which maps its tokens.

[tests/fixture](tests/fixture) is an app wired this way.

## What it holds

| File                                        | What                                                                                                                                                                                                                                                                           |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `theme.css`                                 | The tokens, in one `@theme` block: colours, the type scale and weights, the 8 px spacing unit, `--rule`, `--control`, `--target`, `--page-max`. Tailwind emits a token only when a utility class, the stylesheet or a scanned source (a component's `<style>` block) reads it. |
| `tokens.css`                                | The same tokens as plain variables on `:root`, for a page without Tailwind, such as mail. Generated from `theme.css` (`pnpm generate:tokens`); never edit it.                                                                                                                  |
| `daisyui-theme.css`                         | The one light daisyUI theme: square corners, 2 px borders, flat, colours mapped from the tokens.                                                                                                                                                                               |
| `base.css`                                  | Base styles: the page's ground and text, links, the focus ring, code, bold, wrapping.                                                                                                                                                                                          |
| `utilities.css`                             | The component classes, each an `@utility`, emitted only where a page uses it.                                                                                                                                                                                                  |
| `fonts.css`, `fonts-optional.css`, `fonts/` | Hanken Grotesk and its metric-matched fallback.                                                                                                                                                                                                                                |

### Component classes

| Class                                                     | What                                                                                                                                                                      |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `btn`                                                     | daisyUI's button made the plain button: an Ink outline, the display weight, at least 48 px tall. Repaint it through `--btn-bg`, `--btn-border` and `--btn-fg`.            |
| `btn-primary`                                             | With `btn`: a screen's one next action, Persimmon with a Paper label.                                                                                                     |
| `notice`                                                  | A message that needs the reader's attention: Ink text beside a 2 px Ink bar. One per page.                                                                                |
| `hint`                                                    | An aside or a confirmation: small Clay text.                                                                                                                              |
| `header-bar`, `header-brand`, `header-nav`, `header-link` | The header's row: the brand at its start, the links at its end, each link a 44 px target, underlined when hovered or current. A menu for narrow screens is the app's own. |

The markup and scripts of a notice, a hint or a header stay in each app's own components; the classes give them the
shared look.

**States.** A hovered button turns Ink with a Stone label, only where a pointer hovers. A focused control draws a
3 px Ink ring. A button waiting on something takes `aria-disabled="true"` and keeps its rest paint, so the reader
still sees which action it is; a natively `disabled` button keeps daisyUI's muted look.

### Fonts

Link one font file per page, never through Tailwind, and set `data-brand-font` on `<html>` on a page whose language
the face covers; any other page downloads no font file and sets the system stack, or the script stack in
`--font-script`.

- `fonts.css`: a page whose language the face draws from its latin, latin-ext and vietnamese files, with
  `font-display: swap`. Preload `fonts/hanken-grotesk-latin-wght-normal.woff2` (34.7 KB).
- `fonts-optional.css`: a page whose language needs a file past latin: the whole face as one 62.2 KB file with
  `font-display: optional`.

The face is under the SIL Open Font License, in `fonts/hanken-grotesk-OFL.txt`.

## Budget

A page that uses every class receives a stylesheet of at most **4,500 bytes** in transfer bytes (gzip -9), Tailwind's
preflight and daisyUI's button included; [tests/size-budget.json](tests/size-budget.json) holds the figure. An app
using fewer classes receives less. Fonts are separate files, outside the budget.

## Contrast

Every text colour the default theme sets on a ground it sets meets **4.14:1** (WCAG 2) or more. Only the primary
button's label, Paper on Persimmon at 20 px and weight 800, is under 4.5:1; every other pair is 5.08:1 or more. Large
text only (24 px, or 19 px at 700 and over) may use a pair under 4.5:1.

## Checks

```sh
pnpm test        # the fixture build, the budget, the contrast floor, the tokens, the product-term search
pnpm lint:css
pnpm vrt:check   # the VRT page in the pinned vrt-runner image, linux/amd64
pnpm vrt:update  # rewrite the baselines; never commit ones rendered elsewhere
```

- **Fixture build:** an app's build holds the classes its page uses and none of the others.
- **Budget** and **contrast:** as above; each fails when the README stops stating its figure.
- **Product terms:** the package is the look every app shares, so a word that belongs to one product fails the
  search wherever it appears in the package.
- **VRT:** [tests/vrt/page.html](tests/vrt/page.html) renders every class and state at 1,280 and 375 px wide.
