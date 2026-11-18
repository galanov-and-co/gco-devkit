/**
 * The acceptance selection map: which acceptance files a change can affect.
 *
 * Templates are read by path, so no import graph sees them, and every acceptance file imports `src/create.ts`
 * through the harness. The map is therefore data: each rule names a path prefix (`match`, relative to the
 * repository root, a trailing `/` for a directory), the files it selects (`select`: a list of acceptance file stems,
 * or `'all'`) and why (`reason`).
 *
 * A changed path takes the most specific rule that matches it, the one with the longest `match`, so a nested
 * directory's rule overrides its parent's. Before the rules, three kinds of path decide themselves:
 *
 * - an acceptance file (`acceptance/tests/*.acceptance.test.ts`) selects itself, and nothing when the change deletes it;
 * - a unit or contract test outside `templates/` and `acceptance/fixtures/` (`*.test.ts`) selects nothing: the default
 *   suite or the contract suite runs it;
 * - a path no rule matches selects everything.
 *
 * The selection never holds a file that is not on disk, so a file the change deletes is never selected.
 *
 * `scripts/acceptance-affected.ts` (`test:acceptance:affected`) runs the selection locally; devkit CI's planner
 * (`scripts/acceptance-changes.mjs`) calls `selectFiles` on the pull request's files and packs only what it selects.
 * `acceptance/tests/selection.unit.test.ts` keeps the map honest.
 *
 * A leaf module with no imports: the planner imports it under plain `node`, through Node's type stripping.
 */

export const PACKAGE = 'tools/create-gco-app';
const TESTS_DIR = 'acceptance/tests';

/** A rule of the map. */
export interface SelectionRule {
  /** A path prefix relative to the repository root; a directory ends with `/`. */
  readonly match: string;
  /** Acceptance file stems (`run-worker-checks`), or `'all'`. */
  readonly select: 'all' | readonly string[];
  readonly reason: string;
}

/** How one changed path selected: the rule or the built-in kind it matched, and what it added. */
export interface PathMatch {
  readonly path: string;
  /** The rule's `match`, or `undefined` for a built-in kind. */
  readonly match: string | undefined;
  readonly reason: string;
  /** `'all'`, or the files it selects, package-relative (`acceptance/tests/<stem>.acceptance.test.ts`). */
  readonly selects: 'all' | readonly string[];
}

/** The selection of one change. */
export interface Selection {
  /** True when some path selected everything. */
  readonly all: boolean;
  /** The selected files on disk, package-relative and sorted. */
  readonly files: readonly string[];
  readonly matches: readonly PathMatch[];
}

/** The package-relative path of an acceptance file stem. */
export function acceptanceFile(stem: string): string {
  return `${TESTS_DIR}/${stem}.acceptance.test.ts`;
}

const pkg = (rest: string): string => `${PACKAGE}/${rest}`;

/**
 * The structure tier. `acceptance-parity` runs every one of these on every pull request its path rule lets through,
 * whatever the selection holds; each family selects them so a local `test:acceptance:affected` runs them too.
 */
const STRUCTURE = [
  'structure-ci-born-compliance',
  'structure-ci-command-mapping',
  'structure-compose-config',
  'structure-dangling-refs',
  'structure-full-stack-structural',
  'structure-go-image-architecture',
  'structure-i18n-sync-scope',
  'structure-lefthook-globs',
  'structure-lint-scripts',
  'structure-mobile-structural',
  'structure-refused-scenarios',
  'structure-reusable-workflow-contract',
  'structure-secrets-env-guidance',
  'structure-semgrep-scan-paths',
  'structure-website-base',
  'structure-worker-openapi-validator',
  'structure-workspace-maturity-gate',
] as const;

/**
 * The files every family needs: each runs over every component type a scaffold carries. `run-ci-execution` runs
 * every CI step of the full-stack scaffold, the lefthook files every hook of it, `run-root-checks` the root checks
 * over the whole manifest, `run-e2e-checks` the live stack of every image, `run-i18n-pseudo-fill` the catalogs of
 * every component, and `run-scenario-matrix` the per-instance check matrix.
 */
const CROSS_CUTTING = [
  'build-install-and-typecheck-e2e',
  'run-ci-execution',
  'run-e2e-checks',
  'run-i18n-pseudo-fill',
  'run-lefthook-add',
  'run-lefthook-create',
  'run-root-checks',
  'run-scenario-matrix',
  ...STRUCTURE,
] as const;

