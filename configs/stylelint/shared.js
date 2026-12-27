/** The rules that UI libraries and the pages using them share. Needs Stylelint 18. */
import { fileURLToPath } from 'node:url';

/** Token names start with one of these; any other custom property belongs to the component that defines it. */
const FAMILIES = 'border|color|ease|font|palette|radius|shadow|size|space|time|z';
const LOCAL = `/^--(?!(${FAMILIES})-)/`;
/** A colour named by its value: `--palette-ink`, `--red-500`, `--color-red-500`. */
const HUES =
  'slate|gr[ae]y|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose|brown';
const RAW_COLOUR_TOKEN = `var\\(\\s*--(palette-[\\w-]+|(color-)?(${HUES})-(50|[1-9]00|950))\\s*[,)]`;
const RAW_VALUE =
  '#[0-9a-f]{3,8}\\b|\\b(rgb|hsl|hwb|lab|lch|oklab|oklch)a?\\((?!\\s*from\\s+var\\()|(?<![\\w.-])-?[\\d.]*[1-9][\\d.]*(px|rem|em|ms|s)\\b|(?<![\\w-])(white|black|red|green|blue|yellow|orange|purple|pink|brown|gr[ae]y)(?![\\w-])';
/** Widths and grid sizes are free, also when a component names one: `--column-width: 12rem`. */
const WIDTH_NAME = '(width|height|size|columns?|rows?)';
const LOCAL_NOT_WIDTH = `/^--(?!(${FAMILIES})-)(?!.*${WIDTH_NAME}$)/`;

/**
 * Physical inline-axis value: a four-value `margin`, `padding` or `inset` whose fourth part (left) differs from
 * its second (right). A part is a run of non-space characters, or a function call whose parentheses may hold
 * spaces, nested three deep.
 */
const FOUR_VALUE_MIRROR_UNSAFE =
  '/^\\s*((?:[^\\s()]|\\((?:[^()]|\\((?:[^()]|\\([^()]*\\))*\\))*\\))+)\\s+((?:[^\\s()]|\\((?:[^()]|\\((?:[^()]|\\([^()]*\\))*\\))*\\))+)\\s+((?:[^\\s()]|\\((?:[^()]|\\((?:[^()]|\\([^()]*\\))*\\))*\\))+)\\s+(?!\\2\\s*$)((?:[^\\s()]|\\((?:[^()]|\\((?:[^()]|\\([^()]*\\))*\\))*\\))+)\\s*$/';

/** The start of a value up to a part that stands alone, outside any function such as `calc()`. */
const ALONE = '^([^()]|\\(([^()]|\\(([^()]|\\([^()]*\\))*\\))*\\))*(?<![\\w-])';
/** Such a name may hold any length, so on its own it is no way to set spacing, corners or text sizes. */
const LOCAL_WIDTH_ALONE = `${ALONE}var\\(\\s*(--(?!(${FAMILIES})-)[\\w-]*${WIDTH_NAME})\\s*[,)]`;

/** A class name that isn't camelCase, outside `:global()`, which holds the names of others. */
const NOT_CAMEL_CASE =
  '/^(?:(?!:global\\()[^]|:global\\([^)]*\\))*\\.(?=[a-zA-Z_-])(?![a-z][a-zA-Z0-9]*(?![\\w-]))/';

const TOKEN_FALLBACK = new RegExp(`var\\(\\s*--(${FAMILIES})-[\\w-]+\\s*,`);
const TOKEN_NAME = new RegExp(`^--(${FAMILIES})-`);

/** @param {string} property @param {string} value */
function valueMessage(property, value) {
  if (TOKEN_NAME.test(property)) {
    return `Define "${property}" in tokens.css, or give it a name that does not start like a token.`;
  }
  if (new RegExp(RAW_COLOUR_TOKEN).test(value)) {
    return 'Use a colour token named by its purpose, such as var(--color-danger).';
  }
  if (TOKEN_FALLBACK.test(value)) {
    return `Remove the fallback in "${value}": tokens always exist.`;
  }
  if (property.startsWith('--')) {
    return `Use a token from tokens.css for "${property}" instead of "${value}".`;
  }
  if (property.startsWith('outline')) {
    return 'Remove this line to keep the focus outline, or say in a disable comment what shows the focus instead.';
  }
  if (new RegExp(LOCAL_WIDTH_ALONE).test(value)) {
    return `Use a token made for "${property}" instead of "${value}".`;
  }
  return `Write "${property}" with logical values, such as margin-inline-start or inset-inline-end, so that it mirrors in right-to-left languages.`;
}

