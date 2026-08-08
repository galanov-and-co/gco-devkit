/**
 * WHICH of a frontend's scripts read the BUILD OUTPUT — derived, never listed.
 *
 * Two gates need this set and neither may keep it by hand:
 *
 *  - `src/create.integration.test.ts` asserts every dist-reading step of
 *    `quality:local` runs AFTER `pnpm build`.
 *  - `acceptance/tests/devkit-pseudo-ci-guards.unit.test.ts` asserts every
 *    dist-reading step of the reusable workflow's `lint_checks` job runs AFTER
 *    the `Download dist artifact` step and after every step that lints the tree.
 *
 * Both were written as hand-maintained arrays and both fell behind the moment a
 * third dist reader arrived — a list maintained by attention is the defect class
 * this plan hit in every phase. So the membership is a RULE with a denominator:
 * a step is a dist consumer when the module its script executes contains a
 * `dist` PATH LITERAL.
 *
 * ## The rule's scope, stated rather than implied
 *
 * It reads the module a script names directly, and only that module. A script
 * that learned the path from an imported helper instead of writing it would not
 * be detected — no consumer does that today, and both callers assert a non-empty
 * result, so the rule going blind fails rather than quietly returning nothing.
 *
 * Literals are collected by a scanner that skips comments rather than by a
 * regex over the raw text. That is not fastidiousness: `scripts/frontend-mode.ts`
 * and `scripts/i18n/pseudo-catalog-cli.ts` both discuss `dist/` at length in
 * prose and read it never, and `pseudo-catalog-cli.ts` runs BEFORE the build —
 * so a text match would report the ordering assertion as broken on a correct
 * chain.
 */

/** `'dist'`, `'./dist'`, `'dist/en-XA'` — a literal naming the build output. */
const DIST_PATH = /^\.?\/?dist(\/|$)/u;

/**
 * Every string literal in a TypeScript module, comments skipped.
 *
 * Template literals are collected whole (their `${}` parts included as text),
 * which is harmless here: the question asked of the result is only whether some
 * literal names `dist`.
 */
export function stringLiterals(source: string): string[] {
  const found: string[] = [];
  let index = 0;
  while (index < source.length) {
    const character = source[index]!;
    const next = source[index + 1];

    if (character === '/' && next === '/') {
      while (index < source.length && source[index] !== '\n') index += 1;
      continue;
    }
    if (character === '/' && next === '*') {
      index += 2;
      while (index < source.length && !(source[index] === '*' && source[index + 1] === '/')) {
        index += 1;
      }
      index += 2;
      continue;
    }
    if (character === "'" || character === '"' || character === '`') {
      const quote = character;
      index += 1;
      let value = '';
      while (index < source.length && source[index] !== quote) {
        if (source[index] === '\\') {
          value += source[index + 1] ?? '';
          index += 2;
          continue;
        }
        value += source[index];
        index += 1;
      }
      index += 1;
      found.push(value);
      continue;
    }
    index += 1;
  }
  return found;
}

/** Does this module name the build output in a path literal? */
export function readsBuildOutput(source: string): boolean {
  return stringLiterals(source).some((literal) => DIST_PATH.test(literal.trim()));
}

/**
 * The module a `package.json` script executes, or `undefined` when the script is
 * not a module invocation (`paraglide-js compile`, `astro build`, a `&&` chain).
 *
 * Trailing arguments are allowed — `tsx scripts/i18n/pseudo-catalog-cli.ts
 * --check` is the same module as without them, and excluding it would drop the
 * clearest NON-consumer in the chain from the denominator.
 */
export function scriptModule(command: string): string | undefined {
  return /^(?:tsx|node)\s+(\S+\.[cm]?ts)(?:\s|$)/u.exec(command.trim())?.[1];
}

export interface DistConsumerScan {
  /** Script names whose module was resolved and read. */
  readonly examined: readonly string[];
  /** Of those, the ones whose module reads the build output. */
  readonly consumers: readonly string[];
}

/**
 * Partition `candidates` into the scripts that read the build output and the
 * ones that were examined at all.
 *
 * `readSource` returns `undefined` for a path that does not exist, so a caller
 * pointed at the wrong tree reports an empty `examined` — which both callers
 * assert against — rather than an empty `consumers`, which would look like a
 * clean result.
 */
export async function distConsumingScripts(
  scripts: Readonly<Record<string, string>>,
  candidates: readonly string[],
  readSource: (modulePath: string) => Promise<string | undefined>,
): Promise<DistConsumerScan> {
  const examined: string[] = [];
  const consumers: string[] = [];
  for (const name of candidates) {
    const command = scripts[name];
    if (command === undefined) continue;
    const modulePath = scriptModule(command);
    if (modulePath === undefined) continue;
    const source = await readSource(modulePath);
    if (source === undefined) continue;
    examined.push(name);
    if (readsBuildOutput(source)) consumers.push(name);
  }
  return { examined, consumers };
}
