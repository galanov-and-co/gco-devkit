/**
 * The 1.5 line-height floor, fail-safe (PD-252): a line height below 1.5 only
 * on text in a script measured to clear it; every other script keeps its
 * face's own line height.
 *
 * No simulator: the test reads the sources a line height can come from and
 * holds three things.
 *
 * - The helper's tight classes are exactly the leading classes below 1.5, from
 *   Tailwind's default scale (its `theme.css`, plus the static `leading-none`)
 *   as `src/global.css` overrides it. A `--leading-*` token below 1.5 the helper
 *   does not drop fails here.
 * - No text size the source uses carries a line height below 1.5, and no
 *   `--text-*--line-height` in `src/global.css` is below it: a line height
 *   bundled into `text-*` cannot be dropped by any helper.
 * - No source file names a tight leading class without the helper, and none
 *   sets a line height the test cannot judge: an absolute `leading-*`, a
 *   `text-<size>/<leading>` modifier, a `lineHeight` style.
 *
 * Every value the test cannot read as a unitless number fails, so the test
 * never passes a line height it did not judge.
 */
import { LINE_HEIGHT_FLOOR, PSEUDO_LOCALES } from '@galanov-and-co/i18n/registry';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

import { TIGHT_LEADING_CLASSES, withScriptMetrics } from '@/utils/i18n/type-metrics';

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

/** Every `.ts`/`.tsx` source file under `src`. */
function sources(dir = SRC): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return sources(full);
    return /\.tsx?$/.test(name) && !name.endsWith('.d.ts') ? [full] : [];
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

const files = sources().map((file) => ({
  file: path.relative(ROOT, file),
  source: readFileSync(file, 'utf-8'),
}));

describe('line heights below 1.5 (PD-252)', () => {
  it('reads the sources it judges', () => {
    expect(leading.get('leading-normal')).toBe('1.5');
    expect(textSizes.has('title')).toBe(true);
    expect(textSizes.get('base')).toBe('calc(1.5 / 1)');
    expect(files.map(({ file }) => file)).toContain(path.join('src', 'app', 'index.tsx'));
  });

  it('reads every leading token as a unitless number', () => {
    const unjudged = [...leading].filter(([, value]) => unitless(value) === undefined);
    expect(unjudged).toEqual([]);
  });

  it('lists in the helper exactly the leading classes below 1.5', () => {
    const tight = [...leading]
      .filter(([, value]) => (unitless(value) ?? 0) < LINE_HEIGHT_FLOOR)
      .map(([name]) => name)
      .sort();
    expect([...TIGHT_LEADING_CLASSES].sort()).toEqual(tight);
  });

  it('declares no --text-*--line-height below 1.5 in src/global.css', () => {
    const low = [...tokens(globalCss, 'text-')]
      .filter(([name]) => name.endsWith('--line-height'))
      .filter(([, value]) => (unitless(value) ?? 0) < LINE_HEIGHT_FLOOR);
    expect(low).toEqual([]);
  });

  it('uses no text size whose line height is below 1.5', () => {
    const low = files.flatMap(({ file, source }) =>
      [...textSizes]
        .filter(([size, lineHeight]) => {
          if (lineHeight === undefined || !names(source, `text-${size}`)) return false;
          return (unitless(lineHeight) ?? 0) < LINE_HEIGHT_FLOOR;
        })
        .map(([size, lineHeight]) => `${file}: text-${size} (${lineHeight ?? ''})`),
    );
    expect(low).toEqual([]);
  });

  it('names no tight leading class in a file that does not use the helper', () => {
    const unguarded = files.flatMap(({ file, source }) => {
      if (/\bwithScriptMetrics\b/.test(source)) return [];
      return TIGHT_LEADING_CLASSES.filter((name) => names(source, name)).map(
        (name) => `${file}: ${name}`,
      );
    });
    expect(unguarded).toEqual([]);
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

describe('withScriptMetrics', () => {
  const display = 'text-title leading-tight ios:leading-none !leading-snug font-semibold';

  it('drops the tight leading classes, with their variants, for a tall script', () => {
    expect(withScriptMetrics(display, 'hi')).toBe('text-title font-semibold');
    expect(withScriptMetrics(display, 'th')).toBe('text-title font-semibold');
  });

  it('drops them for a tag the registry does not know: fail-safe', () => {
    expect(withScriptMetrics(display, 'xx')).toBe('text-title font-semibold');
  });

  it('keeps them for a script measured to clear them, a pseudo-locale’s included', () => {
    for (const locale of ['en', 'ru', 'ar', 'ja', 'ko', 'zh-Hans', 'zh-Hant']) {
      expect(withScriptMetrics(display, locale)).toBe(display);
    }
    for (const { code } of PSEUDO_LOCALES) expect(withScriptMetrics(display, code)).toBe(display);
  });

  it('takes a project’s own tight classes', () => {
    expect(withScriptMetrics('leading-display text-title', 'hi', ['leading-display'])).toBe(
      'text-title',
    );
  });

  it('changes nothing at the template’s defaults, in a tall script too', () => {
    const heading = 'self-stretch text-center text-title font-semibold text-foreground';
    expect(withScriptMetrics(heading, 'hi')).toBe(heading);
  });
});
