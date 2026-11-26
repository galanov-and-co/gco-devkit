/**
 * UNIT — the acceptance selection map (`acceptance/selection.ts`) stays honest: every acceptance file and template
 * directory is mapped, every target exists, every `RUN_ROWS` family has its file, no two rules share a match, and each
 * family's golden change selects exactly its expected set.
 *
 * The goldens are written out, not derived from the map's own lists: a file added to or dropped from a family is a
 * red line here, so the change that moves it says so.
 */

import { readdirSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { COMPONENT_LAYERS } from '../../src/scaffold/layers.js';
import { runRowKeys } from '../harness/run.js';
import {
  acceptanceFile,
  CROSS_CUTTING_FILES,
  emittedChanges,
  matchPath,
  PACKAGE,
  parseScaffoldList,
  readCommittedScaffoldList,
  ROOT_LEAF_OUTPUTS,
  ruleProblems,
  SCAFFOLD_LIST_PATH,
  type ScaffoldList,
  type ScaffoldLists,
  selectFiles,
  SELECTION_RULES,
  type SelectionRule,
} from '../selection.js';
import { groups, HERMES_FILE, HOSTED_FILES, suiteFiles, VISUAL_FILE } from '../../scripts/acceptance-shards.mjs';

const PACKAGE_ROOT = path.resolve(import.meta.dirname, '..', '..');
const suite = suiteFiles(PACKAGE_ROOT);
const p = (rest: string) => `${PACKAGE}/${rest}`;
const stems = (files: readonly string[]) =>
  files.map((f) => f.replace(/^acceptance\/tests\//, '').replace(/\.acceptance\.test\.ts$/, ''));

/** The fleet's part of a selection: what the planner packs into the `acceptance` matrix. */
const fleet = (files: readonly string[]) => stems(groups('run', files).flatMap((g) => g.files)).sort();

/** Every directory directly under `acceptance/fixtures/`, repository-relative, ending `/`. */
function fixtureDirs(): string[] {
  return readdirSync(path.join(PACKAGE_ROOT, 'acceptance/fixtures'), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => p(`acceptance/fixtures/${entry.name}/`))
    .sort();
}

/** Every `package.json.eta` under a component or database template, repository-relative. */
function templateManifests(): string[] {
  const out: string[] = [];
  for (const kind of ['components', 'databases']) {
    for (const entry of readdirSync(path.join(PACKAGE_ROOT, 'templates', kind), { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      // A layered component's manifest is in its base layer (`COMPONENT_LAYERS`).
      const base = kind === 'components' ? COMPONENT_LAYERS[entry.name as keyof typeof COMPONENT_LAYERS]?.[0]?.dir : undefined;
      const dir = base === undefined ? `templates/${kind}/${entry.name}` : `templates/${kind}/${entry.name}/${base}`;
      if (readdirSync(path.join(PACKAGE_ROOT, dir)).includes('package.json.eta')) out.push(p(`${dir}/package.json.eta`));
    }
  }
  return out.sort();
}

/** Every directory under `templates/`, repository-relative, ending `/`. */
function templateDirs(): string[] {
  const out: string[] = [];
  const walk = (rel: string) => {
    for (const entry of readdirSync(path.join(PACKAGE_ROOT, rel), { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const child = `${rel}/${entry.name}`;
      out.push(p(`${child}/`));
      walk(child);
    }
  };
  walk('templates');
  return out.sort();
}

const families = [...new Set(runRowKeys().map((key) => key.split('/')[0]!))].sort();

const STRUCTURE = suite.filter((f) => f.startsWith('acceptance/tests/structure-'));
const CROSS = [
  'build-install-and-typecheck-e2e',
  'run-ci-execution',
  'run-e2e-checks',
  'run-i18n-pseudo-fill',
  'run-lefthook-add',
  'run-lefthook-create',
  'run-root-checks',
  'run-scenario-matrix',
];

/** Each family's golden: a path in it, and the build and run files it selects beside the structure tier. */
const GOLDENS: Record<string, { path: string; files: string[] }> = {
  worker: {
    path: p('templates/components/worker/http/src/index.ts.eta'),
    files: [
      ...CROSS,
      'build-install-and-typecheck-worker',
      'run-dev-image-start',
      'run-i18n-hy-e2e',
      'run-i18n-image-sync',
      'run-worker-checks',
      'run-worker-checks-openapi-contract',
    ],
  },
  website: {
    path: p('templates/components/website/astro.config.ts.eta'),
    files: [
      ...CROSS,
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
    ],
  },
  go: {
    path: p('templates/components/go/Makefile.eta'),
    files: [...CROSS, 'build-install-and-typecheck-go', 'run-go-checks'],
  },
  mobile: {
    path: p('templates/components/mobile/app.config.ts.eta'),
    files: [
      ...CROSS,
      'build-install-and-typecheck-mobile',
      'run-lefthook-mobile',
      'run-mobile-checks',
      'run-mobile-hermes-export',
    ],
  },
  d1: {
    path: p('templates/databases/d1/wrangler.toml.eta'),
    files: [
      ...CROSS,
      'build-install-and-typecheck-d1',
      'build-install-and-typecheck-worker',
      'run-dev-image-start',
      'run-i18n-hy-e2e',
      'run-i18n-image-sync',
      'run-worker-checks',
      'run-worker-checks-openapi-contract',
    ],
  },
  postgres: {
    path: p('templates/databases/postgres/Dockerfile.eta'),
    files: [...CROSS, 'build-install-and-typecheck-go', 'run-dev-image-start', 'run-go-checks', 'run-postgres-database'],
  },
};

const select = (changed: string[], rules?: readonly SelectionRule[]) => selectFiles(changed, { suite, rules });

describe('the map covers the suite and the templates', () => {
  it('maps every acceptance file and template directory, every target exists, and every RUN_ROWS family has its file', () => {
    expect(families).toEqual(['go', 'mobile', 'website', 'worker']);
    expect(ruleProblems({ suite, templateDirs: templateDirs(), fixtureDirs: fixtureDirs(), families })).toEqual([]);
  });

  it('names an unmapped template directory, an unselected or missing file, a family with no file and a shared match', () => {
    const rules: SelectionRule[] = [
      ...SELECTION_RULES.filter((r) => r.match !== p('templates/components/go/')),
      { match: p('templates/components/website/'), select: ['run-website-checks', 'run-gone'], reason: 'twice' },
    ];
    const dirs = [...templateDirs(), p('templates/components/durable-object/')];
    const problems = ruleProblems({
      rules,
      suite,
      templateDirs: dirs,
      fixtureDirs: [...fixtureDirs(), p('acceptance/fixtures/new-island/')],
      families: [...families, 'durable-object'],
    });
    expect(problems).toEqual(
      expect.arrayContaining([
        `two rules match ${p('templates/components/website/')}`,
        `no rule maps the fixture directory ${p('acceptance/fixtures/new-island/')}`,
        `a rule selects ${acceptanceFile('run-gone')}, which does not exist`,
        `no rule maps the template directory ${p('templates/components/durable-object/')}`,
        `no rule maps the template directory ${p('templates/components/go/')}`,
        "no rule selects RUN_ROWS.durable-object's run-durable-object-checks",
      ]),
    );
    // The go workflow templates still select the go files, so only the directory is unmapped.
    expect(problems.filter((x) => x.startsWith('no rule selects acceptance/'))).toEqual([]);
  });

  it('names an acceptance file no rule selects', () => {
    const withoutGo = SELECTION_RULES.filter(
      (r) => !/\/(go|postgres|postgres-schema)\/(package\.json\.eta)?$/.test(r.match),
    );
    expect(ruleProblems({ rules: withoutGo, suite, templateDirs: [], families })).toEqual([
      // build-install-and-typecheck-go stays selected by the shared install-and-typecheck rule.
      `no rule selects ${acceptanceFile('run-go-checks')}`,
      `no rule selects ${acceptanceFile('run-postgres-database')}`,
      "no rule selects RUN_ROWS.go's run-go-checks",
    ]);
  });
});

describe('golden diffs per family', () => {
  for (const [name, golden] of Object.entries(GOLDENS)) {
    it(`a ${name} template path selects the ${name} set and the structure tier`, () => {
      const selection = select([golden.path]);
      expect(selection.all).toBe(false);
      expect(selection.files).toEqual([...golden.files.map(acceptanceFile), ...STRUCTURE].sort());
    });

    it(`the ${name} CI workflow templates select the same set`, () => {
      const workflow = p(`templates/.github/workflows/${name}/ci.yml`);
      expect(select([workflow]).files).toEqual(select([golden.path]).files);
    });
  }

  it('a worker template path with the scaffold list selects the worker set alone, and its fleet part', () => {
    const selection = select([GOLDENS['worker']!.path, p('acceptance/inventory/scaffold-list.json')]);
    expect(selection.files).toEqual(select([GOLDENS['worker']!.path]).files);
    expect(fleet(selection.files)).toEqual([
      'build-install-and-typecheck-e2e',
      'build-install-and-typecheck-worker',
      'run-ci-execution',
      'run-dev-image-start',
      'run-e2e-checks',
      'run-i18n-hy-e2e',
      'run-i18n-image-sync',
      'run-i18n-pseudo-fill',
      'run-lefthook-add',
      'run-lefthook-create',
      'run-root-checks',
      'run-scenario-matrix',
      'run-worker-checks',
      'run-worker-checks-openapi-contract',
    ]);
    expect(selection.files.some((f) => HOSTED_FILES.includes(f))).toBe(false);
  });

  it('a website path selects the visual file; a worker path does not', () => {
    expect(select([GOLDENS['website']!.path]).files).toContain(acceptanceFile('run-website-visual'));
    expect(select([GOLDENS['worker']!.path]).files).not.toContain(acceptanceFile('run-website-visual'));
  });

  it("the website manifest selects the website set and the mobile catalog gate, nothing more", () => {
    const selection = select([p('templates/components/website/package.json.eta')]);
    expect(selection.files).toEqual(
      [...GOLDENS['website']!.files, 'run-mobile-checks'].map(acceptanceFile).concat(STRUCTURE).sort(),
    );
    expect(selection.files).not.toContain(acceptanceFile('run-mobile-hermes-export'));
  });

  it("every component and database manifest selects run-mobile-checks: peer resolution is workspace-wide", () => {
    const manifests = templateManifests();
    expect(manifests).toEqual([
      p('templates/components/mobile/package.json.eta'),
      p('templates/components/website/package.json.eta'),
      p('templates/components/worker/base/package.json.eta'),
      p('templates/databases/d1/package.json.eta'),
      p('templates/databases/postgres/package.json.eta'),
    ]);
    for (const manifest of manifests) {
      expect(select([manifest]).files, manifest).toContain(acceptanceFile('run-mobile-checks'));
    }
  });

  it('the scaffold list alone selects nothing', () => {
    expect(select([p('acceptance/inventory/scaffold-list.json')])).toMatchObject({ all: false, files: [] });
  });

  it('the template lint gate alone selects nothing: Build setup runs it on every PR', () => {
    expect(matchPath(p('scripts/lint-templates.ts'))).toMatchObject({ match: p('scripts/lint-templates.ts'), selects: [] });
    expect(select([p('scripts/lint-templates.ts')])).toMatchObject({ all: false, files: [] });
  });

  it('the root release manifest alone selects nothing', () => {
    expect(select(['.release-please-manifest.json'])).toMatchObject({ all: false, files: [] });
  });

  it("create-gco-app's release-please files select everything", () => {
    const selection = select([p('CHANGELOG.md'), p('package.json'), '.release-please-manifest.json']);
    expect(selection.all).toBe(true);
    expect(selection.files).toEqual(suite);
  });

  it('a global path selects everything: the engine, the catalog, the harness', () => {
    for (const global of [
      p('src/create.ts'),
      p('dependencies/pnpm/pnpm-workspace.yaml'),
      p('acceptance/harness/run.ts'),
      p('acceptance/scenarios.ts'),
      p('acceptance/global-setup.ts'),
      'packages/i18n/src/index.ts',
    ]) {
      expect(select([global]).files, global).toEqual(suite);
    }
  });

  it('the root lockfile selects everything by its own rule, and a nested lockfile does not match it', () => {
    expect(matchPath('pnpm-lock.yaml')).toMatchObject({ match: 'pnpm-lock.yaml', selects: 'all' });
    expect(select(['pnpm-lock.yaml']).files).toEqual(suite);
    expect(matchPath('tools/media-lab/pnpm-lock.yaml').match).not.toBe('pnpm-lock.yaml');
  });

  it('an unmatched path selects everything and says so', () => {
    expect(matchPath(p('somewhere/new.ts'))).toMatchObject({ match: undefined, selects: 'all' });
  });

  it('an acceptance file selects itself, and a unit test outside the templates selects nothing', () => {
    expect(select([p(acceptanceFile('run-go-checks'))]).files).toEqual([acceptanceFile('run-go-checks')]);
    expect(select([p('acceptance/harness/ledger.unit.test.ts'), p('src/create.test.ts')]).files).toEqual([]);
    expect(select([p('templates/components/worker/base/tests/env.unit.test.ts.eta')]).files).toEqual(select([GOLDENS['worker']!.path]).files);
  });

  it('every worker layer, and a binding fragment, selects the worker family', () => {
    const worker = select([GOLDENS['worker']!.path]).files;
    for (const changed of [
      p('templates/components/worker/base/wrangler.toml.eta'),
      p('templates/components/worker/i18n/src/i18n/negotiate.ts'),
      p('templates/bindings/d1/wrangler-staging.toml.eta'),
    ]) {
      expect(select([changed]).files, changed).toEqual(worker);
    }
    expect(matchPath(p('templates/bindings/d1/wrangler-staging.toml.eta'))).toMatchObject({ match: p('templates/bindings/d1/') });
  });

  it("the d1 binding's worker-manifest fragment selects as the worker manifest does", () => {
    expect(select([p('templates/bindings/d1/package-dev-dependency.json.eta')]).files).toEqual(
      select([p('templates/components/worker/base/package.json.eta')]).files,
    );
  });

  it('never selects an acceptance file the change deletes', () => {
    const deleted = acceptanceFile('run-go-checks');
    const without = suite.filter((f) => f !== deleted);
    expect(selectFiles([p(deleted)], { suite: without }).files).toEqual([]);
    expect(selectFiles([GOLDENS['go']!.path], { suite: without }).files).not.toContain(deleted);
    expect(selectFiles([p('src/create.ts')], { suite: without }).files).toEqual(without);
  });
});

describe('the root templates select by what they emit', () => {
  const ROOT_TEMPLATE = p('templates/root/osv-scanner.toml.eta');
  const LIST = SCAFFOLD_LIST_PATH;
  const sha = (c: string) => c.repeat(64);
  const file = (emitted: string, c = 'a', mode = '100644') => `${emitted} ${mode} ${sha(c)}`;
  /** One scaffold list holding `lines` in each of `scenarios` scenarios. */
  const list = (lines: string[], scenarios = 13): ScaffoldList =>
    Object.fromEntries(Array.from({ length: scenarios }, (_, i) => [`scenario-${String(i + 1)}`, lines]));
  const BASE = [file('compose.yaml'), file('osv-scanner.toml'), file('apps/api/src/index.ts'), 'CLAUDE.md 120000 -> AGENTS.md'];
  /** The lists of a change that rewrites the `from` line to `to` in every scenario. */
  const rewrite = (from: string, to: string): ScaffoldLists => ({
    base: list(BASE),
    head: list(BASE.map((line) => (line === from ? to : line))),
  });
  const leafChange = rewrite(file('osv-scanner.toml'), file('osv-scanner.toml', 'b'));
  const withLists = (changed: string[], lists?: ScaffoldLists) =>
    selectFiles(changed, { suite, lists: lists && (() => lists) });

  it("gco-devkit#1423's emitted change, osv-scanner.toml in all 13 scenarios, selects exactly the cross-cutting set", () => {
    const selection = withLists([ROOT_TEMPLATE, LIST], leafChange);
    expect(selection.all).toBe(false);
    expect(selection.files).toEqual(CROSS_CUTTING_FILES);
    expect(selection.files).not.toContain(VISUAL_FILE);
    expect(selection.files).not.toContain(HERMES_FILE);
  });

  it("devkit's own osv-scanner.toml beside the template's ledger and the list, gco-devkit#1320's shape, selects exactly the cross-cutting set", () => {
    expect(select(['osv-scanner.toml'])).toMatchObject({ all: false, files: [] });
    const selection = withLists(['osv-scanner.toml', ROOT_TEMPLATE, LIST], leafChange);
    expect(selection.all).toBe(false);
    expect(selection.files).toEqual(CROSS_CUTTING_FILES);
  });

  it('an emitted compose.yaml selects everything', () => {
    const selection = withLists([ROOT_TEMPLATE, LIST], rewrite(file('compose.yaml'), file('compose.yaml', 'b')));
    expect(selection.all).toBe(true);
    expect(selection.files).toEqual(suite);
  });

  it('an emitted root file the leaf list does not name selects everything', () => {
    const unnamed = '.unnamed-root-file';
    expect(ROOT_LEAF_OUTPUTS).not.toContain(unnamed);
    const lists = { base: list(BASE), head: list([...BASE, file(unnamed)]) };
    expect(withLists([ROOT_TEMPLATE, LIST], lists)).toMatchObject({ all: true, files: suite });
  });

  it('a leaf path beside a component path selects everything', () => {
    const lists = {
      base: list(BASE),
      head: list([file('compose.yaml'), file('osv-scanner.toml', 'b'), file('apps/api/src/index.ts', 'b'), BASE[3]!]),
    };
    expect(withLists([ROOT_TEMPLATE, LIST], lists)).toMatchObject({ all: true, files: suite });
  });

  it('an empty emitted change selects everything', () => {
    expect(withLists([ROOT_TEMPLATE], { base: list(BASE), head: list(BASE) })).toMatchObject({ all: true, files: suite });
  });

  it('a templates/root/i18n/ path selects everything, even beside a leaf-only emitted change', () => {
    const selection = withLists([p('templates/root/i18n/en.json'), LIST], leafChange);
    expect(selection).toMatchObject({ all: true, files: suite });
  });

  it('a family-only change selects its family whatever the lists hold', () => {
    const lists = rewrite(file('compose.yaml'), file('compose.yaml', 'b'));
    expect(withLists([GOLDENS['worker']!.path, LIST], lists).files).toEqual(select([GOLDENS['worker']!.path]).files);
  });

  it('a root template change with no lists selects everything', () => {
    expect(withLists([ROOT_TEMPLATE])).toMatchObject({ all: true, files: suite });
    expect(withLists([p('templates/root/package.json.eta')])).toMatchObject({ all: true, files: suite });
  });

  it('lists that cannot be read select everything, and the reason says why', () => {
    const selection = selectFiles([ROOT_TEMPLATE], {
      suite,
      lists: () => {
        throw new Error('the scaffold list at HEAD^1 is missing');
      },
    });
    expect(selection).toMatchObject({ all: true, files: suite });
    expect(selection.output?.reason).toContain('the scaffold list at HEAD^1 is missing');
  });

  it('emittedChanges reports a hash, a mode, an added and a removed path, and a scenario only one list has', () => {
    const base = {
      one: [file('hash'), file('mode'), file('removed'), 'link 120000 -> a b', file('same')],
      gone: [file('only-in-gone')],
    };
    const head = {
      one: [file('hash', 'b'), file('mode', 'a', '100755'), file('added'), 'link 120000 -> a c', file('same')],
      fresh: [file('only-in-fresh')],
    };
    expect(emittedChanges(base, head)).toEqual(
      ['added', 'hash', 'link', 'mode', 'only-in-fresh', 'only-in-gone', 'removed'].sort(),
    );
    expect(emittedChanges(head, head)).toEqual([]);
  });

  it('a path with spaces and a symlink target with spaces parse whole', () => {
    expect(emittedChanges({ s: [] }, { s: [file('a dir/b c.txt'), 'x y 120000 -> p q 100644 z'] })).toEqual([
      'a dir/b c.txt',
      'x y',
    ]);
  });

  it('parseScaffoldList refuses what is not a scaffold list', () => {
    expect(parseScaffoldList(JSON.stringify({ s: [file('a')] }))).toEqual({ s: [file('a')] });
    for (const text of ['', '[]', 'null', '{"s": "a"}', '{"s": ["a 100644 short"]}', '{"s": [1]}']) {
      expect(() => parseScaffoldList(text), text).toThrow();
    }
  });

  it('readCommittedScaffoldList tells an absent list from a failed read, and keeps the read error', () => {
    expect(() => readCommittedScaffoldList('HEAD', () => undefined)).toThrow('the scaffold list is missing at HEAD');
    expect(() =>
      readCommittedScaffoldList('HEAD', () => {
        throw new Error('Command failed: git show\nfatal: Not a valid object name\n');
      }),
    ).toThrow('the scaffold list at HEAD could not be read (Command failed: git show fatal: Not a valid object name)');
    expect(() => readCommittedScaffoldList('HEAD', () => '[]')).toThrow(/the scaffold list at HEAD cannot be parsed/);
  });
});

describe('the most specific rule wins (fixture rules)', () => {
  const rules: SelectionRule[] = [
    { match: 'tools/create-gco-app/templates/components/worker/', select: ['run-worker-checks'], reason: 'parent' },
    { match: 'tools/create-gco-app/templates/components/worker/src/', select: ['run-go-checks'], reason: 'nested' },
  ];

  it("a path in a nested directory with its own rule selects that rule's set and not its parent's", () => {
    const selection = select(['tools/create-gco-app/templates/components/worker/src/index.ts.eta'], rules);
    expect(selection.files).toEqual([acceptanceFile('run-go-checks')]);
    expect(selection.matches[0]).toMatchObject({ match: rules[1]!.match, reason: 'nested' });
    expect(select(['tools/create-gco-app/templates/components/worker/package.json.eta'], rules).files).toEqual([
      acceptanceFile('run-worker-checks'),
    ]);
  });

  it('two rules with the same match throw', () => {
    expect(() => select(['x'], [...rules, { ...rules[0]!, reason: 'again' }])).toThrow(/share a match/);
  });

  it('a file rule matches the file alone, not a sibling sharing its prefix', () => {
    const fileRules: SelectionRule[] = [{ match: 'a/b.ts', select: [], reason: 'file' }];
    expect(matchPath('a/b.ts', fileRules).match).toBe('a/b.ts');
    expect(matchPath('a/b.tsx', fileRules).match).toBeUndefined();
  });
});
