/**
 * The size budget: a page that uses every class of the package receives a stylesheet of at most the budget, in
 * transfer bytes. The page is the VRT page, so it must name every class the package defines.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { before, test } from 'node:test';

import { buildCss, gzipBytes, hasClass, PACKAGE, utilityNames } from './build-css.mjs';

const { stylesheetGzipBytes: BUDGET } = JSON.parse(
  readFileSync(join(PACKAGE, 'tests', 'size-budget.json'), 'utf8'),
);
/** The budget as the README writes it, with a comma between thousands. */
const STATED = `${String(BUDGET).replace(/\B(?=(\d{3})+$)/g, ',')} bytes`;

let css = '';

before(() => {
  css = buildCss('tests/vrt/global.css');
});

test('the every-class page uses every class the package defines', () => {
  const names = utilityNames();
  assert.ok(names.length > 0, 'utilities.css defines no class');
  assert.deepEqual(
    names.filter((name) => !hasClass(css, name)),
    [],
    'tests/vrt/page.html leaves these classes out, so neither the budget nor the VRT covers them',
  );
});

test(`the stylesheet is within the budget of ${BUDGET} bytes`, () => {
  const bytes = gzipBytes(css);
  assert.ok(
    bytes <= BUDGET,
    `the every-class stylesheet is ${bytes} bytes, over the ${BUDGET}-byte budget`,
  );
});

test('the README states the budget', () => {
  const readme = readFileSync(join(PACKAGE, 'README.md'), 'utf8');
  assert.ok(readme.includes(STATED), `README.md does not state the budget as "${STATED}"`);
});