// `1em` and the like follow the text they stand in, so no token can replace them.
const FREE_VALUES = [
  '/^0[a-z]*$/',
  'auto',
  'none',
  'inherit',
  'transparent',
  'currentcolor',
  '100%',
  '/^-?1(em|ex|cap|lh)$/',
];

// Widths, positions and grids are free; every other length comes from a token.
const FREE_LENGTHS = [
  '/^(min-|max-)?(width|height|inline-size|block-size)$/',
  '/^(background|mask)-size$/',
  '/^grid/',
  '/^flex/',
  'columns',
  'column-width',
  '/^inset/',
  'top',
  'bottom',
  'translate',
  'transform',
  'aspect-ratio',
  '/^contain-intrinsic/',
];

// Better text and scrolling where the browser knows them; nothing breaks without them.
const HARMLESS_EXTRAS = {
  resize: ['/.*/'],
  'scrollbar-width': ['/.*/'],
  'user-select': ['/.*/'],
  'overscroll-behavior': ['/.*/'],
  'text-wrap': ['pretty'],
  'word-break': ['auto-phrase'],
};

/**
 * @param {string} tokens path of the UI library's `tokens.css`
 * @returns {import('stylelint').Config}
 */
export function shared(tokens) {
  if (!tokens) throw new Error("Pass the path of the UI library's tokens.css as `tokens`.");
  return {
    extends: ['stylelint-config-standard'],
    plugins: [
      'stylelint-plugin-defensive-css',
      'stylelint-plugin-use-baseline',
      fileURLToPath(new URL('vendor-import-layer.js', import.meta.url)),
    ],
    referenceFiles: [tokens],
    // An exception needs a reason, and goes when it is no longer needed.
    reportDescriptionlessDisables: true,
    reportNeedlessDisables: true,
    rules: {
      'import-notation': 'string',
      'custom-property-empty-line-before': null,
      'comment-empty-line-before': null,

      // Tokens
      'no-unknown-custom-properties': [
        true,
        {
          message:
            'Use a token that exists in tokens.css or add "%s" there first; if a script sets it, give it a default in the component.',
        },
      ],
      'value-type-custom-property-required-list': [
        ['color', 'length', 'time'],
        {
          ignoreValues: FREE_VALUES,
          // The colours of a mask are never seen.
          ignoreProperties: { color: ['/^mask/'], length: FREE_LENGTHS },
          message: 'Use a token from tokens.css instead of "%s".',
        },
      ],
      'declaration-property-custom-property-allowed-list': [
        {
          '/color$|^background$|^fill$|^stroke$/': ['/^--(color|palette)-/', LOCAL],
          '/^(margin|padding|gap|row-gap|column-gap)/': ['/^--space-/', LOCAL],
          '/radius$/': ['/^--radius-/', LOCAL],
          'font-size': ['/^--font-size-/', LOCAL],
          '/^border(-(inline|block)(-(start|end))?)?$/': ['/^--(border|color|palette)-/', LOCAL],
        },
        { message: 'Use a token made for "%s" instead of var(%s).' },
      ],
      'declaration-property-value-disallowed-list': [
        {
          [`/^--(${FAMILIES})-/`]: ['/./'],
          [LOCAL_NOT_WIDTH]: [`/${RAW_VALUE}/i`],
          '/.*/': [`/var\\(\\s*--(${FAMILIES})-[\\w-]+\\s*,/`, `/${RAW_COLOUR_TOKEN}/`],
          '/^(margin|padding|gap|row-gap|column-gap)|radius$|^font(-size)?$/': [
            `/${LOCAL_WIDTH_ALONE}/`,
          ],
          '/^outline(-style|-width|-color)?$/': [
            '/^(none|0[a-z]*)(\\s|$)/',
            `/${ALONE}transparent(?![\\w-])/`,
          ],
          '/^(margin|padding|inset|scroll-(margin|padding)|border-(width|style|color))$/': [
            FOUR_VALUE_MIRROR_UNSAFE,
          ],
          '/^(background-position|transform-origin)$/': ['/(?<![\\w-])(left|right)(?![\\w-])/'],
        },
        { message: valueMessage },
      ],

      // Screen widths by name
      'media-feature-name-disallowed-list': [
        ['/width$/', '/height$/', 'inline-size', 'block-size'],
        { message: 'Use a named breakpoint from breakpoints.css, such as @media (--tablet).' },
      ],
      'at-rule-disallowed-list': [
        ['custom-media'],
        { message: 'Define breakpoints in breakpoints.css, never here.' },
      ],

      // Both text directions
      'property-layout-mappings': [
        'flow-relative',
        {
          // Not about left and right. Four-value shorthands are checked above.
          ignoreProperties: [
            '/^(?!.*(left|right)).*(top|bottom|width|height|-[xy])/',
            '/^(margin|padding|inset|overflow|overscroll-behavior|scroll-(margin|padding)|border-(width|style|color))$/',
          ],
          message: 'Use the logical property instead, such as margin-inline-start.',
        },
      ],
      'value-keyword-layout-mappings': [
        'flow-relative',
        { message: 'Use a logical value, such as start or end, instead of left or right.' },
      ],

      // `:global` reaches a third-party class from a CSS Module. Pages may not use it.
      'selector-pseudo-class-no-unknown': [true, { ignorePseudoClasses: ['global'] }],

      // Styles never fight each other
      'gco-ui/vendor-import-layer': 'layer',
      'layer-name-pattern': [
        '^(reset|tokens|vendor|components|pages)$',
        {
          message:
            'Use one of our layers instead of "%s": reset, tokens, vendor, components or pages.',
        },
      ],
      'defensive-css/require-at-layer': [
        true,
        { message: 'Put this rule in a layer, such as @layer components or @layer pages.' },
      ],
      'declaration-no-important': [
        true,
        { message: 'Remove !important: the order of the layers decides which style wins.' },
      ],
      'selector-max-specificity': [
        '0,4,0',
        { message: 'Shorten the selector "%s" to one class where possible.' },
      ],
      'no-descending-specificity': null,

      // Phones and older browsers
      'defensive-css/no-accidental-hover': [
        true,
        {
          message:
            'Put :hover inside @media (hover: hover), so that it does not stick on touch screens.',
        },
      ],
      'plugin/use-baseline': [
        true,
        {
          available: 'widely',
          ignoreProperties: HARMLESS_EXTRAS,
          ignoreAtRules: ['custom-media'],
          message:
            'Use CSS that all supported browsers know, or put this after a fallback, in an @supports with exactly the same property and value.',
        },
      ],
    },
    overrides: [
      {
        files: ['**/tokens.css'],
        rules: { 'declaration-property-value-disallowed-list': null },
      },
      {
        files: ['**/breakpoints.css'],
        rules: { 'media-feature-name-disallowed-list': null, 'at-rule-disallowed-list': null },
      },
      {
        files: ['**/*.module.css'],
        rules: {
          'selector-class-pattern': null,
          'selector-disallowed-list': [
            [NOT_CAMEL_CASE],
            {
              message:
                'Write the class names in "%s" in camelCase, such as .primaryLink, so that a component can use styles.primaryLink.',
            },
          ],
        },
      },
      // `<style set:html={…}>` is empty until the page is built.
      { files: ['**/*.astro'], rules: { 'no-empty-source': null } },
      {
        files: ['**/*.{astro,svelte}'],
        customSyntax: 'postcss-html',
        // It takes a `style` attribute for a misplaced declaration.
        rules: { 'no-invalid-position-declaration': null },
      },
    ],
  };
}
