/**
 * No text is set below a line height of 1.5, in any script
 * (`portfolio/rules/i18n.md`). iOS cuts what a glyph sets above the cap
 * height when a line is set tighter than its face, and which text that is
 * depends on the glyph, not on the script: Devanagari and Thai marks, and
 * the acute of a capital "É" alike.
 * Text with no line height of its own keeps its face's.
 *
 * No simulator, and no model of Tailwind's input: the test runs what a Metro
 * build runs. Uniwind first writes its `uniwind.css` from the app's themes
 * (`generateArtifacts`, the step behind `uniwind generate-artifacts`), here into
 * a directory the test owns rather than the installed file. Then Tailwind's
 * `compile` of `src/global.css`, importing that artifact, over an oxide scan of
 * everything under `src/` (`compileTailwind` in
 * `uniwind/dist/metro/transformer.cjs`). The test judges every `line-height`
 * and `--tw-leading` a class or theme rule declares.
 *
 * A `var()` is followed to every value its variable takes in any rule or theme,
 * so a token declared twice, or once per theme, is judged on each value. The
 * artifact's `unset` for a per-theme token means "set per theme" and is not a
 * value. A value fails unless it is a unitless number, or `calc(a / b)`, from
 * 1.5 up to but not including 6: Uniwind reads a unitless 6 or more as points.
 * A self-check holds the path itself: the same scan must find a sentinel class
 * in a file of the test's own, and a sentinel build of `text-xs` and `text-sm`
 * must resolve each to 1.5. It also asserts the theme variants the artifact
 * always carries, an upgrade tripwire on Uniwind's artifact format; it does
 * not read `metro.config.js`.
 *
 * Comments and test files under `src/` are scanned too, and `@source not`
 * cannot take them out: Uniwind adds its own `**` source after the
 * stylesheet's. Test data names a tight class only as a string the scan cannot
 * read, such as `['leading', 'none'].join('-')`. A `lineHeight` style in a
 * component is not compiled here; the `no-restricted-syntax` rule in
 * `eslint.config.mjs` refuses it.
 *
 * Known limits: the test covers the routes a design pass takes, mainstream
 * routes only. Not judged here:
 * - an `@property` rule's `initial-value`, `--tw-leading`'s included;
 * - a line-height token changed at run time with `Uniwind.updateCSSVariables`;
 * - `leading-(--x)` with `--x` declared nowhere, which only run time can set;
 * - a `lineHeight` style in a `.js` or `.jsx` file under `src/`: the ESLint
 *   rule lints only the `.ts` and `.tsx` files there.
 *
 * A theme missing from `EXTRA_THEMES` fails at compile once `global.css`
 * declares its tokens.
 */
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

// `@tailwindcss/node` registers a module loader hook when it loads
// (`module.registerHooks`, else `module.register`). Jest's sandboxed `module`
// throws on both, since the hook would attach to the loader running Jest
// itself. The compile here never loads a stylesheet module through that hook,
// so the sandbox's `module` goes without the two and Tailwind skips the step.
jest.mock('module', () =>
  Object.fromEntries(
    Object.entries(jest.requireActual<Record<string, unknown>>('module')).filter(
      ([key]) => key !== 'register' && key !== 'registerHooks',
    ),
  ),
);

const LINE_HEIGHT_FLOOR = 1.5;
const ROOT = path.resolve(__dirname, '..');
const CSS_PATH = path.join(ROOT, 'src', 'global.css');
/** The `extraThemes` given to `withUniwindConfig` in `metro.config.js`; keep the two in step. */
const EXTRA_THEMES: string[] = [];

interface TailwindCompiler {
  sources: { base: string; pattern: string; negated: boolean }[];
  build(candidates: string[]): string;
}
interface TailwindNode {
  compile: (
    css: string,
    options: { base: string; onDependency: () => void },
  ) => Promise<TailwindCompiler>;
}
interface TailwindOxide {
  Scanner: new (options: { sources: { base: string; pattern: string; negated: boolean }[] }) => {
    scan(): string[];
  };
}
interface UniwindShared {
  UniwindBundlerConfig: {
    fromCliConfig: (config: { cssEntryFile: string; dtsFile: string; extraThemes: string[] }) => {
      generateArtifacts(cssArtifactPath: string): Promise<void>;
    };
  };
}

const UNIWIND = createRequire(path.join(ROOT, 'package.json')).resolve('uniwind/package.json');
/** A module as Uniwind itself resolves it. */
const fromUniwind = <T>(name: string): T => createRequire(UNIWIND)(name) as T;

/**
 * Uniwind's `uniwind.css` for the app's themes, as a Metro build writes it, in
 * a directory of the test's own. The CLI writes only the installed file, so
 * this calls the class it calls, from Uniwind's one shared CommonJS chunk.
 */
async function uniwindArtifact(dir: string): Promise<string> {
  const shared = path.join(path.dirname(UNIWIND), 'dist', 'shared');
  const chunks = readdirSync(shared).filter((name) => /^uniwind\.[\w-]+\.cjs$/.test(name));
  if (chunks.length !== 1)
    throw new Error(
      `expected one Uniwind shared chunk in ${shared}, found ${chunks.length === 0 ? 'none' : chunks.join(', ')}`,
    );
  const { UniwindBundlerConfig } = fromUniwind<Partial<UniwindShared>>(
    path.join(shared, chunks[0]!),
  );
  if (typeof UniwindBundlerConfig?.fromCliConfig !== 'function')
    throw new Error(
      `Uniwind's shared chunk ${chunks[0]!} has no UniwindBundlerConfig.fromCliConfig`,
    );
  const artifact = path.join(dir, 'uniwind.css');
  await UniwindBundlerConfig.fromCliConfig({
    cssEntryFile: CSS_PATH,
    dtsFile: path.join(dir, 'uniwind-types.d.ts'),
    extraThemes: EXTRA_THEMES,
  }).generateArtifacts(artifact);
  return artifact;
}

