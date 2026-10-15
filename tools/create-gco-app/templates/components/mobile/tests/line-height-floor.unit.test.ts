/**
 * No tight spacing (PD-253): no text is set below a line height of 1.5, in any
 * script. iOS cuts what a glyph sets above the cap height when a line is set
 * tighter than its face, and which text that is depends on the glyph, not on
 * the script: Devanagari and Thai marks, and the acute of a capital "É" alike.
 * Text with no line height of its own keeps its face's.
 *
 * No simulator, and no model of Tailwind's input: the test runs the compile
 * Uniwind runs (`compileTailwind` in `uniwind/dist/metro/transformer.cjs`),
 * Tailwind's `compile` of `src/global.css` over an oxide scan of everything
 * under `src/`, and judges every `line-height` and `--tw-leading` a class or
 * theme rule declares. Comments and test files under `src/` are scanned too,
 * and `@source not` cannot take them out: Uniwind adds its own `**` source
 * after the stylesheet's. Test data names a tight class only as a string the
 * scan cannot read, such as `['leading', 'none'].join('-')`. A `var()` is followed to every value its variable takes
 * in any rule, so a token declared twice is judged on each. A value fails
 * unless it is a unitless number, or `calc(a / b)`, from 1.5 up to but not
 * including 6: Uniwind reads a unitless 6 or more as points.
 *
 * A `lineHeight` style in a component is not compiled here; the
 * `no-restricted-syntax` rule in `eslint.config.mjs` refuses it.
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const LINE_HEIGHT_FLOOR = 1.5;
const ROOT = path.resolve(__dirname, '..');
const CSS_PATH = path.join(ROOT, 'src', 'global.css');

interface TailwindNode {
  compile: (
    css: string,
    options: { base: string; onDependency: () => void },
  ) => Promise<{
    sources: { base: string; pattern: string; negated: boolean }[];
    build(candidates: string[]): string;
  }>;
}
interface TailwindOxide {
  Scanner: new (options: { sources: { base: string; pattern: string; negated: boolean }[] }) => {
    scan(): string[];
  };
}

/** Tailwind's packages as Uniwind itself resolves them. */
function fromUniwind<T>(name: string): T {
  const uniwind = createRequire(path.join(ROOT, 'package.json')).resolve('uniwind/package.json');
  return createRequire(uniwind)(name) as T;
}

/** The CSS Uniwind compiles for the app, comments removed. */
async function compiled(): Promise<string> {
  const { compile } = fromUniwind<TailwindNode>('@tailwindcss/node');
  const { Scanner } = fromUniwind<TailwindOxide>('@tailwindcss/oxide');
  const base = path.dirname(CSS_PATH);
  const compiler = await compile(readFileSync(CSS_PATH, 'utf-8'), {
    base,
    onDependency: () => undefined,
  });
  const scanner = new Scanner({
    sources: [...compiler.sources, { negated: false, pattern: '**/*', base }],
  });
  return compiler.build(scanner.scan()).replace(/\/\*[\s\S]*?\*\//g, '');
}

/** Each `line-height` and `--tw-leading` declaration of a class or theme rule. */
function declarations(css: string): { selector: string; property: string; value: string }[] {
  const found: { selector: string; property: string; value: string }[] = [];
  for (const [, selector = '', body = ''] of css.matchAll(/([^{};]+)\{([^{}]*)\}/g)) {
    // Preflight's element rules aside: Uniwind styles by class.
    if (!/\.|:root|:host/.test(selector)) continue;
    for (const declaration of body.split(';')) {
      const match = /^\s*(line-height|--tw-leading)\s*:\s*([\s\S]+?)\s*$/.exec(declaration);
      if (match) found.push({ selector: selector.trim(), property: match[1]!, value: match[2]! });
    }
  }
  return found;
}

/** Every value each custom property takes, in any rule. */
function variables(css: string): Map<string, string[]> {
  const found = new Map<string, string[]>();
  for (const [, name = '', value = ''] of css.matchAll(/(--[\w-]+)\s*:\s*([^;{}]+)/g)) {
    found.set(name, [...(found.get(name) ?? []), value.trim()]);
  }
  return found;
}

/**
 * Every value a declaration can end at. `--tw-leading` is judged where it is
 * declared, so through it only the fallback counts; a variable no rule sets,
 * with no fallback, sets nothing and leaves the face's own.
 */
function endValues(value: string, vars: Map<string, string[]>, seen = new Set<string>()): string[] {
  const reference = /^var\(\s*(--[\w-]+)\s*(?:,\s*([\s\S]+))?\)$/.exec(value);
  if (!reference) return [value];
  const [, name = '', fallback] = reference;
  const own = name === '--tw-leading' ? undefined : vars.get(name);
  if (seen.has(name)) return [value];
  if (own) return own.flatMap((next) => endValues(next, vars, new Set([...seen, name])));
  return fallback === undefined ? [] : endValues(fallback.trim(), vars, seen);
}

/** A unitless line height from the floor up to, not including, 6. */
function clears(value: string): boolean {
  const ratio = /^calc\(\s*(\d*\.?\d+)\s*\/\s*(\d*\.?\d+)\s*\)$/.exec(value);
  const read = ratio
    ? Number(ratio[1]) / Number(ratio[2])
    : /^\d*\.?\d+$/.test(value)
      ? Number(value)
      : Number.NaN;
  return read >= LINE_HEIGHT_FLOOR && read < 6;
}

describe('no line height below 1.5 (PD-253)', () => {
  let css: string;
  beforeAll(async () => {
    css = await compiled();
  });

  it("judges Uniwind's compile: the Button's text-xs and text-sm resolve to 1.5", () => {
    const vars = variables(css);
    const lineHeights = (selector: string): string[] =>
      declarations(css)
        .filter((entry) => entry.selector === selector && entry.property === 'line-height')
        .flatMap((entry) => endValues(entry.value, vars));
    expect(lineHeights('.text-xs')).toEqual(['1.5']);
    expect(lineHeights('.text-sm')).toEqual(['1.5']);
  });

  it('sets no line height below 1.5, nor one it cannot judge', () => {
    const vars = variables(css);
    const refused = declarations(css).flatMap(({ selector, property, value }) =>
      endValues(value, vars)
        .filter((end) => !clears(end))
        .map((end) => `${selector} { ${property}: ${value} } -> ${end}`),
    );
    expect(refused).toEqual([]);
  });
});
