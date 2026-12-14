/**
 * Shared Stylelint configuration for GCO web frontends (Astro, Svelte, Tailwind v4, DaisyUI).
 * The rules it enforces are stated in gco-wiki `portfolio/rules/frontend/styling.md`.
 *
 * Rules only: overrides that name a project's file layout (its `global.css`, its `.astro` pages) stay in the
 * project's own `.stylelintrc.json`, next to the `extends` that loads this file.
 */

/**
 * Physical inline-axis value: a four-value `margin`, `padding` or `inset` whose fourth part (left) differs from
 * its second (right). A part is a run of non-space characters, or a function call whose parentheses may hold
 * spaces, nested three deep.
 */
const FOUR_VALUE_MIRROR_UNSAFE =
  '/^\\s*((?:[^\\s()]|\\((?:[^()]|\\((?:[^()]|\\([^()]*\\))*\\))*\\))+)\\s+((?:[^\\s()]|\\((?:[^()]|\\((?:[^()]|\\([^()]*\\))*\\))*\\))+)\\s+((?:[^\\s()]|\\((?:[^()]|\\((?:[^()]|\\([^()]*\\))*\\))*\\))+)\\s+(?!\\2\\s*$)((?:[^\\s()]|\\((?:[^()]|\\((?:[^()]|\\([^()]*\\))*\\))*\\))+)\\s*$/';

/** @type {import('stylelint').Config} */
const config = {
  extends: ['stylelint-config-standard', 'stylelint-config-html'],
  plugins: [
    'stylelint-no-unsupported-browser-features',
    'stylelint-order',
    'stylelint-declaration-strict-value',
    'stylelint-use-logical',
    'stylelint-high-performance-animation',
  ],
  // An exclusion comment must say why (`/* stylelint-disable-next-line <rule> -- <reason> */`), and one that
  // silences nothing is an error: px is an exception with a stated reason, never a habit (styling.md, units).
  reportDescriptionlessDisables: true,
  reportNeedlessDisables: true,
  rules: {
    'color-function-notation': 'modern',
    'alpha-value-notation': 'percentage',
    'media-feature-range-notation': 'context',
    'font-weight-notation': 'numeric',
    // CSS `@import` serialises requests; Tailwind's own `@import` lives in `global.css`, which the project's
    // override exempts.
    'at-rule-disallowed-list': ['import'],
    // Tailwind v4's directives. `@utility` and `@custom-variant` define classes and variants in CSS: a component class
    // written as `@utility` is emitted only when a page uses it, where one in `@layer components` always is.
    'at-rule-no-unknown': [
      true,
      {
        ignoreAtRules: [
          'tailwind',
          'apply',
          'layer',
          'plugin',
          'source',
          'theme',
          'config',
          'utility',
          'custom-variant',
        ],
      },
    ],
    // Inside `@utility` and `@custom-variant`, `&` and a nested `@media` are scoped by the directive, which Tailwind
    // turns into the class or the variant: neither is a selector or declaration out of place there.
    'nesting-selector-no-missing-scoping-root': [
      true,
      { ignoreAtRules: ['utility', 'custom-variant'] },
    ],
    'no-invalid-position-declaration': [true, { ignoreAtRules: ['utility'] }],
    'declaration-no-important': true,
    'selector-max-id': 0,
    'selector-max-universal': 0,
    'custom-property-pattern':
      '^(color|space|size|radius|font|shadow|elev|z|opacity|time|ease)-[a-z0-9-]+$',
    // Project classes are kebab-case; DaisyUI component classes keep their own shape.
    'selector-class-pattern':
      '^(?:[a-z][a-z0-9-]+|(?:(btn|card|alert|badge|input|textarea|select|checkbox|radio|toggle|table|menu|dropdown|tab|navbar|breadcrumbs|steps|link|mask|kbd|collapse|carousel|swap|avatar|tooltip|mockup|hero|stats|footer|rating|join|indicator|divider)(?:[-:\\\\[\\\\]a-z0-9]*)))$',
    // Design values come from `@theme` tokens, never literals.
    'scale-unlimited/declaration-strict-value': [
      [
        '/color$/',
        'background',
        'background-color',
        'border',
        'border-color',
        'outline-color',
        'fill',
        'stroke',
        'box-shadow',
        'font-size',
        'line-height',
        'letter-spacing',
        'gap',
        'margin',
        'margin-*',
        'padding',
        'padding-*',
        'z-index',
      ],
      {
        ignoreValues: ['inherit', 'transparent', 'currentcolor', '0', 'none'],
        ignoreFunctions: true,
      },
    ],
    // Font sizes in rem or em, never px: a px font size ignores the reader's browser font-size setting. Covers
    // `font-size`, the `font` shorthand and the font-size tokens — Tailwind v4's `--text-*` (with their
    // `--line-height` and `--letter-spacing` sub-tokens) and `--font-size-*` — inside functions and `var()`
    // fallbacks too. `--text-shadow-*` holds shadow offsets, not font sizes, and is left alone.
    'declaration-property-unit-disallowed-list': [
      {
        'font-size': ['px'],
        font: ['px'],
        '/^--text-(?!shadow)/': ['px'],
        '/^--font-size/': ['px'],
      },
      {
        message:
          'px font size: use rem, or em for a size that follows its own text (portfolio/rules/frontend/styling.md, units). A genuine exception takes `/* stylelint-disable-next-line declaration-property-unit-disallowed-list -- <reason> */`',
      },
    ],
    'order/order': [
      'custom-properties',
      'declarations',
      { type: 'at-rule', name: 'layer' },
      { type: 'at-rule', name: 'supports' },
      { type: 'at-rule', name: 'media' },
      'rules',
    ],
    'plugin/no-unsupported-browser-features': [
      true,
      {
        browsers: ['extends browserslist-config-baseline'],
        severity: 'warning',
        ignorePartialSupport: true,
      },
    ],
    'plugin/no-low-performance-animation-properties': true,
    'csstools/use-logical': [true, { severity: 'error' }],
    // Mirror-safe values for right-to-left languages (portfolio/rules/i18n.md §5).
    'declaration-property-value-disallowed-list': [
      {
        '/^(margin|padding|inset)$/': [FOUR_VALUE_MIRROR_UNSAFE],
        '/^(background-position|transform-origin)$/': ['/(?<![\\w-])(left|right)(?![\\w-])/'],
      },
      {
        message:
          'Physical inline-axis value: a four-value shorthand whose right and left differ, or `left`/`right` in a position, does not mirror in right-to-left languages. Use logical longhands (`margin-inline-start`, `inset-inline-end`) and keep `left`/`right` out of positions (portfolio/rules/i18n.md §5)',
      },
    ],
    'comment-empty-line-before': null,
  },
};

export default config;
