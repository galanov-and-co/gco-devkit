# @galanov-and-co/config-stylelint

Shared Stylelint configurations for GCO web frontends.

| Import | For | Stylelint |
| ------ | --- | --------- |
| `config-stylelint` | websites on Tailwind v4 and DaisyUI ([below](#tailwind-websites)) | 17 |
| `config-stylelint/website` | pages in plain CSS: they only arrange components | 18 |
| `config-stylelint/ui-library` | the components of a UI library: everything from tokens, in layers | 18 |

## Plain CSS

Give either one the path of the UI library's `tokens.css`, relative to the configuration file:

```js
// stylelint.config.js of a website; a UI library imports `config-stylelint/ui-library` instead
import website from '@galanov-and-co/config-stylelint/website';

export default website({ tokens: '../../packages/ui-library/src/styles/tokens.css' });
```

```json
{
  "scripts": { "lint:css": "stylelint \"src/**/*.{css,astro,svelte}\" --max-warnings 0" }
}
```

Run it without `--cache`, which would hide a renamed token.

Both check that:

- colours, times, spacing, font sizes, radii and other lengths come from tokens; widths, positions and grids are free
- tokens exist, are defined only in `tokens.css` and have no fallback; components use a colour by its purpose
  (`--color-danger`), never by its value (`--palette-red`, `--red-500`)
- every rule is in a layer: `reset`, `tokens`, `vendor`, `components` or `pages`
- there is no `!important`, high specificity, left or right, or hidden focus outline, and `:hover` is inside
  `@media (hover: hover)`
- screen widths are named breakpoints, defined in `breakpoints.css`
- all supported browsers know the CSS, apart from a few extras that do no harm where they are missing; anything newer
  goes in an `@supports` with exactly the same property and value
- class names in a `.module.css` file are camelCase, for `styles.primaryLink`; elsewhere they are kebab-case

| Only in | Also checked |
| ------- | ------------ |
| `ui-library` | no margins except `0`, `auto` and `calc(-1 * var(--space-…))`; style sheets of other packages are imported with `layer(vendor)` |
| `website` | only layout, spacing, widths, and text and background colours; no `:global`; no style sheets of other packages, except of one whose name ends in `ui-library` |

Token names start with `--border-`, `--color-`, `--ease-`, `--font-`, `--palette-`, `--radius-`, `--shadow-`, `--size-`,
`--space-`, `--time-` or `--z-`. A component may define properties of its own under any other name, with a token as the
value. One that holds a width ends in `-width`, `-height`, `-size`, `-column(s)` or `-row(s)`. It may hold any
length, so it can't set spacing, radii or font sizes on its own, only inside `calc()`. One that a script
sets gets a default in the component: `--progress: 0%`.

An exception says why. Without a reason, or once it is no longer needed, it is an error:

```css
/* stylelint-disable-next-line declaration-no-important -- hidden things stay hidden in every layer */
```

Install next to it: `stylelint` 18, `stylelint-config-standard` 41, `postcss-html` 2, `stylelint-plugin-defensive-css` and
`stylelint-plugin-use-baseline`.

`postcss-html` 2 brings in an old `domutils` with known vulnerabilities, so a security scan fails until the project
overrides it:

```yaml
# pnpm-workspace.yaml
overrides:
  "htmlparser2@9>domutils": "^4.1.2"
```

## Tailwind Websites

The rules it enforces are stated in gco-wiki `portfolio/rules/frontend/styling.md`.

### Base Rules

See [index.js](index.js). Among them:

- **No px font sizes** (`declaration-property-unit-disallowed-list`): `font-size`, the `font` shorthand and the
  font-size tokens (`--text-*` except `--text-shadow-*`, `--font-size-*`) take rem or em, inside functions and
  `var()` fallbacks too.
- **Reasoned exclusions only**: `reportDescriptionlessDisables` and `reportNeedlessDisables` are on, so an
  exclusion must say why and must silence something:

  ```css
  /* stylelint-disable-next-line declaration-property-unit-disallowed-list -- <why rem/em is a bad fit here> */
  ```

- **Tailwind v4 directives** pass `at-rule-no-unknown`: `@theme`, `@source`, `@plugin`, `@layer`, `@apply`,
  `@utility` and `@custom-variant`, with `&` rules and `@media` nested in them. A shared component class is written as
  `@utility`, so a build emits it only where a page uses it.

### Usage

The config holds rules only. Overrides that name the project's file layout stay in the project:

```json
{
  "extends": ["@galanov-and-co/config-stylelint"],
  "overrides": [
    {
      "files": ["src/styles/global.css"],
      "rules": { "scale-unlimited/declaration-strict-value": null }
    }
  ]
}
```

**package.json:** the project installs the config's tools. `stylelint`, `stylelint-config-standard` and `postcss-html` are
peer dependencies; the lint names any other that is missing.

```json
{
  "devDependencies": {
    "@galanov-and-co/config-stylelint": "^1.0.2",
    "browserslist-config-baseline": "^0.5.0",
    "postcss-html": "^2.0.0",
    "stylelint": "^17.10.0",
    "stylelint-config-html": "^2.0.0",
    "stylelint-config-standard": "^40.0.0",
    "stylelint-declaration-strict-value": "^1.11.1",
    "stylelint-high-performance-animation": "^2.0.0",
    "stylelint-no-unsupported-browser-features": "^8.1.1",
    "stylelint-order": "^9.0.0",
    "stylelint-use-logical": "^2.1.3"
  }
}
```

These are the majors a new project takes. `stylelint-config-html` 2 needs `postcss-html`
2; the config still admits `stylelint-config-html` 1 with `postcss-html` 1, and `stylelint-order` 8.