/** The candidates an oxide scan finds under `base`, with the stylesheet's own sources, as Uniwind scans. */
function scanned(sources: TailwindCompiler['sources'], base: string): string[] {
  const { Scanner } = fromUniwind<TailwindOxide>('@tailwindcss/oxide');
  return new Scanner({ sources: [...sources, { negated: false, pattern: '**/*', base }] }).scan();
}

/** Tailwind's compiler for `src/global.css`, importing the artifact, and the candidates a scan of `src/` finds. */
async function compiler(
  artifact: string,
): Promise<{ compiler: TailwindCompiler; candidates: string[] }> {
  const { compile } = fromUniwind<TailwindNode>('@tailwindcss/node');
  const css = readFileSync(CSS_PATH, 'utf-8');
  const imports = css.match(/@import ['"]uniwind['"];/g) ?? [];
  if (imports.length !== 1) throw new Error(`expected one \`@import 'uniwind';\` in ${CSS_PATH}`);
  const base = path.dirname(CSS_PATH);
  const built = await compile(css.replace(imports[0], `@import '${artifact}';`), {
    base,
    onDependency: () => undefined,
  });
  return { compiler: built, candidates: scanned(built.sources, base) };
}

/** Compiled CSS with its comments removed. */
const uncommented = (css: string): string => css.replace(/\/\*[\s\S]*?\*\//g, '');

/** Each `line-height` and `--tw-leading` declaration of a class or theme rule. */
function declarations(css: string): { selector: string; property: string; value: string }[] {
  const found: { selector: string; property: string; value: string }[] = [];
  for (const [, selector = '', body = ''] of css.matchAll(/([^{};]+)\{([^{}]*)\}/g)) {
    // Preflight's element rules aside: Uniwind styles by class.
    if (!/\.|:root|:host/.test(selector)) continue;
    for (const declaration of body.split(';')) {
      const match = /^\s*(line-height|--tw-leading)\s*:\s*([\s\S]+?)\s*$/.exec(declaration);
      // `leading-relaxed!` is judged on its value, not refused for the flag.
      const value = match?.[2]?.replace(/\s*!important$/, '');
      if (match && value) found.push({ selector: selector.trim(), property: match[1]!, value });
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
  // The artifact's `unset` stands for "set per theme"; the themes' values are in `vars` too.
  const own =
    name === '--tw-leading' ? undefined : vars.get(name)?.filter((next) => next !== 'unset');
  if (seen.has(name)) return [value];
  if (own?.length) return own.flatMap((next) => endValues(next, vars, new Set([...seen, name])));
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

/**
 * The setup's budget: it loads Uniwind, Tailwind's node compiler and oxide, and
 * compiles and scans `src/`. Under a parallel CI run that took past Jest's
 * 5-second hook default, which then tore the environment down under the setup.
 */
const COMPILE_TIMEOUT_MS = 60_000;

/** A class only the sentinel file under the test's directory names. */
const SENTINEL_CLASS = 'leading-[1.625]';

describe('no line height below 1.5, in any script', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'line-height-floor-'));
  let artifact: string;
  let css: string;
  let sentinel: string;
  let sentinelScan: string[];
  beforeAll(async () => {
    try {
      artifact = await uniwindArtifact(dir);
      const built = await compiler(artifact);
      css = uncommented(built.compiler.build(built.candidates));
      sentinel = uncommented(built.compiler.build(['text-xs', 'text-sm']));
      const probe = path.join(dir, 'probe');
      mkdirSync(probe);
      writeFileSync(path.join(probe, 'sentinel.tsx'), `<Text className="${SENTINEL_CLASS}" />\n`);
      sentinelScan = scanned(built.compiler.sources, probe);
    } catch (error) {
      const unknown =
        error instanceof Error ? /unknown variant: ([\w-]+)/.exec(error.message) : null;
      if (error instanceof Error && unknown)
        throw new Error(
          `${error.message}. If \`${unknown[1]}\` is a Uniwind theme, list it in EXTRA_THEMES in this test, as in extraThemes in metro.config.js.`,
        );
      throw error;
    }
  }, COMPILE_TIMEOUT_MS);
  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("judges Uniwind's compile: the scan, its theme variants, and text-xs and text-sm at 1.5", () => {
    expect(sentinelScan).toContain(SENTINEL_CLASS);
    // An upgrade tripwire on Uniwind's artifact format: the variants it always writes.
    const generated = readFileSync(artifact, 'utf-8');
    for (const theme of ['light', 'dark'])
      expect(generated).toContain(`@custom-variant ${theme} {`);
    for (const theme of EXTRA_THEMES) expect(generated).toContain(`@custom-variant ${theme} (`);
    const vars = variables(sentinel);
    const lineHeights = (selector: string): string[] =>
      declarations(sentinel)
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
