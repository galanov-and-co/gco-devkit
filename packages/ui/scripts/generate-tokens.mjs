#!/usr/bin/env node
/**
 * Writes `src/tokens.css`, the tokens of `src/theme.css` as plain CSS variables on `:root`, for a page that does not
 * run Tailwind (mail, a static page). `theme.css` stays the one place a value is written; `tests/tokens.unit.test.mjs`
 * fails when the two differ. Node built-ins only.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const THEME = fileURLToPath(new URL('../src/theme.css', import.meta.url));
const TOKENS = fileURLToPath(new URL('../src/tokens.css', import.meta.url));

const HEADER = `/* Generated from theme.css by \`pnpm generate:tokens\`; edit theme.css, never this file. The design tokens as plain
   CSS variables, for a page that does not run Tailwind, such as mail. A Tailwind app imports theme.css instead. */
`;

/** The body of the `@theme { … }` block in `css`, comments and blank lines kept. */
export function themeBody(css) {
  const match = /@theme\s*\{\n([\s\S]*?)\n\}/.exec(css);
  if (match === null) throw new Error('theme.css holds no @theme block');
  return match[1];
}

/** The tokens file for the theme file's text. */
export function tokensCss(themeCss) {
  return `${HEADER}:root {\n${themeBody(themeCss)}\n}\n`;
}

/** Each `--name: value` declaration of `css`'s `@theme` block, in order. */
export function themeTokens(themeCss) {
  const tokens = new Map();
  for (const [, name, value] of themeBody(themeCss).matchAll(/^\s*(--[\w-]+):\s*([^;]+);/gm)) {
    tokens.set(name, value.trim());
  }
  return tokens;
}

export const paths = { THEME, TOKENS };

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  writeFileSync(TOKENS, tokensCss(readFileSync(THEME, 'utf8')));
}
