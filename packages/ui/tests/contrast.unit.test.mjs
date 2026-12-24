/**
 * The contrast floor: every text colour the default theme sets on a ground it sets, measured as WCAG 2 contrast from
 * the hex values in `src/theme.css`. A pair under 4.5:1 is allowed only for large text (24 px, or 19 px at 700 or
 * more), and the lowest ratio is the floor the README records.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';

import { themeTokens } from '../scripts/generate-tokens.mjs';
import { PACKAGE } from './build-css.mjs';

const tokens = themeTokens(readFileSync(join(PACKAGE, 'src', 'theme.css'), 'utf8'));
const daisy = readFileSync(join(PACKAGE, 'src', 'daisyui-theme.css'), 'utf8');

/** The hex value of a colour token, `--color-<name>`. */
function hex(name) {
  const value = tokens.get(`--color-${name}`);
  assert.match(value ?? '', /^#[0-9a-f]{6}$/i, `--color-${name} is not a six-digit hex colour`);
  return value;
}

/** WCAG 2 relative luminance of a `#rrggbb` colour. */
function luminance(value) {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = Number.parseInt(value.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG 2 contrast ratio of two `#rrggbb` colours, rounded down to two decimals as a floor is stated. */
function ratio(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return Math.floor(((hi + 0.05) / (lo + 0.05)) * 100) / 100;
}

/** The token a daisyUI theme colour maps, `--color-<role>: theme(--color-<token>)`. */
function daisyToken(role) {
  const match = new RegExp(`--color-${role}:\\s*theme\\(--color-([\\w-]+)\\)`).exec(daisy);
  assert.ok(match, `daisyui-theme.css maps no token to --color-${role}`);
  return match[1];
}

/** Text on ground, each a token name, and whether only large text uses the pair. */
const PAIRS = [
  { text: 'ink', ground: 'stone', use: 'body text', large: false },
  { text: 'ink', ground: 'pebble', use: 'text on a Pebble surface', large: false },
  { text: 'clay', ground: 'stone', use: 'a hint', large: false },
  { text: 'stone', ground: 'ink', use: "a hovered button's label", large: false },
  {
    text: 'paper',
    ground: 'persimmon',
    use: "the primary button's label, 20 px at 800",
    large: true,
  },
];

// Every daisyUI colour with its content colour, as the theme maps them.
const DAISY_ROLES = [
  'primary',
  'secondary',
  'accent',
  'neutral',
  'info',
  'success',
  'warning',
  'error',
];
for (const role of DAISY_ROLES) {
  PAIRS.push({
    text: daisyToken(`${role}-content`),
    ground: daisyToken(role),
    use: `daisyUI ${role}`,
    large: role === 'primary' || role === 'accent',
  });
}
for (const ground of ['base-100', 'base-200', 'base-300']) {
  PAIRS.push({
    text: daisyToken('base-content'),
    ground: daisyToken(ground),
    use: `daisyUI ${ground}`,
    large: false,
  });
}

const measured = PAIRS.map((pair) => ({ ...pair, ratio: ratio(hex(pair.text), hex(pair.ground)) }));
const floor = Math.min(...measured.map((pair) => pair.ratio));

describe('every text pair of the default theme', () => {
  for (const pair of measured) {
    test(`${pair.text} on ${pair.ground} (${pair.use}): ${pair.ratio}:1`, () => {
      assert.ok(
        pair.ratio >= (pair.large ? 3 : 4.5),
        `${pair.ratio}:1 is under the WCAG AA minimum for its use`,
      );
    });
  }
});

test('the README records the floor the theme meets', () => {
  const readme = readFileSync(join(PACKAGE, 'README.md'), 'utf8');
  assert.ok(
    readme.includes(`${floor.toFixed(2)}:1`),
    `README.md does not state the ${floor.toFixed(2)}:1 floor`,
  );
});