const WORKER = [
  'build-install-and-typecheck-worker',
  'run-dev-image-start',
  'run-i18n-hy-e2e',
  'run-i18n-image-sync',
  'run-worker-checks',
  'run-worker-checks-openapi-contract',
] as const;

const WEBSITE = [
  'build-install-and-typecheck-website',
  'build-website-no-install-deploy',
  'run-dev-image-start',
  'run-frontend-mode-switch',
  'run-frontend-modes',
  'run-i18n-hy-e2e',
  'run-i18n-image-sync',
  'run-i18n-live-count-island',
  'run-i18n-ssr-format',
  'run-i18n-website-runtime',
  'run-website-checks',
  'run-website-visual',
] as const;

const GO = ['build-install-and-typecheck-go', 'run-go-checks'] as const;

const MOBILE = [
  'build-install-and-typecheck-mobile',
  'run-lefthook-mobile',
  'run-mobile-checks',
  'run-mobile-hermes-export',
] as const;

/** A worker binds its D1 databases, and its integration tests run against them. */
const D1 = ['build-install-and-typecheck-d1', ...WORKER] as const;

/** A Go service binds the one Postgres database; its migration image is one of the dev images. */
const POSTGRES = ['run-dev-image-start', 'run-postgres-database', ...GO] as const;

const family = (files: readonly string[]): readonly string[] => [...new Set([...files, ...CROSS_CUTTING])].sort();

/**
 * A component's or database's `package.json.eta`. pnpm resolves an unpinned peer across the whole workspace, so any
 * importer's dependencies can hand the mobile tree a second copy of a package: `run-mobile-checks` is the one file that
 * runs the mobile `deps:expo-catalog:check` gate over a workspace holding every importer
 * (`templates/components/mobile/tools/expo-catalog.mjs`).
 */
function manifestRule(name: string, dir: string, files: readonly string[]): SelectionRule {
  return {
    match: pkg(`templates/${dir}/package.json.eta`),
    select: family([...files, 'run-mobile-checks']),
    reason: `the ${name} manifest: its family, and the mobile catalog gate its dependencies reach through peer resolution`,
  };
}

/** The template family rules: a component's or database's directory, and its CI workflow templates. */
function familyRules(name: string, dirs: readonly string[], files: readonly string[]): SelectionRule[] {
  return dirs.map((dir) => ({
    match: pkg(`templates/${dir}/`),
    select: family(files),
    reason: `the ${name} family: its own files and the cross-cutting ones`,
  }));
}

