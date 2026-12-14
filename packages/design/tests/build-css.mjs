/**
 * Builds a consumer stylesheet the way an app's build does: Tailwind compiles it, resolving the package's files and
 * daisyUI, scans the sources its `@source` lines name, and minifies it with Lightning CSS.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const PACKAGE = fileURLToPath(new URL('..', import.meta.url));
const TAILWIND = join(PACKAGE, 'node_modules', '.bin', 'tailwindcss');

/** The minified stylesheet built from `input`, a path relative to the package, written to `output` when given. */
export function buildCss(input, output) {
  const dir = output === undefined ? mkdtempSync(join(tmpdir(), 'design-css-')) : undefined;
  const out = output ?? join(dir, 'out.css');
  try {
    execFileSync(TAILWIND, ['--input', input, '--output', out, '--minify'], {
      cwd: PACKAGE,
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    return readFileSync(out, 'utf8');
  } finally {
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
}

/** Transfer bytes, as the page-weight budgets count a stylesheet: gzip at level 9. */
export function gzipBytes(css) {
  return gzipSync(css, { level: 9 }).length;
}

/**
 * `css` without daisyUI's own rules: every `@layer daisyui…` block is cut out, braces balanced. daisyUI defines `.btn`
 * and `.btn-primary` too, so a class found in what is left is the package's own rule.
 */
function withoutDaisyui(css) {
  let out = '';
  let at = 0;
  for (let start = css.indexOf('@layer daisyui', at); start !== -1; start = css.indexOf('@layer daisyui', at)) {
    const open = css.indexOf('{', start);
    const semicolon = css.indexOf(';', start);
    out += css.slice(at, start);
    // A layer-order statement (`@layer daisyui.l1;`) has no block.
    if (open === -1 || (semicolon !== -1 && semicolon < open)) {
      at = semicolon + 1;
      continue;
    }
    let depth = 0;
    let end = open;
    for (; end < css.length; end += 1) {
      if (css[end] === '{') depth += 1;
      else if (css[end] === '}' && --depth === 0) break;
    }
    at = end + 1;
  }
  return out + css.slice(at);
}

/**
 * Whether `css` holds a rule of the package's own whose selector starts with the class `name`, as itself and not as a
 * prefix of a longer one. daisyUI's rules for the same name do not count, nor does a selector that only ends with it,
 * such as `.btn-primary.btn`.
 */
export function hasClass(css, name) {
  return new RegExp(`(?:^|[{},;])\\.${name}(?![\\w-])`).test(withoutDaisyui(css));
}

/** The class names `src/utilities.css` defines with `@utility`. */
export function utilityNames() {
  const css = readFileSync(join(PACKAGE, 'src', 'utilities.css'), 'utf8');
  return [...css.matchAll(/^@utility ([\w-]+) \{/gm)].map((m) => m[1]);
}

export { PACKAGE };
