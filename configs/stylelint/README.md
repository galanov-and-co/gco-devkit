# @galanov-and-co/config-stylelint

Shared Stylelint configuration for GCO web frontends (Astro, Svelte, Tailwind v4, DaisyUI). The rules it enforces
are stated in gco-wiki `portfolio/rules/frontend/styling.md`.

## Base Rules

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

## Usage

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

**package.json:** the config's tools are peer dependencies; the project installs them.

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

Each line is a peer of this config, at the majors a new project takes. `stylelint-config-html` 2 needs `postcss-html`
2; the config still admits `stylelint-config-html` 1 with `postcss-html` 1, and `stylelint-order` 8.
