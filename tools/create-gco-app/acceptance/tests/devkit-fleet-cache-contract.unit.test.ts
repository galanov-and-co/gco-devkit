/**
 * UNIT — the fleet-vs-hosted Actions-cache contract of every composite and every fleet-route job,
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
 * EVERY FLEET JOB, NOT ONLY THE COMPOSITES. A triggered workflow's own job can enable a cache
 * as easily as a composite can: `devkit-ci.yml` carried `cache: pnpm` on Build & Test and on the
 * expo-doctor canary, and an ungated `actions/cache` for ffmpeg-static, all on the Medium route
 * (PD-71). So every job in `.github/workflows/*.yml` whose `runs-on` is one of §10's three fleet
 * expressions is evaluated under `self-hosted`: setup-node's `cache:` with the same ternary
 * evaluator, and each `actions/cache` step's `if:` with a comparison evaluator that refuses what it
 * cannot parse in the same way. A hosted job (literal `ubuntu-latest`) keeps its cache.
 * `actions/setup-go`'s boolean `cache` input is ON BY DEFAULT, so an absent input counts as caching
 * on; an expression is evaluated under both environments and must be on when hosted, off on the
 * fleet (PD-73). The directory holds the `gco-*` reusables as well as the triggered workflows, and
 * §11 binds both. The fleet jobs read must be exactly the local entries of DA-12's fleet-route map,
 * so a job the gate stops reading goes red here.
 *
 * EVERY COMPOSITE. A composite under `.github/actions/**` has no `runs-on`: it runs wherever it is
 * called, so each of its steps is checked as if on the fleet, with the same evaluators.
 *
 * THE SHAPES. Besides the three above, a step is checked for:
 *   - `pnpm/action-setup`'s boolean `cache` input, off by default;
 *   - setup-node's `package-manager-cache`, on by default but caching only for a project whose
 *     package.json names npm. Every GCO project uses pnpm (portfolio tech-stack rules), so an
 *     absent input is not flagged; one set on for the fleet is;
 *   - `docker/build-push-action`'s `cache-from` / `cache-to` of `type=gha`, unless the step's
 *     `if:` is a runner-environment condition that is false on the fleet.
 *
 * WHY `.unit.test.ts`. It reads only `DEVKIT_ROOT` — devkit's own composites, no
 * generated scaffold — so per the acceptance how-to it belongs under the DEFAULT config,
 * where it gates every PR, rather than in the acceptance tiers. Same argument as the
 * sibling `devkit-*.unit.test.ts` files. It imports the leaf `devkit-root` module, never
 * `harness/index.ts`, whose barrel installs process-signal handlers at import time.
 */

import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { describe, expect, it } from 'vitest';
import { DEVKIT_ROOT } from '../harness/devkit-root.js';
import { FLEET_ROUTE_CONTRACT } from '../harness/fleet-route-contract.js';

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

/** §10's three fleet-route expressions, as `runs-on` spells them. */
const FLEET_ROUTES = new Set([
  "${{ vars.GCO_RUNNER_LIGHT || 'ubuntu-latest' }}",
  "${{ vars.GCO_RUNNER_GENERAL || 'ubuntu-latest' }}",
  "${{ vars.GCO_RUNNER_MEDIUM || 'ubuntu-latest' }}",
]);

/** The body of a `${{ … }}` interpolation, or the text itself where an `if:` omits the braces. */
const expressionBody = (text: string): string => /^\$\{\{(.+)\}\}$/s.exec(text.trim())?.[1]?.trim() ?? text.trim();

/**
 * Evaluate `runner.environment <==|!=> '<env>'` under one runner environment. Like
 * `evaluateTernary`, it REFUSES any other shape rather than reading it as correct.
 */
const evaluateCondition = (expression: string, environment: Environment): boolean => {
  const shape = /^runner\.environment\s*(==|!=)\s*'([^']*)'$/.exec(expressionBody(expression));
  if (shape === null) {
    throw new Error(
      `cannot evaluate ${JSON.stringify(expression)}: this gate understands only ` +
        `"runner.environment <==|!=> '<env>'". Teach it the new shape rather than deleting the ` +
        `assertion — an unparsed expression must never read as correct.`,
    );
  }
  const matches = environment === shape[2];
  return shape[1] === '==' ? matches : !matches;
};

interface Job {
  'runs-on'?: unknown;
  steps?: Step[];
}

/**
 * What a boolean action input resolves to under one environment: `fallback` when absent. The actions
 * read these with `getBooleanInput`, so a literal must be one of the YAML 1.2 core booleans, and an
 * expression is evaluated with `evaluateCondition`.
 */
