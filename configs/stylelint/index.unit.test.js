/**
 * The shared config refuses px font sizes wherever a web frontend writes CSS, accepts rem/em, and requires every
 * exclusion comment to give a reason and to silence something. The mirror-safe value patterns keep their
 * behaviour from the scaffold template they moved out of. Run with `node --test`.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import stylelint from 'stylelint';

import config from './index.js';

const PX_RULE = 'declaration-property-unit-disallowed-list';

/** Lint `code` as the file `filename` with the shared config, resolving its plugins from this package. */
async function lint(code, filename = 'src/styles/sample.css') {
  const { results } = await stylelint.lint({
    code,
    codeFilename: filename,
    config,
    configBasedir: import.meta.dirname,
  });
  const [result] = results;
  assert.ok(result, 'stylelint returned no result');
  assert.deepEqual(result.invalidOptionWarnings, [], 'the config carries an invalid option');
  return result.warnings;
}

const pxFindings = (warnings) => warnings.filter((w) => w.rule === PX_RULE);

/** A rule body that satisfies every other rule, so only the property under test can report. */
const css = (declaration) => `.title {\n  ${declaration};\n}\n`;
const theme = (declaration) => `@theme {\n  ${declaration};\n}\n`;

describe('px font sizes are refused', () => {
  for (const [label, code] of [
    ['font-size', css('font-size: 20px')],
    ['the font shorthand', css('font: 16px/1.5 sans-serif')],
    ['a --text-* token', theme('--text-lg: 18px')],
    ['a --text-* line-height sub-token', theme('--text-lg--line-height: 28px')],
    ['a --font-size-* token', theme('--font-size-body: 16px')],
    ['px inside clamp()', css('font-size: clamp(1rem, 1rem + 1vw, 20px)')],
    ['a var() fallback', css('font-size: var(--text-lg, 16px)')],
  ]) {
    test(label, async () => {
      assert.equal(pxFindings(await lint(code)).length, 1, code);
    });
  }

  test('in an .astro <style> block', async () => {
    const code = `<p class="title">x</p>\n<style>\n  .title {\n    font-size: 20px;\n  }\n</style>\n`;
    assert.equal(pxFindings(await lint(code, 'src/pages/index.astro')).length, 1);
  });

  test('in a .svelte <style> block', async () => {
    const code = `<p class="title">x</p>\n\n<style>\n  .title {\n    font-size: 20px;\n  }\n</style>\n`;
    assert.equal(pxFindings(await lint(code, 'src/components/Title.svelte')).length, 1);
  });
});

describe('rem, em and unitless values pass', () => {
  for (const code of [
    theme('--text-lg: 1.125rem'),
    theme('--text-lg--line-height: 1.5'),
    css('font-size: 1.25em'),
    css('font: 1rem/1.5 sans-serif'),
    theme('--text-shadow-sm: 0 1px 2px black'),
    theme('--spacing-gutter: 16px'),
  ]) {
    test(code.replaceAll('\n', ' '), async () => {
      assert.deepEqual(pxFindings(await lint(code)), []);
    });
  }
});

describe('exclusion comments', () => {
  const disabled = (comment, declaration = 'font-size: 13px') =>
    `.title {\n  ${comment}\n  ${declaration};\n}\n`;

  test('one with a reason silences the rule and reports nothing', async () => {
    const warnings = await lint(
      disabled(`/* stylelint-disable-next-line ${PX_RULE} -- bitmap glyphs render at 13 px */`),
    );
    // strict-value still asks this literal for a token; it is a different rule, outside the comment.
    assert.deepEqual(
      warnings.filter((w) => w.rule === PX_RULE || w.rule.startsWith('--report-')),
      [],
      JSON.stringify(warnings),
    );
  });

  test('one without a reason is an error', async () => {
    const warnings = await lint(disabled(`/* stylelint-disable-next-line ${PX_RULE} */`));
    assert.ok(
      warnings.some(
        (w) => w.rule === '--report-descriptionless-disables' && w.severity === 'error',
      ),
      JSON.stringify(warnings),
    );
  });

  test('one that silences nothing is an error', async () => {
    const warnings = await lint(
      disabled(
        `/* stylelint-disable-next-line ${PX_RULE} -- no longer needed */`,
        'font-size: 1rem',
      ),
    );
    assert.ok(
      warnings.some((w) => w.rule === '--report-needless-disables' && w.severity === 'error'),
      JSON.stringify(warnings),
    );
  });
});

test('a project extending the package gets the unit rule and the report flags', async () => {
  // Projects load the package through `extends`, where top-level flags must survive the merge.
  const { results } = await stylelint.lint({
    code: `.title {\n  /* stylelint-disable-next-line ${PX_RULE} */\n  font-size: 13px;\n  font: 16px/1.5 serif;\n}\n`,
    codeFilename: 'src/styles/sample.css',
    config: { extends: [fileURLToPath(new URL('./index.js', import.meta.url))] },
  });
  const rules = results[0].warnings.map((w) => w.rule);
  assert.ok(rules.includes('--report-descriptionless-disables'), JSON.stringify(rules));
  assert.ok(rules.includes(PX_RULE), JSON.stringify(rules));
});

test('the browser-support check loads its baseline browser list', async () => {
  // `extends browserslist-config-baseline` is resolved at lint time; a missing package throws here.
  assert.deepEqual(await lint(css('display: grid')), []);
});