export const SELECTION_RULES: readonly SelectionRule[] = [
  // Global paths: every scaffold reads them.
  { match: pkg('src/'), select: 'all', reason: 'the create/add engine and the manifest: every scaffold' },
  { match: pkg('dependencies/'), select: 'all', reason: 'the template catalog: every scaffold installs it' },
  { match: pkg('templates/root/'), select: 'all', reason: 'the root templates: every scaffold' },
  {
    match: pkg('templates/.github/workflows/common/'),
    select: 'all',
    reason: 'the CI workflow templates every scaffold gets',
  },
  { match: pkg('acceptance/harness/'), select: 'all', reason: 'the acceptance harness' },
  { match: pkg('acceptance/scenarios.ts'), select: 'all', reason: 'the scenarios every file builds' },
  { match: pkg('acceptance/global-setup.ts'), select: 'all', reason: 'the shared scaffolds every run builds' },
  { match: pkg('acceptance/selection.ts'), select: 'all', reason: 'the selection map itself' },
  { match: pkg('vitest.acceptance.config.ts'), select: 'all', reason: "the acceptance suite's vitest config" },
  {
    match: 'pnpm-lock.yaml',
    select: 'all',
    reason: "the root lockfile: the linked packages' production dependencies resolve from it (gco-devkit#1340)",
  },

  // Paths that select nothing of their own.
  {
    match: pkg('acceptance/inventory/'),
    select: [],
    reason: 'the parity records: acceptance-parity checks them, and the change they record does the selecting',
  },
  { match: pkg('acceptance/durations.json'), select: [], reason: "the packer's weights: no scaffold reads them" },
  { match: pkg('README.md'), select: [], reason: "the package's own README: no scaffold reads it" },
  {
    match: '.release-please-manifest.json',
    select: [],
    reason: "the release manifest: a release's changelog and package.json do the selecting",
  },

  // Template families.
  ...familyRules('worker', ['components/worker', '.github/workflows/worker'], WORKER),
  ...familyRules('website', ['components/website', '.github/workflows/website'], WEBSITE),
  ...familyRules('go', ['components/go', '.github/workflows/go'], GO),
  ...familyRules('mobile', ['components/mobile', '.github/workflows/mobile'], MOBILE),
  ...familyRules('d1', ['databases/d1', 'databases/d1-schema', '.github/workflows/d1'], D1),
  ...familyRules('postgres', ['databases/postgres', 'databases/postgres-schema', '.github/workflows/postgres'], POSTGRES),
  manifestRule('worker', 'components/worker', WORKER),
  manifestRule('website', 'components/website', WEBSITE),
  manifestRule('d1', 'databases/d1', D1),
  manifestRule('postgres', 'databases/postgres', POSTGRES),

  // Code shared by a set of acceptance files, and their fixtures.
  {
    match: pkg('acceptance/tests/build-install-and-typecheck.acceptance.shared.ts'),
    select: [
      'build-install-and-typecheck-d1',
      'build-install-and-typecheck-e2e',
      'build-install-and-typecheck-go',
      'build-install-and-typecheck-mobile',
      'build-install-and-typecheck-website',
      'build-install-and-typecheck-worker',
    ],
    reason: 'the install-and-typecheck checks every family file registers',
  },
  {
    match: pkg('acceptance/tests/run-lefthook.acceptance.shared.ts'),
    select: ['run-lefthook-add', 'run-lefthook-create', 'run-lefthook-mobile'],
    reason: 'the lefthook protocol the three lefthook files register',
  },
  { match: pkg('acceptance/fixtures/hy-e2e/'), select: ['run-i18n-hy-e2e'], reason: "run-i18n-hy-e2e's fixture" },
  {
    match: pkg('acceptance/fixtures/live-count-island/'),
    select: ['run-i18n-live-count-island'],
    reason: "run-i18n-live-count-island's fixture",
  },
  {
    match: pkg('acceptance/fixtures/ssr-format/'),
    select: ['run-i18n-ssr-format'],
    reason: "run-i18n-ssr-format's fixture",
  },
  {
    match: pkg('acceptance/fixtures/probe-island/'),
    select: ['run-website-checks', 'structure-lefthook-globs'],
    reason: 'the probe island the website checks and the lefthook globs copy in',
  },
  {
    match: pkg('acceptance/fixtures/latin-without-nnbsp/'),
    select: ['run-mobile-checks'],
    reason: "the font face run-mobile-checks' NNBSP negative writes into the app",
  },
  {
    match: pkg('acceptance/fixtures/expo-adoptable/'),
    select: [],
    reason: 'the expo-adoptable unit tests read it; no acceptance file does',
  },
  {
    match: pkg('acceptance/fixtures/ledger-firing/'),
    select: [],
    reason: 'the ledger-firing unit tests read it; no acceptance file does',
  },
  {
    match: pkg('scripts/sync-issues-scripts.ts'),
    select: ['build-issues-scripts'],
    reason: "the generator of the scaffold's issues:* block",
  },
];

/** True when `rule` matches `file`: the same path, or a path under the directory it names. */
function matches(match: string, file: string): boolean {
  return match.endsWith('/') ? file.startsWith(match) : file === match || file.startsWith(`${match}/`);
}

/** The built-in kind of a path, before the rules, or `undefined`. */
function builtIn(file: string): Omit<PathMatch, 'path'> | undefined {
  if (!file.startsWith(`${PACKAGE}/`)) return undefined;
  const rel = file.slice(PACKAGE.length + 1);
  if (rel.startsWith(`${TESTS_DIR}/`) && !rel.slice(TESTS_DIR.length + 1).includes('/') && rel.endsWith('.acceptance.test.ts')) {
    return { match: undefined, reason: 'an acceptance file selects itself', selects: [rel] };
  }
  if (
    rel.endsWith('.test.ts') &&
    !rel.endsWith('.acceptance.test.ts') &&
    !rel.startsWith('templates/') &&
    !rel.startsWith('acceptance/fixtures/')
  ) {
    return { match: undefined, reason: 'a unit or contract test: the default or contract suite runs it', selects: [] };
  }
  return undefined;
}

