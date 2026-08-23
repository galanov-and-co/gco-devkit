/**
 * UNIT — the fleet-vs-hosted Actions-cache contract of the two setup composites,
 * EVALUATED rather than string-matched.
 *
 * WHAT IS GUARDED. gco-infra gives every fleet runner its warm caches as host bind
 * mounts: the pnpm store at `/actions-runner/_work/.pnpm-store`, and the Playwright
 * browsers baked into the image at `PLAYWRIGHT_BROWSERS_PATH=/opt/ms-playwright`. An
 * Actions cache on a fleet route therefore duplicates something already on disk, and
 * charges the job's `timeout-minutes` for it: the pnpm post step was measured tarring
 * the 1.2-2.1 GiB store for 4m17s and still unfinished when the job was killed — which
 * GitHub reports as a CANCELLED job with every substantive step green.
 * devkit/rules/reusable-workflows.md §11 is the directive; this file is its gate.
 *
 * WHY EVALUATED RATHER THAN READ. The `setup-node-pnpm` half is a GitHub ternary, and
 * the failure mode is that someone writes it the OTHER way round:
 *
 *     runner.environment == 'github-hosted' && 'pnpm' || ''    <- correct
 *     runner.environment == 'self-hosted'  && ''     || 'pnpm' <- ALWAYS 'pnpm'
 *
 * The second reads more naturally and is completely inert: `''` is falsy in a GitHub
 * expression, so `&&` yields `''`, `||` falls through, and caching is never disabled on
 * anything. A test asserting the literal correct spelling would reject the bug, but it
 * would also reject every harmless rewrite, and — worse — it would teach the next reader
 * that the spelling is the point when the SEMANTICS are. So the expression is parsed and
 * EVALUATED under both runner environments, with GitHub's own truthiness. Any spelling
 * that resolves correctly passes; any spelling that resolves to caching-on for the fleet
 * fails, including the inverted one, which is asserted explicitly below.
 *
 * WHY `.unit.test.ts`. It reads only `DEVKIT_ROOT` — devkit's own composites, no
 * generated scaffold — so per the acceptance how-to it belongs under the DEFAULT config,
 * where it gates every PR, rather than in the acceptance tiers. Same argument as the
 * sibling `devkit-*.unit.test.ts` files. It imports the leaf `devkit-root` module, never
 * `harness/index.ts`, whose barrel installs process-signal handlers at import time.
 */

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { describe, expect, it } from 'vitest';
import { DEVKIT_ROOT } from '../harness/devkit-root.js';

const NODE_PNPM_YML = path.join(DEVKIT_ROOT, '.github/actions/setup-node-pnpm/action.yml');
const BROWSER_CACHE_YML = path.join(DEVKIT_ROOT, '.github/actions/setup-browser-cache/action.yml');

/** The two values GitHub's `runner.environment` can take. */
type Environment = 'github-hosted' | 'self-hosted';

interface Step {
  name?: string;
  uses?: string;
  if?: string;
  with?: Record<string, unknown>;
}

const stepsOf = async (file: string): Promise<Step[]> => {
  const action = parseYaml(await readFile(file, 'utf8')) as { runs?: { steps?: Step[] } };
  const steps = action.runs?.steps;
  if (!Array.isArray(steps) || steps.length === 0) {
    throw new Error(`no composite steps parsed from ${path.basename(path.dirname(file))}/action.yml`);
  }
  return steps;
};

/**
 * Evaluate the `<comparison> && <literal> || <literal>` shape under one runner
 * environment, with GitHub's truthiness: the empty string is FALSY, `&&` yields its
 * right operand when the left is truthy (else the left), `||` yields its left operand
 * when truthy (else the right).
 *
 * REFUSES anything it does not fully understand. A shape this cannot parse is not
 * silently treated as correct — that would be the vacuous pass this whole suite exists
 * to prevent — it throws, and the caller's test goes red asking for the gate to be
 * taught the new shape.
 */
const evaluateTernary = (expression: string, environment: Environment): string => {
  const shape =
    /^runner\.environment\s*(==|!=)\s*'([^']*)'\s*&&\s*'([^']*)'\s*\|\|\s*'([^']*)'$/.exec(
      expression.trim(),
    );
  if (shape === null) {
    throw new Error(
      `cannot evaluate ${JSON.stringify(expression)}: this gate understands only ` +
        `"runner.environment <==|!=> '<env>' && '<a>' || '<b>'". Teach it the new shape ` +
        `rather than deleting the assertion — an unparsed expression must never read as correct.`,
    );
  }
  const [, operator, comparand, whenTruthy, fallback] = shape as unknown as [
    string,
    '==' | '!=',
    string,
    string,
    string,
  ];

  const matches = environment === comparand;
  const comparison = operator === '==' ? matches : !matches;

  // `&&` — left falsy short-circuits to the left operand (`false`), which is falsy.
  const conjunction: string | false = comparison ? whenTruthy : false;
  // `||` — yields the left operand when truthy, else the right. `''` is falsy.
  return conjunction === false || conjunction === '' ? fallback : conjunction;
};