// The mirror-safe value patterns (declaration-property-value-disallowed-list, portfolio/rules/i18n.md §5).
// stylelint turns a `/…/` string into a RegExp and tests the declaration's value against it, so the patterns are
// read from the config and run the same way here. A value is one or more space-separated parts, and a function
// call's parentheses may hold spaces: `calc(var(--a) + 1px)` is one part, not three.
const [disallowed] = config.rules['declaration-property-value-disallowed-list'];

/** stylelint's reading of a `/pattern/` string. */
function toRegExp(source) {
  const match = /^\/(.*)\/([a-z]*)$/s.exec(source);
  if (match === null) throw new Error(`not a /regex/ string: ${source}`);
  return new RegExp(match[1], match[2]);
}

function patternsFor(property) {
  const entry = Object.entries(disallowed).find(([key]) => toRegExp(key).test(property));
  if (entry === undefined) throw new Error(`no disallowed-list entry for ${property}`);
  return entry[1].map(toRegExp);
}

const refuses = (property, value) => patternsFor(property).some((pattern) => pattern.test(value));

describe('four-value margin, padding and inset', () => {
  test('refuses a shorthand whose right and left differ', () => {
    assert.equal(refuses('margin', '0 1px 0 2px'), true);
    assert.equal(refuses('padding', '1px 2px 3px 4px'), true);
    assert.equal(refuses('inset', '0 auto 0 0'), true);
  });

  test('reads a function call with spaces as one part', () => {
    assert.equal(refuses('margin', '0 calc(var(--a) + 1px) 0 var(--b)'), true);
    assert.equal(refuses('margin', '0 var(--b) 0 calc(var(--a) + 1px)'), true);
    assert.equal(
      refuses('padding', 'calc(1px + 2px) min(1px, 2px) 0 max(var(--x, 1px), 3px)'),
      true,
    );
  });

  test('passes a shorthand whose right and left are the same', () => {
    assert.equal(refuses('margin', '0 1px 0 1px'), false);
    assert.equal(refuses('margin', '0 calc(var(--a) + 1px) 0 calc(var(--a) + 1px)'), false);
    assert.equal(refuses('padding', '1px var(--x) 2px var(--x)'), false);
  });

  test('passes a shorthand of one, two or three parts, which mirrors', () => {
    assert.equal(refuses('margin', '0'), false);
    assert.equal(refuses('margin', '0 calc(var(--a) + 1px)'), false);
    assert.equal(refuses('padding', '1px calc(2px + 3px) 4px'), false);
  });
});

describe('left and right in background-position and transform-origin', () => {
  test('refuses the keyword', () => {
    assert.equal(refuses('background-position', 'left top'), true);
    assert.equal(refuses('background-position', 'right 10px center'), true);
    assert.equal(refuses('transform-origin', 'top left'), true);
  });

  test('passes a custom property whose name holds the word', () => {
    assert.equal(refuses('background-position', 'var(--left-gap) center'), false);
    assert.equal(refuses('transform-origin', 'var(--origin-right)'), false);
    assert.equal(refuses('background-position', 'calc(100% - var(--gap-left)) top'), false);
  });

  test('passes a position without the keyword', () => {
    assert.equal(refuses('background-position', 'center top'), false);
    assert.equal(refuses('transform-origin', '50% 50%'), false);
  });
});

describe('Tailwind v4 directives', () => {
  for (const code of [
    '@utility hint {\n  color: var(--color-clay);\n\n  @media (width < 40rem) {\n    padding-inline: var(--space-2);\n  }\n\n  &:hover {\n    color: var(--color-ink);\n  }\n}\n',
    '@custom-variant pointer-hover {\n  @media (hover: hover) {\n    &:hover {\n      @slot;\n    }\n  }\n}\n',
  ]) {
    test(`${code.split(' ')[0]} with a nested rule and @media`, async () => {
      assert.deepEqual(await lint(code), []);
    });
  }

  const fixture = readFileSync(
    new URL('./test-fixtures/tailwind-utility.css', import.meta.url),
    'utf8',
  );
  const DIRECTIVE_RULES = [
    'at-rule-no-unknown',
    'nesting-selector-no-missing-scoping-root',
    'no-invalid-position-declaration',
  ];

  test('a design package of @utility blocks lints clean', async () => {
    assert.deepEqual(await lint(fixture), []);
  });

  test('the same blocks are refused without the directive exemptions', async () => {
    // Guards the fixture: it must hold every shape the exemptions exist for, or the clean run above proves nothing.
    const bare = { ...config, rules: { ...config.rules } };
    for (const rule of DIRECTIVE_RULES) bare.rules[rule] = true;
    const { results } = await stylelint.lint({
      code: fixture,
      codeFilename: 'src/styles/sample.css',
      config: bare,
      configBasedir: import.meta.dirname,
    });
    const reported = new Set(results[0].warnings.map((w) => w.rule));
    for (const rule of DIRECTIVE_RULES) assert.ok(reported.has(rule), `${rule} not reported`);
  });

  test('an unknown at-rule is still refused', async () => {
    const warnings = await lint('@utilty hint {\n  color: var(--color-clay);\n}\n');
    assert.ok(
      warnings.some((w) => w.rule === 'at-rule-no-unknown'),
      JSON.stringify(warnings),
    );
  });
});

test('every peer dependency is one that all users of the package need', () => {
  // GitHub Packages drops `peerDependenciesMeta`, so an optional peer would be installed everywhere (gco-devkit#651).
  const manifest = JSON.parse(readFileSync(new URL('package.json', import.meta.url), 'utf8'));
  assert.equal(manifest.peerDependenciesMeta, undefined);
  assert.deepEqual(Object.keys(manifest.peerDependencies), [
    'postcss-html',
    'stylelint',
    'stylelint-config-standard',
  ]);
});