/** Throws when two rules share a `match`: the most specific rule would be ambiguous. */
function assertUniqueMatches(rules: readonly SelectionRule[]): void {
  const twice = duplicateMatches(rules);
  if (twice.length > 0) throw new Error(`selection rules share a match: ${twice.join(', ')}`);
}

/** The `match` values two or more rules share. */
export function duplicateMatches(rules: readonly SelectionRule[]): string[] {
  const seen = new Set<string>();
  const twice = new Set<string>();
  for (const rule of rules) {
    if (seen.has(rule.match)) twice.add(rule.match);
    seen.add(rule.match);
  }
  return [...twice].sort();
}

/** How one path selects, by the built-in kinds and then the most specific rule. */
export function matchPath(file: string, rules: readonly SelectionRule[] = SELECTION_RULES): PathMatch {
  const kind = builtIn(file);
  if (kind !== undefined) return { path: file, ...kind };
  let best: SelectionRule | undefined;
  for (const rule of rules) {
    if (matches(rule.match, file) && (best === undefined || rule.match.length > best.match.length)) best = rule;
  }
  if (best === undefined) return { path: file, match: undefined, reason: 'no rule matches: everything', selects: 'all' };
  return {
    path: file,
    match: best.match,
    reason: best.reason,
    selects: best.select === 'all' ? 'all' : best.select.map(acceptanceFile),
  };
}

/**
 * The acceptance files a change selects. `changed` holds repository-relative paths; `suite` the acceptance files on
 * disk, package-relative, so a deleted file is never selected and `'all'` means every file on disk.
 */
export function selectFiles(
  changed: readonly string[],
  { suite, rules = SELECTION_RULES }: { readonly suite: readonly string[]; readonly rules?: readonly SelectionRule[] },
): Selection {
  assertUniqueMatches(rules);
  const onDisk = new Set(suite);
  const matched = [...new Set(changed)].sort().map((file) => matchPath(file, rules));
  const all = matched.some((m) => m.selects === 'all');
  const picked = all ? suite : matched.flatMap((m) => (m.selects === 'all' ? [] : m.selects));
  return { all, files: [...new Set(picked)].filter((f) => onDisk.has(f)).sort(), matches: matched };
}

/**
 * Every way the map departs from the suite and the templates: a target that is not on disk, an acceptance file no rule
 * selects, a template or fixture directory no rule covers, a `RUN_ROWS` family with no `run-<family>-checks` file
 * selected, or two rules with one `match`. `templateDirs` are repository-relative directories under `templates/`, and
 * `fixtureDirs` those directly under `acceptance/fixtures/`, each ending `/`.
 */
export function ruleProblems({
  rules = SELECTION_RULES,
  suite,
  templateDirs,
  fixtureDirs = [],
  families,
}: {
  readonly rules?: readonly SelectionRule[];
  readonly suite: readonly string[];
  readonly templateDirs: readonly string[];
  readonly fixtureDirs?: readonly string[];
  readonly families: readonly string[];
}): string[] {
  const problems = duplicateMatches(rules).map((m) => `two rules match ${m}`);
  const targets = new Set(rules.flatMap((r) => (r.select === 'all' ? [] : r.select.map(acceptanceFile))));
  for (const target of [...targets].sort()) {
    if (!suite.includes(target)) problems.push(`a rule selects ${target}, which does not exist`);
  }
  for (const file of suite) {
    if (!targets.has(file)) problems.push(`no rule selects ${file}`);
  }
  for (const dir of templateDirs) {
    const covered = rules.some((r) => matches(r.match, dir) || r.match.startsWith(dir));
    if (!covered) problems.push(`no rule maps the template directory ${dir}`);
  }
  for (const dir of fixtureDirs) {
    if (!rules.some((r) => matches(r.match, dir))) problems.push(`no rule maps the fixture directory ${dir}`);
  }
  for (const name of families) {
    if (!targets.has(acceptanceFile(`run-${name}-checks`))) problems.push(`no rule selects RUN_ROWS.${name}'s run-${name}-checks`);
  }
  return problems;
}
