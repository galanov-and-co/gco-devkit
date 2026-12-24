/**
 * `src/theme.css` is the one place a value is written: the plain variables are generated from it, and the daisyUI
 * theme maps only tokens it defines.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { themeTokens, tokensCss } from '../scripts/generate-tokens.mjs';
import { PACKAGE } from './build-css.mjs';

const read = (file) => readFileSync(join(PACKAGE, 'src', file), 'utf8');

test('tokens.css is theme.css as plain variables (run `pnpm generate:tokens`)', () => {
  assert.equal(read('tokens.css'), tokensCss(read('theme.css')));
});

test('every token the daisyUI theme maps is defined in theme.css', () => {
  const tokens = themeTokens(read('theme.css'));
  const mapped = [...read('daisyui-theme.css').matchAll(/theme\((--[\w-]+)\)/g)].map((m) => m[1]);
  assert.ok(mapped.length > 0, 'daisyui-theme.css maps no token');
  assert.deepEqual(
    mapped.filter((name) => !tokens.has(name)),
    [],
  );
});

test('every token the base styles and classes read is defined in theme.css', () => {
  const tokens = themeTokens(read('theme.css'));
  // daisyUI's own variables (`--btn-*`, `--border`, `--size`) are read and set by the button, not defined here.
  const daisy = /^--(btn-|border$|size$)/;
  for (const file of ['base.css', 'utilities.css']) {
    const read_ = [...read(file).matchAll(/var\((--[\w-]+)/g)].map((m) => m[1]);
    assert.deepEqual(
      [
        ...new Set(
          read_.filter(
            (name) => !tokens.has(name) && !daisy.test(name) && name !== '--font-script',
          ),
        ),
      ],
      [],
      `${file} reads tokens theme.css does not define`,
    );
  }
});
