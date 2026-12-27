/**
 * Each rule of the `website` and `ui-library` entries reports its planted mistake, goes quiet once it is switched
 * off, and leaves the good examples alone. Runs on Stylelint 18, which this folder installs beside the parent's 17.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import stylelint from 'stylelint';

import uiLibrary from '../ui-library.js';
import website from '../website.js';

const options = { tokens: 'fixtures/tokens.css' };
const entries = { library: uiLibrary(options), page: website(options) };

async function lint(config, code, name = 'sample.css') {
  const { results } = await stylelint.lint({
    code,
    codeFilename: join(import.meta.dirname, 'fixtures', name),
    config,
    configBasedir: import.meta.dirname,
  });
  assert.deepEqual(results[0].invalidOptionWarnings, []);
  return results[0].warnings;
}

const list = (warnings) => warnings.map(({ rule, line, text }) => `${rule}:${line} ${text}`);
const component = (body) => `@layer components {\n  .card {\n    ${body}\n  }\n}\n`;
const page = (body) => `@layer pages {\n  .hero {\n    ${body}\n  }\n}\n`;
const inFile = (css) =>
  `<p class="hero">Hi</p>\n\n<style>\n  ${css.trim().replaceAll('\n', '\n  ')}\n</style>\n`;

const TYPE = 'value-type-custom-property-required-list';
const VALUE = 'declaration-property-value-disallowed-list';
const FAMILY = 'declaration-property-custom-property-allowed-list';

/** [mistake, rule, code, words of the message, entry, file name] */
const mistakes = [
  ['raw colour', TYPE, component('background: #c00;'), 'Use a token from tokens.css'],
  [
    'raw colour in color-mix()',
    TYPE,
    component('color: color-mix(in oklch, red, var(--color-ink));'),
  ],
  ['raw time', TYPE, component('transition: opacity 250ms;')],
  ['raw padding', TYPE, component('padding-block: 13px;')],
  ['raw gap', TYPE, component('gap: 3px;')],
  ['raw length in calc()', TYPE, component('padding: calc(13px + var(--space-1));')],
  ['raw font size', TYPE, component('font-size: 1.3rem;')],
  ['raw radius', TYPE, component('border-radius: 7px;')],
  ['raw border width', TYPE, component('border: 1px solid var(--color-ink);')],
  [
    'unknown token',
    'no-unknown-custom-properties',
    component('color: var(--color-inkk);'),
    'add "--color-inkk" there first',
  ],
  [
    'token of another kind',
    FAMILY,
    component('padding: var(--size-control);'),
    'made for "padding"',
  ],
  [
    'token defined in a component',
    VALUE,
    component('--color-mine: var(--color-ink);'),
    'Define "--color-mine" in tokens.css',
  ],
  ['raw palette colour', VALUE, component('color: var(--palette-ink);'), 'named by its purpose'],
  [
    'raw palette colour in a shadow',
    VALUE,
    component('box-shadow: 0 0 0 var(--border-1) var(--palette-ink);'),
    'named by its purpose',
  ],
  [
    'raw palette colour by scale',
    VALUE,
    component('color: var(--red-500);'),
    'named by its purpose',
  ],
  [
    'token fallback',
    VALUE,
    component('color: var(--color-ink, currentcolor);'),
    'Remove the fallback',
  ],
  [
    'raw colour behind a local name',
    VALUE,
    component('--card-ink: #f00;'),
    'Use a token from tokens.css for "--card-ink"',
  ],
  [
    'raw length behind a local name',
    VALUE,
    component('--card-gap: 13px;'),
    'Use a token from tokens.css for "--card-gap"',
  ],
  ['focus outline removed', VALUE, component('outline: none;'), 'keep the focus outline'],
  [
    'four values that do not mirror',
    VALUE,
    component('padding: 0 var(--space-1) 0 var(--space-2);'),
    'mirrors in right-to-left',
  ],
  [
    'left in a position',
    VALUE,
    component('transform-origin: left center;'),
    'mirrors in right-to-left',
  ],
  [
    'left or right property',
    'property-layout-mappings',
    component('padding-left: var(--space-1);'),
    'Use the logical property',
  ],
  [
    'left or right value',
    'value-keyword-layout-mappings',
    component('text-align: left;'),
    'Use a logical value',
  ],
  [
    'screen width by hand',
    'media-feature-name-disallowed-list',
    '@layer components {\n  @media (width >= 48rem) {\n    .card {\n      gap: 0;\n    }\n  }\n}\n',
    'Use a named breakpoint',
  ],
  [
    'breakpoint defined elsewhere',
    'at-rule-disallowed-list',
    '@custom-media --wide (width >= 48rem);\n',
    'breakpoints.css',
  ],
  [
    'unknown layer',
    'layer-name-pattern',
    '@layer componets {\n  .card {\n    gap: 0;\n  }\n}\n',
    'instead of "componets"',
  ],
  [
    'no layer',
    'defensive-css/require-at-layer',
    '.card {\n  gap: 0;\n}\n',
    'Put this rule in a layer',
  ],
  [
    'open source styles outside vendor',
    'gco-ui/vendor-import-layer',
    "@import 'cally/theme.css' layer(components);\n",
    'with layer(vendor)',
  ],
  [
    'open source styles on a page',
    'gco-ui/vendor-import-layer',
    "@import 'swiper/css' layer(vendor);\n",
    'in the UI library',
    'page',
  ],
  [
    'raw font size behind a width name',
    VALUE,
    component('--title-size: 1.3rem;\n\n    font-size: var(--title-size);'),
    'made for "font-size"',
  ],
  [
    'raw spacing behind a width name',
    VALUE,
    component('--card-size: 13px;\n\n    padding: var(--card-size);'),
    'made for "padding"',
  ],
  [
    'raw gap behind a width name',
    VALUE,
    component('--card-width: 13px;\n\n    gap: var(--card-width);'),
  ],
  [
    'raw corner behind a width name',
    VALUE,
    component('--card-size: 13px;\n\n    border-radius: var(--card-size);'),
  ],
  [
    'raw font size behind a width name in the shorthand',
    VALUE,
    component('--title-size: 1.3rem;\n\n    font: var(--title-size) / 1.2 var(--font-text);'),
    'made for "font"',
  ],
  [
    'raw spacing behind a width name beside calc()',
    VALUE,
    component('--card-size: 13px;\n\n    padding: calc(var(--space-1) * 2) var(--card-size);'),
  ],
  [
    'property that only a script sets',
    'no-unknown-custom-properties',
    component('inline-size: var(--progress);'),
    'give it a default in the component',
  ],
  ['invisible focus outline', VALUE, component('outline-color: transparent;'), 'focus outline'],
  [
    'invisible focus outline in one line',
    VALUE,
    component('outline: var(--border-1) solid transparent;'),
    'focus outline',
  ],
  [
    '!important',
    'declaration-no-important',
    component('color: var(--color-ink) !important;'),
    'Remove !important',
  ],
  [
    'high specificity',
    'selector-max-specificity',
    '@layer components {\n  #card {\n    gap: 0;\n  }\n}\n',
    'Shorten the selector',
  ],
  [
    'hover on touch screens',
    'defensive-css/no-accidental-hover',
    '@layer components {\n  .card:hover {\n    color: var(--color-ink);\n  }\n}\n',
    '@media (hover: hover)',
  ],
  [
    'CSS some browsers lack',
    'plugin/use-baseline',
    component('field-sizing: content;'),
    'all supported browsers',
  ],
  [
    'new CSS in an @supports for another value',
    'plugin/use-baseline',
    component('@supports (field-sizing: fixed) {\n      field-sizing: content;\n    }'),
    'the same property and value',
  ],
  [
    'hyphens in a class name of a CSS Module',
    'selector-disallowed-list',
    '@layer components {\n  .primary-link {\n    gap: 0;\n  }\n}\n',
    'camelCase',
    'library',
    'sample.module.css',
  ],
  [
    'hyphens in a class name of a CSS Module beside :global',
    'selector-disallowed-list',
    '@layer components {\n  :global(.map-popup) .primary-link {\n    gap: 0;\n  }\n}\n',
    'camelCase',
    'library',
    'sample.module.css',
  ],
  [
    'margin on a component',
    'declaration-property-value-allowed-list',
    component('margin-block: var(--space-1);'),
    'let the page set the space',
  ],
  [
    'component mistake in .astro',
    TYPE,
    inFile(component('color: #c00;')),
    '',
    'library',
    'Card.astro',
  ],
  [
    'component mistake in .svelte',
    TYPE,
    inFile(component('color: #c00;')),
    '',
    'library',
    'Card.svelte',
  ],
  ['style attribute', TYPE, '<p style="color: #c00">Hi</p>\n', '', 'library', 'Card.astro'],
  [
    'border on a page',
    'property-allowed-list',
    page('border: var(--border-1) solid var(--color-ink);'),
    'Move "border" into the UI library',
    'page',
  ],
  [
    'corner on a page',
    'property-allowed-list',
    page('border-radius: var(--radius-1);'),
    '',
    'page',
  ],
  ['shadow on a page', 'property-allowed-list', page('box-shadow: none;'), '', 'page'],
  [
    'text style on a page',
    'property-allowed-list',
    page('font-size: var(--font-size-1);'),
    '',
    'page',
  ],
  [
    'background picture on a page',
    'declaration-property-value-allowed-list',
    page('background: url("a.png");'),
    'Use a colour token',
    'page',
  ],
  [
    ':global on a page',
    'selector-pseudo-class-disallowed-list',
    inFile('@layer pages {\n  .hero :global(.card) {\n    gap: 0;\n  }\n}\n'),
    'Change the component',
    'page',
    'index.astro',
  ],
];

