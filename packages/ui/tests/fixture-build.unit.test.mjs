/**
 * A consuming app's build holds only what its pages use: the package's classes and tokens its sources name, and
 * none of the others, even though the package's README and tests name them all.
 */
import assert from 'node:assert/strict';
import { before, describe, test } from 'node:test';

import { buildCss, hasClass, utilityNames } from './build-css.mjs';

/** What the fixture's page uses (`tests/fixture/src/pages/index.astro`). */
const USED = ['btn', 'btn-primary', 'hint'];

describe('a consumer build', () => {
  let css = '';

  before(() => {
    css = buildCss('tests/fixture/src/styles/global.css');
  });

  for (const name of USED) {
    test(`holds .${name}, which its page uses`, () => {
      assert.ok(hasClass(css, name), `.${name} is missing from the build`);
    });
  }

  test('holds no other class of the package', () => {
    const unused = utilityNames().filter((name) => !USED.includes(name));
    assert.ok(unused.length > 0, 'utilities.css defines no class the fixture leaves unused');
    assert.deepEqual(
      unused.filter((name) => hasClass(css, name)),
      [],
      'classes the page never names reached the build',
    );
  });

  test('holds a token a component reads only in its own style block', () => {
    assert.match(css, /--space-4:/);
  });

  test('holds no token nothing reads', () => {
    for (const token of ['--color-ash', '--text-h1', '--page-max', '--target']) {
      assert.doesNotMatch(css, new RegExp(`${token}:`), `${token} reached the build`);
    }
  });

  test("holds the package's theme as the only daisyUI theme", () => {
    assert.equal(css.match(/--color-base-100:/g)?.length, 1);
    assert.match(css, /--color-base-100:#ecece7/);
  });
});