const booleanInput = (name: string, value: unknown, fallback: boolean, environment: Environment): boolean => {
  if (value === undefined) return fallback;
  if (typeof value === 'boolean') return value;
  if (typeof value !== 'string') {
    throw new Error(`${name} is ${JSON.stringify(value)}, which is not a boolean the action accepts`);
  }
  const text = value.trim();
  if (text.startsWith('${{')) return evaluateCondition(text, environment);
  if (/^(true|True|TRUE)$/.test(text)) return true;
  if (/^(false|False|FALSE)$/.test(text)) return false;
  throw new Error(`${name} is ${JSON.stringify(value)}, which is not a boolean the action accepts`);
};

/** A string input's value under one environment: a `${{ … }}` ternary is evaluated, a literal is itself. */
const stringInput = (value: unknown, environment: Environment): string => {
  if (value === undefined) return '';
  if (typeof value !== 'string') return JSON.stringify(value);
  return value.trim().startsWith('${{') ? evaluateTernary(expressionBody(value), environment) : value;
};

/** Whether a step's `if:` is a runner-environment condition that is false on the fleet. Any other `if:` gates nothing. */
const skippedOnFleet = (step: Step): boolean => {
  if (step.if === undefined) return false;
  try {
    return !evaluateCondition(step.if, 'self-hosted');
  } catch {
    return false;
  }
};

/** The §11 problems in one step that runs on the fleet, each prefixed with `where`. */
const stepProblems = (where: string, step: Step): string[] => {
  const uses = step.uses ?? '';
  const input = (name: string): unknown => step.with?.[name];
  const problems: string[] = [];
  try {
    if (uses.startsWith('actions/setup-node@')) {
      const resolved = stringInput(input('cache'), 'self-hosted');
      if (resolved !== '') problems.push(`${where}: setup-node's cache resolves to "${resolved}" on the fleet`);
      if (input('package-manager-cache') !== undefined && booleanInput("setup-node's package-manager-cache", input('package-manager-cache'), true, 'self-hosted')) {
        problems.push(`${where}: setup-node's package-manager-cache ${JSON.stringify(input('package-manager-cache'))} is on on the fleet`);
      }
    } else if (uses.startsWith('actions/cache')) {
      if (step.if === undefined) problems.push(`${where}: actions/cache has no if:, so it runs on the fleet`);
      else if (evaluateCondition(step.if, 'self-hosted')) {
        problems.push(`${where}: actions/cache's if: ${JSON.stringify(step.if)} is true on the fleet`);
      }
    } else if (uses.startsWith('actions/setup-go@')) {
      const cache = input('cache');
      if (booleanInput("setup-go's cache", cache, true, 'self-hosted')) {
        problems.push(
          `${where}: setup-go's cache ${cache === undefined ? 'is absent, so on by default,' : `${JSON.stringify(cache)} is`} on on the fleet`,
        );
      } else if (!booleanInput("setup-go's cache", cache, true, 'github-hosted')) {
        problems.push(`${where}: setup-go's cache ${JSON.stringify(cache)} is off on a hosted runner too; §11 keeps it there`);
      }
    } else if (uses.startsWith('pnpm/action-setup@')) {
      if (booleanInput("pnpm/action-setup's cache", input('cache'), false, 'self-hosted')) {
        problems.push(`${where}: pnpm/action-setup's cache ${JSON.stringify(input('cache'))} is on on the fleet`);
      }
    } else if (uses.startsWith('docker/build-push-action@') && !skippedOnFleet(step)) {
      for (const name of ['cache-from', 'cache-to']) {
        if (/\btype=gha\b/.test(stringInput(input(name), 'self-hosted'))) {
          problems.push(`${where}: docker/build-push-action's ${name} uses the GitHub Actions cache (type=gha) on the fleet`);
        }
      }
    }
  } catch (error) {
    problems.push(`${where}: ${(error as Error).message}`);
  }
  return problems;
};

