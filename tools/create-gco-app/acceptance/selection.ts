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
 * A rule may select `'output'`: the root templates select by what they emit (`selectFiles`'s `lists`). A rule may select
 * `'catalog'`: the scaffold catalog selects by the keys it changes (`selectFiles`'s `catalogs`).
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
  /**
   * Acceptance file stems (`run-worker-checks`), `'all'`, `'output'`: by the scaffold's emitted change, or `'catalog'`:
   * by the catalog keys the change moves.
   */
  readonly select: 'all' | 'output' | 'catalog' | readonly string[];
  readonly reason: string;
}

/** How one changed path selected: the rule or the built-in kind it matched, and what it added. */
export interface PathMatch {
  readonly path: string;
  /** The rule's `match`, or `undefined` for a built-in kind. */
  readonly match: string | undefined;
  readonly reason: string;
  /**
   * `'all'`, `'output'` (the selection's `output` decides), `'catalog'` (the selection's `catalog` decides), or the
   * files it selects, package-relative (`acceptance/tests/<stem>.acceptance.test.ts`).
   */
  readonly selects: 'all' | 'output' | 'catalog' | readonly string[];
}

/** An emitted path of the scaffold's change, and whether it is in `ROOT_LEAF_OUTPUTS`. */
export interface EmittedPath {
  readonly path: string;
  readonly leaf: boolean;
}

/** What the `'output'` paths selected, and why. */
export interface OutputSelection {
  readonly all: boolean;
  readonly reason: string;
  /** The emitted change; empty when the lists could not be read. */
  readonly emitted: readonly EmittedPath[];
}

/** The selection of one change. */
export interface Selection {
  /** True when some path selected everything. */
  readonly all: boolean;
  /** The selected files on disk, package-relative and sorted. */
  readonly files: readonly string[];
  readonly matches: readonly PathMatch[];
  /** Set when a changed path matched an `'output'` rule. */
  readonly output?: OutputSelection;
  /** Set when a changed path matched the `'catalog'` rule. */
  readonly catalog?: CatalogSelection;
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
  'structure-generated-bindings',
  'structure-go-image-architecture',
  'structure-host',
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
  'run-d1-schema-from-source',
  'run-dev-image-start',
  'run-durable-object-checks',
  'run-host-callers',
  'run-i18n-hy-e2e',
  'run-i18n-image-sync',
  'run-worker-checks',
  'run-worker-checks-openapi-contract',
] as const;

/**
 * A Durable Object host's rows: its typecheck and its caller's, its own build, lint, unit tests and negatives, a caller
 * on a clean checkout, the caller's image syncing the host's catalogs and its dev image holding the host.
 * `run-e2e-checks`, the dev-stack call, is cross-cutting; `structure-host` is in the structure tier.
 */
const HOST = [
  'build-install-and-typecheck-worker',
  'run-dev-image-start',
  'run-durable-object-checks',
  'run-host-callers',
  'run-i18n-image-sync',
] as const;

const WEBSITE = [
  'build-install-and-typecheck-website',
  'build-website-no-install-deploy',
  'build-website-ssr-release-deploy',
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

const UI_LIBRARY = [...WEBSITE, 'run-ui-library-checks'] as const;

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

/** The cross-cutting set, package-relative: what every family selects, and what a leaf-only emitted change selects. */
export const CROSS_CUTTING_FILES: readonly string[] = family([]).map(acceptanceFile).sort();

/**
 * The emitted root files only root tooling and agents read, every acceptance reader of each in the cross-cutting set.
 * Exact paths, never a directory: an emitted path not named here selects everything. An acceptance file outside the
 * cross-cutting set that starts reading one of these removes it here in the same change.
 */
export const ROOT_LEAF_OUTPUTS: readonly string[] = [
  '.ai/mcp/mcp.json',
  '.claude/settings.json',
  '.codex/config.toml',
  '.codex/hooks.json',
  '.gitleaks.toml',
  '.mcp.json',
  '.semgrepignore',
  'AGENTS.md',
  'CLAUDE.md',
  'README.md',
  'commitlint.config.js',
  'osv-scanner.toml',
  'renovate.json',
];

/** The committed scaffold list, repository-relative: each scenario's emitted files, one line per path. */
export const SCAFFOLD_LIST_PATH = pkg('acceptance/inventory/scaffold-list.json');

/** A parsed scaffold list: per scenario, `<path> <mode> <sha256>` or `<path> 120000 -> <target>` lines. */
export type ScaffoldList = Readonly<Record<string, readonly string[]>>;

/** The scaffold lists at the change's base and head. */
export interface ScaffoldLists {
  readonly base: ScaffoldList;
  readonly head: ScaffoldList;
}

/** The emitted path of a scaffold-list line: the text before its mode. Throws on a line of neither shape. */
function linePath(line: string): string {
  const found = /^(.+) 10(?:0644|0755) [0-9a-f]{64}$/.exec(line) ?? /^(.+?) 120000 -> .+$/.exec(line);
  if (found === null) throw new Error(`not a scaffold-list line: ${JSON.stringify(line)}`);
  return found[1]!;
}

/** The scaffold list in `text`; throws unless it is an object of scenarios, each a list of scaffold-list lines. */
export function parseScaffoldList(text: string): ScaffoldList {
  const list: unknown = JSON.parse(text);
  if (list === null || typeof list !== 'object' || Array.isArray(list)) throw new Error('not an object of scenarios');
  for (const [scenario, lines] of Object.entries(list)) {
    if (!Array.isArray(lines)) throw new Error(`scenario ${scenario} is not a list`);
    for (const line of lines) {
      if (typeof line !== 'string') throw new Error(`scenario ${scenario} holds a non-string line`);
      linePath(line);
    }
  }
  return list as ScaffoldList;
}

/**
 * The committed scaffold list `read` returns, parsed; `read` returns `undefined` when the list is absent at `where`
 * (`HEAD^1`, `the working tree`). Throws, naming `where`, when the list is absent, `read` fails (with its error), or the
 * text is not a scaffold list.
 */
export function readCommittedScaffoldList(where: string, read: () => string | undefined): ScaffoldList {
  let text: string | undefined;
  try {
    text = read();
  } catch (err) {
    // One line: git's error spans several, and the planner's log prints one reason per line.
    const cause = (err as Error).message.replace(/\s+/g, ' ').trim();
    throw new Error(`the scaffold list at ${where} could not be read (${cause})`);
  }
  if (text === undefined) throw new Error(`the scaffold list is missing at ${where}`);
  try {
    return parseScaffoldList(text);
  } catch (err) {
    throw new Error(`the scaffold list at ${where} cannot be parsed (${(err as Error).message})`);
  }
}

/** The sorted emitted paths whose line differs between `base` and `head` in any scenario, either list's alone included. */
export function emittedChanges(base: ScaffoldList, head: ScaffoldList): string[] {
  const paths = new Set<string>();
  for (const scenario of new Set([...Object.keys(base), ...Object.keys(head)])) {
    const before = new Set(base[scenario] ?? []);
    const after = new Set(head[scenario] ?? []);
    for (const line of before) if (!after.has(line)) paths.add(linePath(line));
    for (const line of after) if (!before.has(line)) paths.add(linePath(line));
  }
  return [...paths].sort();
}

/** What the `'output'` paths select: the cross-cutting set when every emitted path is a leaf, everything otherwise. */
function selectByOutput(lists: (() => ScaffoldLists) | undefined): OutputSelection {
  if (lists === undefined) return { all: true, reason: 'no scaffold lists were read: everything', emitted: [] };
  let read: ScaffoldLists;
  try {
    read = lists();
  } catch (err) {
    return { all: true, reason: `${(err as Error).message}: everything`, emitted: [] };
  }
  const emitted = emittedChanges(read.base, read.head).map((path) => ({ path, leaf: ROOT_LEAF_OUTPUTS.includes(path) }));
  if (emitted.length === 0) return { all: true, reason: 'the emitted change is empty: everything', emitted };
  if (emitted.every((e) => e.leaf)) {
    return { all: false, reason: 'every emitted path is a root file only root tooling and agents read: the cross-cutting set', emitted };
  }
  return { all: true, reason: 'an emitted path is not in ROOT_LEAF_OUTPUTS: everything', emitted };
}

/** The scaffold catalog, repository-relative: `pnpm-workspace.yaml`'s `catalog:` and `catalogs:`. */
export const CATALOG_PATH = pkg('dependencies/pnpm/pnpm-workspace.yaml');

/**
 * The catalog at the change's base and head (`undefined` where the file is missing), and the names of the devkit
 * packages the harness links into every build and run scaffold (`useLocalDeps`, `src/dev/devkit-packages.ts`).
 */
export interface CatalogTexts {
  readonly base: string | undefined;
  readonly head: string | undefined;
  readonly linked: readonly string[];
}

/** A changed catalog key: its catalog (`default` for `catalog:`), and whether it is a first-party pin the harness links. */
export interface CatalogKey {
  readonly catalog: string;
  readonly key: string;
  readonly linked: boolean;
}

/** What the catalog path selects, and why. */
export interface CatalogSelection {
  readonly all: boolean;
  readonly reason: string;
  /** The keys whose entry line differs, in file order; empty when the files could not be compared line by line. */
  readonly keys: readonly CatalogKey[];
}

/** A catalog entry line: its catalog, its key unquoted, its value as written, and whether it is a first-party pin. */
export interface CatalogEntry {
  readonly catalog: string;
  readonly key: string;
  readonly value: string;
  readonly pin: boolean;
}

/** An entry line `<indent><key>: <value>`: a key quoted or plain, and a value with no trailing space. */
const ENTRY = /^( +)('[^']*'|"[^"]*"|[^\s'"#][^:#]*?): (\S(?:.*\S)?)$/;
/** A first-party pin: a quoted `@galanov-and-co/<name>` key and an exact version, which YAML reads as that string. */
const PIN_KEY = /^(['"])@galanov-and-co\/[a-z0-9-]+\1$/;
const PIN_VALUE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
/** A named catalog's line under `catalogs:`. */
const NAMED_CATALOG = /^ {2}([A-Za-z0-9_-]+):$/;

/**
 * Each line's catalog entry, or `undefined` for any other line. An entry sits under `catalog:` at two spaces, or under
 * a named catalog of `catalogs:` at four; a line under any other top-level key is no entry.
 */
export function catalogEntries(text: string): (CatalogEntry | undefined)[] {
  let top: string | undefined;
  let named: string | undefined;
  return text.split('\n').map((line) => {
    if (/^[^\s#]/.test(line)) {
      top = /^([^\s:#]+):\s*$/.exec(line)?.[1];
      named = undefined;
      return undefined;
    }
    if (top === 'catalogs') {
      const name = NAMED_CATALOG.exec(line);
      if (name !== null) {
        named = name[1];
        return undefined;
      }
    }
    const found = ENTRY.exec(line);
    if (found === null) return undefined;
    const catalog = top === 'catalog' && found[1] === '  ' ? 'default' : top === 'catalogs' && found[1] === '    ' ? named : undefined;
    if (catalog === undefined) return undefined;
    const written = found[2]!;
    const key = /^['"]/.test(written) ? written.slice(1, -1) : written;
    return { catalog, key, value: found[3]!, pin: PIN_KEY.test(written) && PIN_VALUE.test(found[3]!) };
  });
}

/** The first-party pins in `text`, in file order. */
export function catalogPins(text: string): CatalogEntry[] {
  return catalogEntries(text).filter((entry): entry is CatalogEntry => entry?.pin === true);
}

/**
 * What a catalog change selects. Nothing of its own only when the files have the same number of lines and every line
 * that differs is, on both sides, a pin of the same first-party key in the same catalog, at another version, of a
 * package in `linked`. Anything else selects everything: a file missing at either side, a key added or removed, any
 * other key, or any other differing line.
 */
export function catalogChange({ base, head, linked }: CatalogTexts): CatalogSelection {
  if (base === undefined) return { all: true, reason: 'the catalog is missing at base: everything', keys: [] };
  if (head === undefined) return { all: true, reason: 'the catalog is missing at head: everything', keys: [] };
  const before = base.split('\n');
  const after = head.split('\n');
  if (before.length !== after.length) {
    return { all: true, reason: 'a line was added or removed, such as a key: everything', keys: [] };
  }
  const entriesBefore = catalogEntries(base);
  const entriesAfter = catalogEntries(head);
  const keys: CatalogKey[] = [];
  let other: string | undefined;
  for (let i = 0; i < before.length; i++) {
    if (before[i] === after[i]) continue;
    const was = entriesBefore[i];
    const is = entriesAfter[i];
    if (was === undefined || is?.catalog !== was.catalog || is.key !== was.key) {
      other ??= `line ${String(i + 1)} differs outside a catalog entry of one key: everything`;
      continue;
    }
    const firstParty = was.pin && is.pin && was.value !== is.value && linked.includes(was.key);
    keys.push({ catalog: was.catalog, key: was.key, linked: firstParty });
    if (!firstParty) other ??= `${was.key} is not a first-party pin of a package the harness links: everything`;
  }
  if (keys.length === 0 && other === undefined) return { all: true, reason: 'the catalog change is empty: everything', keys };
  if (other !== undefined) return { all: true, reason: other, keys };
  return { all: false, reason: 'every changed key is a first-party package the harness links: nothing of its own', keys };
}

/** What the `'catalog'` path selects: `catalogChange` over what `catalogs` reads; everything when it is absent or throws. */
function selectByCatalog(catalogs: (() => CatalogTexts) | undefined): CatalogSelection {
  if (catalogs === undefined) return { all: true, reason: 'no catalog was read: everything', keys: [] };
  try {
    return catalogChange(catalogs());
  } catch (err) {
    return { all: true, reason: `${(err as Error).message}: everything`, keys: [] };
  }
}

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
  { match: pkg('dependencies/'), select: 'all', reason: 'the template dependencies: every scaffold installs them' },
  {
    match: CATALOG_PATH,
    select: 'catalog',
    reason: 'the scaffold catalog: by the keys it changes, since the build and run tiers link the first-party packages',
  },
  { match: pkg('templates/root/'), select: 'output', reason: 'the root templates: by what they emit' },
  {
    match: pkg('templates/root/i18n/'),
    select: 'all',
    reason: 'the i18n catalogs: what a project receives varies with its i18n tier, and the scaffold list renders one',
  },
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
    match: pkg('scripts/lint-templates.ts'),
    select: [],
    reason: 'the template lint gate: Build setup runs it on every PR',
  },
  {
    match: 'osv-scanner.toml',
    select: [],
    reason: "devkit's own OSV ledger: devkit's OSV scan reads it, no scaffold does",
  },
  {
    match: '.release-please-manifest.json',
    select: [],
    reason: "the release manifest: a release's changelog and package.json do the selecting",
  },

  // Template families.
  ...familyRules('worker', ['components/worker', '.github/workflows/worker'], WORKER),
  {
    match: pkg('templates/bindings/d1/'),
    select: family(WORKER),
    reason: 'the d1 binding fragments: rendered into every worker that binds a D1 database',
  },
  {
    match: pkg('templates/bindings/d1/package-dev-dependency.json.eta'),
    select: family([...WORKER, 'run-mobile-checks']),
    reason: "the d1 binding's worker-manifest entry: as the worker manifest, and the mobile catalog gate",
  },
  {
    match: pkg('templates/components/worker/durable-object/'),
    select: family(HOST),
    reason: "the host layer: rendered into hosts alone, whose rows are the host's and its caller's",
  },
  {
    match: pkg('templates/components/worker/i18n/durable-object/'),
    select: family(HOST),
    reason: "the host's i18n layer: rendered into hosts with the i18n part alone",
  },
  {
    match: pkg('templates/bindings/durable-object/'),
    select: family(WORKER),
    reason: 'the durable-object binding fragments: rendered into every worker that binds a host class (host rows included)',
  },
  {
    match: pkg('templates/bindings/worker/'),
    select: family(WORKER),
    reason: 'the worker binding fragments: rendered into every worker that binds another worker as a service',
  },
  ...familyRules('website', ['components/website', '.github/workflows/website'], WEBSITE),
  ...familyRules('ui-library', ['components/ui-library', '.github/workflows/ui-library'], UI_LIBRARY),
  ...familyRules('go', ['components/go', '.github/workflows/go'], GO),
  ...familyRules('mobile', ['components/mobile', '.github/workflows/mobile'], MOBILE),
  ...familyRules('d1', ['databases/d1', 'databases/d1-schema', '.github/workflows/d1'], D1),
  ...familyRules('postgres', ['databases/postgres', 'databases/postgres-schema', '.github/workflows/postgres'], POSTGRES),
  manifestRule('worker', 'components/worker/base', WORKER),
  manifestRule('website', 'components/website', WEBSITE),
  {
    ...manifestRule('ui-library', 'components/ui-library', UI_LIBRARY),
    match: pkg('templates/components/ui-library/package.json'),
  },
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
    match: pkg('acceptance/fixtures/object-post-step/'),
    select: [],
    reason: 'the object post-step unit tests read it; no acceptance file does',
  },
  {
    match: pkg('acceptance/fixtures/cf-build-output/'),
    select: [],
    reason: 'the cf deploy-path unit tests read it; no acceptance file does',
  },
  {
    match: pkg('acceptance/fixtures/cf-lockfile-slice/'),
    select: [],
    reason: 'the closure-install unit tests read it; no acceptance file does',
  },
  {
    match: pkg('acceptance/fixtures/website-before-areas/'),
    select: [],
    reason: 'the integration tests of `add` read it; no acceptance file does',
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
    selects: typeof best.select === 'string' ? best.select : best.select.map(acceptanceFile),
  };
}

/**
 * The acceptance files a change selects. `changed` holds repository-relative paths; `suite` the acceptance files on
 * disk, package-relative, so a deleted file is never selected and `'all'` means every file on disk. `lists` reads the
 * scaffold lists at the change's base and head; it is called only when a path matches an `'output'` rule, and when it
 * is absent or throws, that path selects everything. `catalogs` reads the catalog at the change's base and head and the
 * linked set; it is called only when a path matches the `'catalog'` rule, and when it is absent or throws, that path
 * selects everything.
 */
export function selectFiles(
  changed: readonly string[],
  {
    suite,
    rules = SELECTION_RULES,
    lists,
    catalogs,
  }: {
    readonly suite: readonly string[];
    readonly rules?: readonly SelectionRule[];
    readonly lists?: () => ScaffoldLists;
    readonly catalogs?: () => CatalogTexts;
  },
): Selection {
  assertUniqueMatches(rules);
  const onDisk = new Set(suite);
  const matched = [...new Set(changed)].sort().map((file) => matchPath(file, rules));
  const output = matched.some((m) => m.selects === 'output') ? selectByOutput(lists) : undefined;
  const catalog = matched.some((m) => m.selects === 'catalog') ? selectByCatalog(catalogs) : undefined;
  const all = matched.some((m) => m.selects === 'all') || output?.all === true || catalog?.all === true;
  const picked = all
    ? suite
    : [...matched.flatMap((m) => (typeof m.selects === 'string' ? [] : m.selects)), ...(output ? CROSS_CUTTING_FILES : [])];
  return {
    all,
    files: [...new Set(picked)].filter((f) => onDisk.has(f)).sort(),
    matches: matched,
    ...(output && { output }),
    ...(catalog && { catalog }),
  };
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
  const targets = new Set(rules.flatMap((r) => (typeof r.select === 'string' ? [] : r.select.map(acceptanceFile))));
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
