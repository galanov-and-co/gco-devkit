/**
 * The heavy-CI gate (gco-portfolio#236): a heavy job of a `gco-*` reusable runs on a workflow_dispatch, in a public
 * caller repository, or where the caller's `vars.GCO_HEAVY_CI` is 'true'. Pinned by
 * `acceptance/tests/devkit-heavy-ci-gate.unit.test.ts`.
 *
 * `visibility == 'public'`, never `private == false`: GitHub compares `null == false` as true, so an event whose
 * `repository` is null would open a `private == false` gate. A null visibility never equals 'public'.
 */
export const HEAVY_CI_GATE =
  "github.event_name == 'workflow_dispatch' || github.event.repository.visibility == 'public' || vars.GCO_HEAVY_CI == 'true'";

export interface JobClasses {
  readonly heavy: readonly string[];
  readonly light: readonly string[];
  readonly ungated?: readonly string[];
}

/**
 * Every job of each `gco-*` reusable that runs, or once ran, heavy work, by class. A heavy job opens its `if:` with the
 * gate; a light job never does, and runs on every pull request. An ungated job opens a browser on every pull request that
 * is no draft, on purpose, because a layout mistake is cheapest before the merge: it never carries the gate. A job missing from its reusable's lists fails the
 * contract test, so a new job is classified when it is added.
 *
 * Heavy, as CI/CD Rules §13 classes it: E2E, VRT, Lighthouse, a browser, a container, an emulator, an image built only
 * as a test. Light: lint, format, typecheck, a plain build (a wrangler dry-run bundle, an Expo export for the
 * pseudo-locale scan, the built-output tests), i18n checks, unit and integration suites with no browser or container,
 * and size budgets read off that build.
 */
export const HEAVY_CI_JOBS: Readonly<Record<string, JobClasses>> = {
  'gco-website-ci.yml': {
    heavy: ['performance_checks', 'accessibility_tests', 'visual_regression_tests'],
    light: [
      'setup',
      'build_website',
      'unit_tests',
      'integration_tests',
      'lint_checks',
      'page_weight_budgets',
      'seo_validation',
      'deploy_dry_run',
    ],
  },
  'gco-workers-ci.yml': {
    heavy: [],
    light: ['build', 'unit-tests', 'integration-tests', 'lint', 'bundle-size'],
  },
  'gco-mobile-ci.yml': {
    heavy: [],
    light: ['lint', 'unit-tests', 'integration-tests'],
  },
  'gco-e2e-ci.yml': {
    heavy: ['e2e_tests', 'e2e_shards', 'e2e_report'],
    light: ['lint'],
  },
  'gco-mobile-e2e-android.yml': {
    heavy: ['android-e2e'],
    light: [],
  },
  'gco-go-ci.yml': {
    heavy: ['docker-build'],
    light: ['quality'],
  },
  'gco-ui-checks.yml': {
    heavy: [],
    light: [],
    ungated: ['checks', 'report'],
  },
};

/** `(<gate>) && (<condition>)`, the form a gated job with a condition of its own carries. */
export const behindHeavyCiGate = (condition: string): string => `(${HEAVY_CI_GATE}) && (${condition})`;

/** An `if:` without its `${{ }}` wrapper, trimmed. */
export function bareCondition(condition: string): string {
  const text = condition.trim();
  const wrapped = /^\$\{\{\s*([\s\S]*?)\s*\}\}$/.exec(text);
  return wrapped ? wrapped[1]! : text;
}

/**
 * The one parse of a gated `if:`. For the gate alone, `{ inner: undefined }`; for `(<gate>) && (<inner>)`, where the
 * parenthesis opened after `&&` closes only at the end, `{ inner }`; for anything else, `undefined`: the condition
 * does not open with the gate (`(<gate>) && (a) || (b)` is not gated).
 */
export function splitHeavyCiGate(condition: string): { inner: string | undefined } | undefined {
  const expr = bareCondition(condition);
  if (expr === HEAVY_CI_GATE) return { inner: undefined };
  const prefix = `(${HEAVY_CI_GATE}) && (`;
  if (!expr.startsWith(prefix) || !expr.endsWith(')')) return undefined;
  const inner = expr.slice(prefix.length, -1);
  let depth = 1;
  for (const char of inner) {
    depth += char === '(' ? 1 : char === ')' ? -1 : 0;
    if (depth === 0) return undefined;
  }
  return depth === 1 ? { inner } : undefined;
}
