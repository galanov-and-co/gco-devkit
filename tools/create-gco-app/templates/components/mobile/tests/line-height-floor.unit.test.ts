/**
 * No tight spacing (PD-253): no text is set below a line height of 1.5, in any
 * script. iOS cuts what a glyph sets above the cap height when a line is set
 * tighter than its face, and which text that is depends on the glyph, not on
 * the script: Devanagari and Thai marks, and the acute of a capital "É" alike.
 * Text with no line height of its own keeps its face's.
 *
 * No simulator. A line height may come only from a `--leading-*` token or a
 * `--text-*--line-height` companion declared in a stylesheet under `src/`, or
 * from a leading class the test knows (Tailwind's `leading-none` and the
 * tokens). The test judges every one of those against 1.5, and fails anything
 * else that sets a line height:
 *
 * - a `line-height` declaration in a stylesheet under `src/`;
 * - a leading class it does not know: `leading-6`, `leading-[…]`, `leading-(…)`;
 * - a `text-<size>/<leading>` modifier, on a theme size or an arbitrary one;
 * - a `lineHeight` identifier anywhere under `src/`.
 *
 * It reads code, not prose or test data: comments are blanked, and a
 * `*.test.*` or `*.spec.*` file beside the source is not read. A bare
 * `'leading-'` prefix is not a class; Tailwind generates no class it cannot
 * find whole in the source, so a class built from it sets nothing.
 *
 * A value it cannot read as a unitless number below 6 fails too: Uniwind reads
 * a unitless line height of 6 or more as points, not as a multiple.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

const LINE_HEIGHT_FLOOR = 1.5;

const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'src');

function withoutComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

/** A script with its comments blanked; string and template literals kept, so a `//` inside one is not a comment. */
function withoutScriptComments(source: string): string {
  return source.replace(
    /("(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`)|\/\*[\s\S]*?\*\/|\/\/[^\n]*/g,
    (_comment, literal: string | undefined) => literal ?? '',
  );
}

/** Every `.ts`/`.tsx`/`.css` source file under `src`, tests and declarations aside. */
function sources(dir = SRC): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return sources(full);
    const judged = /\.(tsx?|css)$/.test(name) && !/\.(d|test|spec)\.[^.]+$/.test(name);
    return judged ? [full] : [];
  });
}

const files = sources().map((file) => {
  const source = readFileSync(file, 'utf-8');
  return {
    file: path.relative(ROOT, file),
    source: file.endsWith('.css') ? withoutComments(source) : withoutScriptComments(source),
  };
});

/** Every stylesheet under `src/`, as one: a token may be declared in any of them. */
const ownCss = files
  .filter(({ file }) => file.endsWith('.css'))
  .map(({ source }) => source)
  .join('\n');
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

/** A namespace the sources reset with `--<namespace>-*: initial` (or `--*: initial`). */
function resets(namespace: string): boolean {
  return new RegExp(`--(${namespace}-)?\\*\\s*:\\s*initial`).test(ownCss);
}

/** A theme namespace's tokens: Tailwind's defaults unless reset, as the sources override them. */
function themeTokens(prefix: string, namespace: string): Map<string, string> {
  const defaults = resets(namespace) ? new Map<string, string>() : tokens(tailwindTheme, prefix);
  return new Map([...defaults, ...tokens(ownCss, prefix)]);
}

/**
 * A unitless line height: a number or `calc(a / b)`, below 6. Anything else is
 * not judged, and fails; Uniwind reads 6 or more as points.
 */
function unitless(value: string): number | undefined {
  const plain = /^(\d*\.?\d+)$/.exec(value);
  const ratio = /^calc\(\s*(\d*\.?\d+)\s*\/\s*(\d*\.?\d+)\s*\)$/.exec(value);
  const read = plain ? Number(plain[1]) : ratio ? Number(ratio[1]) / Number(ratio[2]) : undefined;
  return read !== undefined && read < 6 ? read : undefined;
}

/** Whether a line height is below the floor; one the test cannot judge counts as below. */
function belowFloor(value: string): boolean {
  return (unitless(value) ?? 0) < LINE_HEIGHT_FLOOR;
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

/** Every `leading-…` class a source names, variants and `!` aside. */
function leadingClasses(source: string): string[] {
  return source.match(/(?<![\w-])leading-[^\s'"`{};,]+/g) ?? [];
}

describe('no line height below 1.5 (PD-253)', () => {
  it('reads the sources it judges', () => {
    expect(leading.get('leading-normal')).toBe('1.5');
    expect([...leading].filter(([, value]) => belowFloor(value)).map(([name]) => name)).toEqual(
      expect.arrayContaining(['leading-none', 'leading-tight', 'leading-snug']),
    );
    expect(textSizes.has('title')).toBe(true);
    expect(textSizes.get('base')).toBe('calc(1.5 / 1)');
    expect(files.map(({ file }) => file)).toContain(path.join('src', 'app', 'index.tsx'));
    expect(files.map(({ file }) => file)).toContain(path.join('src', 'global.css'));
  });

  it('reads every leading token as a unitless number', () => {
    const unjudged = [...leading].filter(([, value]) => unitless(value) === undefined);
    expect(unjudged).toEqual([]);
  });

  it('declares no --leading-* token below 1.5 under src/', () => {
    const low = [...tokens(ownCss, 'leading-')]
      .filter(([, value]) => belowFloor(value))
      .map(([name, value]) => `leading-${name}: ${value}`);
    expect(low).toEqual([]);
  });

  it('names no leading class but a known one at 1.5 or more', () => {
    const refused = files.flatMap(({ file, source }) =>
      leadingClasses(source)
        .filter((name) => {
          const value = leading.get(name);
          return value === undefined || belowFloor(value);
        })
        .map((name) => `${file}: ${name}`),
    );
    expect(refused).toEqual([]);
  });

  it('declares no --text-*--line-height below 1.5 under src/', () => {
    const low = [...tokens(ownCss, 'text-')]
      .filter(([name]) => name.endsWith('--line-height'))
      .filter(([, value]) => belowFloor(value))
      .map(([name, value]) => `text-${name}: ${value}`);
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

  it('sets no line height but by a token or a leading class', () => {
    // A size's `/<leading>` modifier; a named text class that is not a size is a
    // color, whose modifier is an opacity.
    const sizes = [...textSizes.keys()].join('|');
    const modifier = new RegExp(
      `(?<![\\w-])text-(?:(?:${sizes})|\\[[^\\]]*\\]|\\([^)]*\\))/[^\\s'"\`]+`,
      'g',
    );
    const refused = files.flatMap(({ file, source }) =>
      [
        ...(file.endsWith('.css') ? (source.match(/(?<![\w-])line-height\s*:[^;}]*/g) ?? []) : []),
        ...(source.match(modifier) ?? []),
        ...(source.match(/\blineHeight\b/g) ?? []),
      ].map((found) => `${file}: ${found}`),
    );
    expect(refused).toEqual([]);
  });
});
