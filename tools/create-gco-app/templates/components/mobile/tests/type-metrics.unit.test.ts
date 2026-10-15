/**
 * No tight spacing (PD-253): no text is set below a line height of 1.5, in any
 * script. iOS cuts what a glyph sets above the cap height when a line is set
 * tighter than its face, and which text that is depends on the glyph, not on
 * the script: Devanagari and Thai marks, and the acute of a capital "É" alike.
 * Text with no line height of its own keeps its face's.
 *
 * No simulator: the test reads every source a line height can come from under
 * `src/` and refuses:
 *
 * - a `--leading-*` token below 1.5 in `src/global.css`, and a leading class
 *   below 1.5 (Tailwind's default scale, `leading-none` included, or a token)
 *   named anywhere under `src/`;
 * - a `--text-*--line-height` below 1.5, and a text size the source uses whose
 *   line height is below 1.5;
 * - a line height it cannot judge: an absolute `leading-<n>` or `leading-[…]`, a
 *   `text-<size>/<leading>` modifier, a `lineHeight` style.
 *
 * Every value the test cannot read as a unitless number fails, so the test
 * never passes a line height it did not judge.
 */
import { LINE_HEIGHT_FLOOR } from '@galanov-and-co/i18n/registry';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'src');

function withoutComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

const globalCss = withoutComments(readFileSync(path.join(SRC, 'global.css'), 'utf-8'));
// Found beside the package's manifest: jest maps every `.css` request to a stub
// (jest.base.config.cjs), `tailwindcss/theme.css` included.
const tailwindTheme = withoutComments(
  readFileSync(
    path.join(path.dirname(require.resolve('tailwindcss/package.json')), 'theme.css'),
    'utf-8',
  ),
);

/** Every `--<prefix><name>: <value>;` of a stylesheet, as name → value. */
function tokens(css: string, prefix: string): Map<string, string> {
  const found = new Map<string, string>();
  for (const match of css.matchAll(new RegExp(`--${prefix}([\\w-]+)\\s*:\\s*([^;]+);`, 'g'))) {
    found.set(match[1]!, match[2]!.trim());
  }
  return found;
}

/** A namespace `src/global.css` resets with `--<namespace>-*: initial` (or `--*: initial`). */
function resets(namespace: string): boolean {
  return new RegExp(`--(${namespace}-)?\\*\\s*:\\s*initial`).test(globalCss);
}

/** A theme namespace's tokens: Tailwind's defaults unless reset, as `src/global.css` overrides them. */
function themeTokens(prefix: string, namespace: string): Map<string, string> {
  const defaults = resets(namespace) ? new Map<string, string>() : tokens(tailwindTheme, prefix);
  return new Map([...defaults, ...tokens(globalCss, prefix)]);
}

/** A unitless line height: a number or `calc(a / b)`; anything else is not judged, and fails. */
function unitless(value: string): number | undefined {
  const plain = /^(\d*\.?\d+)$/.exec(value);
  if (plain) return Number(plain[1]);
  const ratio = /^calc\(\s*(\d*\.?\d+)\s*\/\s*(\d*\.?\d+)\s*\)$/.exec(value);
  if (ratio) return Number(ratio[1]) / Number(ratio[2]);
  return undefined;
}

/** Every `.ts`/`.tsx`/`.css` source file under `src`. */
function sources(dir = SRC): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return sources(full);
    return /\.(tsx?|css)$/.test(name) && !name.endsWith('.d.ts') ? [full] : [];
  });
}

/** Whether `source` names `utility` as a class: a whole word, after any variants or `!`. */
function names(source: string, utility: string): boolean {
  const escaped = utility.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?<![\\w-])(?:[\\w-]+:)*!?${escaped}(?![\\w-])`).test(source);
}

/** Leading classes and their line height: Tailwind's static `leading-none` and every `--leading-*` token. */
const leading = new Map<string, string>([
  ['leading-none', '1'],
  ...[...themeTokens('leading-', 'leading')].map(
    ([name, value]) => [`leading-${name}`, value] as [string, string],
  ),
]);

/** Text sizes, each with the line height its `--text-<size>--line-height` companion sets, if any. */
const textTokens = themeTokens('text-', 'text');
const textSizes = new Map(
  [...textTokens.keys()]
    .filter((name) => !name.includes('--'))
    .map((name) => [name, textTokens.get(`${name}--line-height`)] as const),
);

const files = sources().map((file) => {
  const source = readFileSync(file, 'utf-8');
  return {
    file: path.relative(ROOT, file),
    source: file.endsWith('.css') ? withoutComments(source) : source,
  };
});

/** Whether a line height is below the floor; one the test cannot judge counts as below. */
function belowFloor(value: string): boolean {
  return (unitless(value) ?? 0) < LINE_HEIGHT_FLOOR;
}

describe('no line height below 1.5 (PD-253)', () => {
  it('reads the sources it judges', () => {
    expect(leading.get('leading-normal')).toBe('1.5');
    expect(textSizes.has('title')).toBe(true);
    expect(textSizes.get('base')).toBe('calc(1.5 / 1)');
    expect(files.map(({ file }) => file)).toContain(path.join('src', 'app', 'index.tsx'));
    expect(files.map(({ file }) => file)).toContain(path.join('src', 'global.css'));
  });

  it('reads every leading token as a unitless number', () => {
    const unjudged = [...leading].filter(([, value]) => unitless(value) === undefined);
    expect(unjudged).toEqual([]);
  });

  it('declares no --leading-* token below 1.5 in src/global.css', () => {
    const low = [...tokens(globalCss, 'leading-')]
      .filter(([, value]) => belowFloor(value))
      .map(([name, value]) => `leading-${name}: ${value}`);
    expect(low).toEqual([]);
  });

  it('names no leading class below 1.5 anywhere under src/', () => {
    const tight = [...leading].filter(([, value]) => belowFloor(value)).map(([name]) => name);
    expect(tight).toEqual(
      expect.arrayContaining(['leading-none', 'leading-tight', 'leading-snug']),
    );
    const named = files.flatMap(({ file, source }) =>
      tight.filter((name) => names(source, name)).map((name) => `${file}: ${name}`),
    );
    expect(named).toEqual([]);
  });

  it('declares no --text-*--line-height below 1.5 in src/global.css', () => {
    const low = [...tokens(globalCss, 'text-')]
      .filter(([name]) => name.endsWith('--line-height'))
      .filter(([, value]) => belowFloor(value));
    expect(low).toEqual([]);
  });

  it('uses no text size whose line height is below 1.5', () => {
    const low = files.flatMap(({ file, source }) =>
      [...textSizes]
        .filter(([size, lineHeight]) => {
          if (lineHeight === undefined || !names(source, `text-${size}`)) return false;
          return belowFloor(lineHeight);
        })
        .map(([size, lineHeight]) => `${file}: text-${size} (${lineHeight ?? ''})`),
    );
    expect(low).toEqual([]);
  });

  it('sets no line height it cannot judge: absolute leading, a size/leading modifier, a lineHeight style', () => {
    const sizes = [...textSizes.keys()].join('|');
    const unjudged = files.flatMap(({ file, source }) =>
      [
        ...(source.match(/(?<![\w-])(?:[\w-]+:)*!?leading-(?:\d[\w.]*|px|\[[^\]]*\])/g) ?? []),
        ...(source.match(new RegExp(`(?<![\\w-])text-(?:${sizes})/[\\w.[\\]]+`, 'g')) ?? []),
        ...(source.match(/\blineHeight\s*:/g) ?? []),
      ].map((found) => `${file}: ${found}`),
    );
    expect(unjudged).toEqual([]);
  });
});