const cacheExpressionOf = (steps: Step[]): string => {
  const setupNode = steps.find((step) => (step.uses ?? '').startsWith('actions/setup-node@'));
  if (setupNode === undefined) throw new Error('no actions/setup-node step in setup-node-pnpm');

  // Bracketed: 'with' is a Record<string, unknown>, and tsconfig.base.json sets
  // noPropertyAccessFromIndexSignature.
  const cache = setupNode.with?.['cache'];
  if (typeof cache !== 'string') {
    throw new Error(`setup-node's 'cache:' is ${typeof cache}, expected a string expression`);
  }

  const interpolation = /^\$\{\{(.+)\}\}$/s.exec(cache.trim());
  if (interpolation === null) {
    throw new Error(
      `setup-node's 'cache:' is the literal ${JSON.stringify(cache)}. §11 requires it to be ` +
        `gated on runner.environment, not enabled unconditionally.`,
    );
  }
  return interpolation[1]!;
};

describe('setup-node-pnpm — the pnpm Actions cache is gated on the runner environment', () => {
  it('resolves to pnpm caching on a hosted runner and to none on the fleet', async () => {
    const expression = cacheExpressionOf(await stepsOf(NODE_PNPM_YML));

    expect(
      evaluateTernary(expression, 'github-hosted'),
      'a GitHub-hosted runner has no host-side pnpm store, so it must keep the Actions cache',
    ).toBe('pnpm');

    expect(
      evaluateTernary(expression, 'self-hosted'),
      'the fleet already holds the pnpm store as a host bind mount; an Actions cache there ' +
        'costs a 4-minute post-step tar against the job timeout and buys ~5 seconds',
    ).toBe('');
  });

  it('rejects the inverted spelling, which is falsy-short-circuited into a no-op', () => {
    // NOT a hypothetical. This is the shape a reader reaches for first, and it leaves
    // caching ON everywhere while looking like it turns it off. Asserting the evaluator
    // catches it is what makes the test above meaningful rather than a spelling check.
    const inverted = "runner.environment == 'self-hosted' && '' || 'pnpm'";

    expect(evaluateTernary(inverted, 'self-hosted')).toBe('pnpm');
    expect(evaluateTernary(inverted, 'github-hosted')).toBe('pnpm');
  });

  it('refuses an expression it cannot evaluate rather than passing it', () => {
    // The gate's own fail-closed property. Without this, a future rewrite into a shape
    // the regex misses would make the two assertions above vacuous.
    expect(() => evaluateTernary('runner.environment', 'self-hosted')).toThrow(
      /cannot evaluate/,
    );
  });
});

describe('setup-browser-cache — the Playwright Actions cache is gated on the runner environment', () => {
  it('carries a hosted-only condition on the cache step', async () => {
    const steps = await stepsOf(BROWSER_CACHE_YML);
    const cacheStep = steps.find((step) => (step.uses ?? '').startsWith('actions/cache@'));

    expect(cacheStep, 'no actions/cache step found in setup-browser-cache').toBeDefined();
    expect(
      cacheStep?.if,
      "the fleet's image bakes browsers at PLAYWRIGHT_BROWSERS_PATH=/opt/ms-playwright, so " +
        'caching ~/.cache/ms-playwright there saves and restores a path that is never written',
    ).toBe("runner.environment == 'github-hosted'");
  });

  it('leaves the browser install unconditional, so a skipped cache cannot skip the install', async () => {
    // The cache step is the composite's only `uses:`, so gating it removes the post step
    // entirely. That is only safe while the install below it runs regardless — an `if:`
    // added there later would leave fleet jobs with no browsers and no cache.
    const steps = await stepsOf(BROWSER_CACHE_YML);
    const install = steps.find((step) =>
      ((step as { run?: string }).run ?? '').includes('playwright install --with-deps'),
    );

    expect(install, 'no `playwright install --with-deps` step found').toBeDefined();
    expect(install?.if, 'the browser install must stay unconditional').toBeUndefined();
  });
});
