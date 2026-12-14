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

/** Whether `css` holds a rule whose selector names the class `name`, as itself and not as a prefix of a longer one. */
export function hasClass(css, name) {
  return new RegExp(`\\.${name}(?![\\w-])`).test(css);
}

/** The class names `src/utilities.css` defines with `@utility`. */
export function utilityNames() {
  const css = readFileSync(join(PACKAGE, 'src', 'utilities.css'), 'utf8');
  return [...css.matchAll(/^@utility ([\w-]+) \{/gm)].map((m) => m[1]);
}

export { PACKAGE };