/** The problems §11's bullets find in one workflow's fleet jobs, each naming file, job and step; and the jobs it read. */
const fleetCacheProblems = (file: string, text: string): { problems: string[]; fleetJobs: string[] } => {
  const workflow = parseYaml(text) as { jobs?: Record<string, Job> };
  const problems: string[] = [];
  const fleetJobs: string[] = [];
  for (const [id, job] of Object.entries(workflow.jobs ?? {})) {
    const runsOn = job['runs-on'];
    if (typeof runsOn !== 'string' || !FLEET_ROUTES.has(runsOn.trim())) continue;
    fleetJobs.push(`${file}#${id}`);
    for (const [index, step] of (job.steps ?? []).entries()) {
      problems.push(...stepProblems(`${file}#${id} step "${step.name ?? step.uses ?? `#${index}`}"`, step));
    }
  }
  return { problems, fleetJobs };
};

/** The problems in one composite action: every step, as if on the fleet, since a composite runs wherever it is called. */
const compositeCacheProblems = (name: string, text: string): string[] => {
  const action = parseYaml(text) as { runs?: { using?: string; steps?: Step[] } };
  if (action.runs?.using !== 'composite') return [];
  return (action.runs.steps ?? []).flatMap((step, index) =>
    stepProblems(`${name} step "${step.name ?? step.uses ?? `#${index}`}"`, step),
  );
};

const WORKFLOWS_DIR = path.join(DEVKIT_ROOT, '.github/workflows');
const ACTIONS_DIR = path.join(DEVKIT_ROOT, '.github/actions');

describe("every fleet-route job's own caches are off on the fleet (§11)", () => {
  it('finds no Actions cache a fleet job would restore or save', async () => {
    const files = (await readdir(WORKFLOWS_DIR)).filter((name) => /\.ya?ml$/.test(name)).sort();
    const problems: string[] = [];
    const fleetJobs: string[] = [];
    for (const file of files) {
      const found = fleetCacheProblems(file, await readFile(path.join(WORKFLOWS_DIR, file), 'utf8'));
      problems.push(...found.problems);
      fleetJobs.push(...found.fleetJobs);
    }
    // Not vacuous: the jobs read are exactly DA-12's local fleet jobs (another repository's are keyed by
    // path), so the jobs PD-71 and PD-73 fixed are among them and the hosted engines job is not.
    const localFleet = [...FLEET_ROUTE_CONTRACT.keys()].filter((job) => !job.includes('/')).sort();
    expect(localFleet).toEqual(
      expect.arrayContaining(['devkit-ci.yml#ci', 'gco-go-ci.yml#quality', 'gco-openapi-ci.yml#manifest-gate']),
    );
    expect(fleetJobs.sort()).toEqual(localFleet);
    expect(problems, problems.join('\n')).toEqual([]);
  });

  it('finds no Actions cache in any composite action', async () => {
    const names = (await readdir(ACTIONS_DIR, { recursive: true }))
      .filter((file) => /(^|\/)action\.ya?ml$/.test(file))
      .sort();
    const problems: string[] = [];
    let composites = 0;
    for (const name of names) {
      const text = await readFile(path.join(ACTIONS_DIR, name), 'utf8');
      if ((parseYaml(text) as { runs?: { using?: string } }).runs?.using === 'composite') composites += 1;
      problems.push(...compositeCacheProblems(name, text));
    }
    // Not vacuous: every composite is read, including the two with a gated cache.
    expect(names).toEqual(expect.arrayContaining(['setup-node-pnpm/action.yml', 'setup-browser-cache/action.yml']));
    expect(composites).toBe(names.length);
    expect(problems, problems.join('\n')).toEqual([]);
  });

  it('catches each kind of fleet cache, and leaves a hosted job and a gated step alone', () => {
    const fixture = [
      'jobs:',
      '  fleet:',
      "    runs-on: ${{ vars.GCO_RUNNER_MEDIUM || 'ubuntu-latest' }}",
      '    steps:',
      '      - name: node',
      '        uses: actions/setup-node@v6',
      '        with: { cache: pnpm }',
      '      - name: node gated',
      '        uses: actions/setup-node@v6',
      "        with: { cache: \"${{ runner.environment == 'github-hosted' && 'pnpm' || '' }}\" }",
      '      - name: node inverted',
      '        uses: actions/setup-node@v6',
      "        with: { cache: \"${{ runner.environment == 'self-hosted' && '' || 'pnpm' }}\" }",
      '      - name: blob',
      '        uses: actions/cache@v6',
      '        with: { path: x, key: y }',
      '      - name: blob gated',
      "        if: runner.environment == 'github-hosted'",
      '        uses: actions/cache@v6',
      '      - name: blob unparsed',
      "        if: ${{ runner.environment == 'github-hosted' || github.event_name == 'push' }}",
      '        uses: actions/cache@v6',
      '      - name: go default',
      '        uses: actions/setup-go@v7',
      '        with: { go-version-file: go.mod }',
      '      - name: go literal',
      '        uses: actions/setup-go@v7',
      '        with: { cache: true }',
      '      - name: go gated',
      '        uses: actions/setup-go@v7',
      "        with: { cache: \"${{ runner.environment == 'github-hosted' }}\" }",
      '      - name: go inverted',
      '        uses: actions/setup-go@v7',
      "        with: { cache: \"${{ runner.environment != 'github-hosted' }}\" }",
      '      - name: go off everywhere',
      '        uses: actions/setup-go@v7',
      '        with: { cache: false }',
      '      - name: pnpm default',
      '        uses: pnpm/action-setup@v6',
      '      - name: pnpm on',
      '        uses: pnpm/action-setup@v6',
      '        with: { cache: true }',
      '      - name: pnpm gated',
      '        uses: pnpm/action-setup@v6',
      "        with: { cache: \"${{ runner.environment == 'github-hosted' }}\" }",
      '      - name: node package-manager-cache default',
      '        uses: actions/setup-node@v6',
      '      - name: node package-manager-cache on',
      '        uses: actions/setup-node@v6',
      "        with: { package-manager-cache: true }",
      '      - name: node package-manager-cache off',
      '        uses: actions/setup-node@v6',
      "        with: { package-manager-cache: false }",
      '      - name: docker gha',
      '        uses: docker/build-push-action@v7',
      "        with: { cache-from: type=gha, cache-to: 'type=gha,mode=max' }",
      '      - name: docker gha gated',
      "        if: runner.environment == 'github-hosted'",
      '        uses: docker/build-push-action@v7',
      "        with: { cache-from: type=gha, cache-to: 'type=gha,mode=max' }",
      '      - name: docker registry cache',
      '        uses: docker/build-push-action@v7',
      "        with: { cache-from: 'type=registry,ref=x' }",
      '      - name: docker other if',
      '        if: inputs.push',
      '        uses: docker/build-push-action@v7',
      "        with: { cache-to: type=gha }",
      '  hosted:',
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - uses: actions/setup-node@v6',
      '        with: { cache: pnpm }',
      '      - uses: actions/setup-go@v7',
    ].join('\n');
    const { problems, fleetJobs } = fleetCacheProblems('fixture.yml', fixture);
    expect(fleetJobs).toEqual(['fixture.yml#fleet']);
    expect(problems.map((problem) => problem.replace(/:.*$/s, ''))).toEqual([
      'fixture.yml#fleet step "node"',
      'fixture.yml#fleet step "node inverted"',
      'fixture.yml#fleet step "blob"',
      'fixture.yml#fleet step "blob unparsed"',
      'fixture.yml#fleet step "go default"',
      'fixture.yml#fleet step "go literal"',
      'fixture.yml#fleet step "go inverted"',
      'fixture.yml#fleet step "go off everywhere"',
      'fixture.yml#fleet step "pnpm on"',
      'fixture.yml#fleet step "node package-manager-cache on"',
      'fixture.yml#fleet step "docker gha"',
      'fixture.yml#fleet step "docker gha"',
      'fixture.yml#fleet step "docker other if"',
    ]);
    expect(problems.filter((problem) => problem.includes('"docker gha"')).map((problem) => /cache-(from|to)/.exec(problem)?.[0])).toEqual([
      'cache-from',
      'cache-to',
    ]);
    expect(problems.find((problem) => problem.includes('go default'))).toMatch(/absent, so on by default/);
    expect(problems.find((problem) => problem.includes('go off everywhere'))).toMatch(/off on a hosted runner/);
    expect(problems.find((problem) => problem.includes('blob unparsed'))).toMatch(/cannot evaluate/);
  });

  it('checks every step of a composite as if on the fleet, and skips a non-composite action', () => {
    const composite = [
      'runs:',
      '  using: composite',
      '  steps:',
      '    - name: node',
      '      uses: actions/setup-node@v6',
      '      with: { cache: pnpm }',
      '    - name: node gated',
      '      uses: actions/setup-node@v6',
      "      with: { cache: \"${{ runner.environment == 'github-hosted' && 'pnpm' || '' }}\" }",
      '    - name: go default',
      '      uses: actions/setup-go@v7',
    ].join('\n');
    expect(compositeCacheProblems('fixture/action.yml', composite).map((problem) => problem.replace(/:.*$/s, ''))).toEqual([
      'fixture/action.yml step "node"',
      'fixture/action.yml step "go default"',
    ]);
    expect(compositeCacheProblems('node/action.yml', "runs:\n  using: node24\n  main: index.js\n")).toEqual([]);
  });
});
