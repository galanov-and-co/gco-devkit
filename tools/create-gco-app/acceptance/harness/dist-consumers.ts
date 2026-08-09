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
 * that learned the path from an imported helper instead of writing it is NOT
 * detected, and the callers' denominators do not close that hole: they assert
 * `consumers > 0`, `examined > consumers` and a floor of known readers, all of
 * which stay green while a fourth reader is silently dropped. What the
 * denominators catch is the rule going blind ENTIRELY — pointed at the wrong
 * tree, or matching nothing. A single missed reader is invisible here and is
 * caught only by the ordering failure it eventually causes.
 *
 * The same holds for a path a module builds by interpolation from the START:
 * a template literal is collected whole, so `` `dist/${locale}` `` matches and
 * `` `${root}/dist` `` does not. Both shapes are pinned in
 * `dist-consumers.unit.test.ts` as the behaviour it actually has, not the
 * behaviour it should have.
 *
 * Literals are collected by a scanner that skips comments rather than by a
 * regex over the raw text, and the reason is measured in this template rather
 * than assumed. The witness is `scripts/i18n/string-coverage-cli.ts`, a REAL
 * dist reader (`const DIST_DIR = 'dist'`) whose long leading docblock carries
 * quote characters in prose. Strip the comment handling and those quotes open
 * string runs that swallow source, `'dist'` among it: the module's collected
 * `dist` literals go `['dist']` → `[]` and a floor member of BOTH callers turns
 * into a non-consumer while every denominator they print stays healthy. That is
 * the dangerous direction, and `dist-consumers.unit.test.ts` executes it.
 *
 * The NON-consumer among the scripts `quality:local` hands to a module is
 * `scripts/i18n/pseudo-catalog-cli.ts`, and comment-skipping is NOT what keeps
 * it out: its single `dist` is the unquoted prose `distinct` in a comment, which
 * no quoted-run scanner collects either way, and `DIST_PATH` is anchored so
 * `distinct` could not match even if it were collected. It also runs BEFORE the
 * build, so a raw text match would report a correct chain as broken — which is
 * why the anchoring matters, not why the stripper does.
 * (`scripts/frontend-mode.ts` discusses `dist/` in prose and reads it never, but
 * no `package.json` script names it — `mode:static`/`mode:ssr` run
 * `switch-frontend-mode.ts` — so it is never passed to `readsBuildOutput` and
 * justifies nothing here.)
 */

/** `'dist'`, `'./dist'`, `'dist/en-XA'` — a literal naming the build output. */
const DIST_PATH = /^\.?\/?dist(\/|$)/u;

/**
 * Every string literal in a TypeScript module, comments skipped.
 *
 * A hand-rolled lexer with two limitations, pinned by its unit test rather than
 * left to be rediscovered:
 *
 *  - Template literals are collected whole, `${}` parts included as raw text.
 *    So a path interpolated at the front (`` `${root}/dist` ``) yields a literal
 *    that does not start with `dist` and is not recognised.
 *  - A regex literal containing a quote character (`/['"]/`) opens a string run,
 *    which then swallows source up to the next matching quote. No module in the
 *    template does that; a future one would lose literals silently.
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

/** `tsx scripts/x.ts`, `node scripts/x.mts` — with or without arguments. */
const MODULE_INVOCATION = /^(?:tsx|node)\s+(\S+\.[cm]?ts)(?:\s|$)/u;

/**
 * The module a `package.json` script executes, or `undefined` when the script is
 * not a module invocation (`paraglide-js compile`, `astro build`, a `&&` chain).
 *
 * Trailing arguments are allowed — `tsx scripts/i18n/pseudo-catalog-cli.ts
 * --check` is the same module as without them, and excluding it would drop the
 * clearest NON-consumer in the chain from the denominator.
 *
 * A leading wrapper that hands the real command over after `--` is stripped
 * ONCE, and only when the direct form did not match. That shape is in this very
 * template (`performance:psi` is `dotenv -- tsx
 * scripts/performance/pagespeed-insights.ts`); without the strip, a dist reader
 * written that way would vanish from `examined` AND from `consumers`, which is
 * indistinguishable from a script that reads nothing.
 *
 * Retried once rather than repeatedly, so `tsx x.ts -- something` still resolves
 * to `x.ts` via the direct match rather than being re-split.
 */
export function scriptModule(command: string): string | undefined {
  const trimmed = command.trim();
  const direct = MODULE_INVOCATION.exec(trimmed)?.[1];
  if (direct !== undefined) return direct;
  const delegated = /^\S+(?:\s+\S+)*?\s+--\s+(.+)$/u.exec(trimmed)?.[1];
  return delegated === undefined ? undefined : MODULE_INVOCATION.exec(delegated)?.[1];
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