describe('planted mistakes', () => {
  for (const [name, rule, code, words = '', entry = 'library', file] of mistakes) {
    test(name, async () => {
      const config = entries[entry];
      const warnings = await lint(config, code, file);
      assert.deepEqual(
        [...new Set(warnings.map((w) => w.rule))],
        [rule],
        list(warnings).join('\n'),
      );
      assert.ok(warnings[0].text.includes(words), warnings[0].text);
      assert.doesNotMatch(warnings[0].text, /%[sd]/);

      const off = (part) => ({ ...part, rules: { ...part.rules, [rule]: null } });
      const without = { ...off(config), overrides: config.overrides.map(off) };
      assert.deepEqual(list(await lint(without, code, file)), []);
    });
  }

  test('every rule with our own message has a planted mistake', () => {
    const planted = new Set(mistakes.map(([, rule]) => rule));
    const ours = Object.values(entries)
      .flatMap((config) => [config, ...config.overrides])
      .flatMap(({ rules }) =>
        Object.keys(rules).filter(
          (rule) => rules[rule]?.[1]?.message || rule.startsWith('gco-ui/'),
        ),
      );
    assert.deepEqual(
      [...new Set(ours)].filter((rule) => !planted.has(rule)),
      [],
    );
  });
});

describe('exceptions', () => {
  const exception = (reason, body) =>
    component(`/* stylelint-disable-next-line ${TYPE}${reason} */\n    ${body}`);

  for (const [name, code, expected] of [
    ['with a reason', exception(' -- matches the hardware frame', 'gap: 3px;'), []],
    ['without a reason', exception('', 'gap: 3px;'), ['--report-descriptionless-disables']],
    ['no longer needed', exception(' -- old', 'gap: 0;'), ['--report-needless-disables']],
  ]) {
    test(name, async () => {
      assert.deepEqual(
        (await lint(entries.library, code)).map((w) => w.rule),
        expected,
      );
    });
  }
});

describe('good files', () => {
  for (const [entry, file] of [
    ['library', 'tokens.css'],
    ['library', 'breakpoints.css'],
    ['library', 'styles.css'],
    ['library', 'card.module.css'],
    ['page', 'index.astro'],
    ['page', 'Settings.svelte'],
    ['page', 'Theme.astro'],
  ]) {
    test(file, async () => {
      const code = readFileSync(join(import.meta.dirname, 'fixtures', file), 'utf8');
      assert.deepEqual(list(await lint(entries[entry], code, file)), []);
    });
  }
});

test('the path of tokens.css is required', () => {
  assert.throws(() => website({}), /tokens\.css/);
});
