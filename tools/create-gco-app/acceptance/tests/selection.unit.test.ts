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
import { runRowKeys } from '../harness/run.js';
import {
  acceptanceFile,
  matchPath,
  PACKAGE,
  ruleProblems,
  selectFiles,
  SELECTION_RULES,
  type SelectionRule,
} from '../selection.js';
import { groups, HOSTED_FILES, suiteFiles } from '../../scripts/acceptance-shards.mjs';

const PACKAGE_ROOT = path.resolve(import.meta.dirname, '..', '..');
const suite = suiteFiles(PACKAGE_ROOT);
const p = (rest: string) => `${PACKAGE}/${rest}`;
const stems = (files: readonly string[]) =>
  files.map((f) => f.replace(/^acceptance\/tests\//, '').replace(/\.acceptance\.test\.ts$/, ''));

/** The fleet's part of a selection: what the planner packs into the `acceptance` matrix. */
const fleet = (files: readonly string[]) => stems(groups('run', files).flatMap((g) => g.files)).sort();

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
    path: p('templates/components/worker/src/index.ts.eta'),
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
  frontend: {
    path: p('templates/components/frontend/astro.config.ts.eta'),
    files: [
      ...CROSS,
      'build-frontend-no-install-deploy',
      'build-install-and-typecheck-frontend',
      'run-dev-image-start',
      'run-frontend-checks',
      'run-frontend-mode-switch',
      'run-frontend-modes',
      'run-frontend-visual',
      'run-i18n-frontend-runtime',
      'run-i18n-hy-e2e',
      'run-i18n-image-sync',
      'run-i18n-live-count-island',
      'run-i18n-ssr-format',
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
    path: p('templates/databases/postgres/package.json.eta'),
    files: [...CROSS, 'build-install-and-typecheck-go', 'run-dev-image-start', 'run-go-checks', 'run-postgres-database'],
  },
};

const select = (changed: string[], rules?: readonly SelectionRule[]) => selectFiles(changed, { suite, rules });

describe('the map covers the suite and the templates', () => {
  it('maps every acceptance file and template directory, every target exists, and every RUN_ROWS family has its file', () => {
    expect(families).toEqual(['frontend', 'go', 'mobile', 'worker']);
    expect(ruleProblems({ suite, templateDirs: templateDirs(), families })).toEqual([]);
  });

  it('names an unmapped template directory, an unselected or missing file, a family with no file and a shared match', () => {
    const rules: SelectionRule[] = [
      ...SELECTION_RULES.filter((r) => r.match !== p('templates/components/go/')),
      { match: p('templates/components/frontend/'), select: ['run-frontend-checks', 'run-gone'], reason: 'twice' },
    ];
    const dirs = [...templateDirs(), p('templates/components/durable-object/')];
    const problems = ruleProblems({ rules, suite, templateDirs: dirs, families: [...families, 'durable-object'] });
    expect(problems).toEqual(
      expect.arrayContaining([
        `two rules match ${p('templates/components/frontend/')}`,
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
    const withoutGo = SELECTION_RULES.filter((r) => !/\/(go|postgres|postgres-schema)\/$/.test(r.match));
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

  it('a frontend path selects the visual file; a worker path does not', () => {
    expect(select([GOLDENS['frontend']!.path]).files).toContain(acceptanceFile('run-frontend-visual'));
    expect(select([GOLDENS['worker']!.path]).files).not.toContain(acceptanceFile('run-frontend-visual'));
  });

  it('the scaffold list alone selects nothing', () => {
    expect(select([p('acceptance/inventory/scaffold-list.json')])).toMatchObject({ all: false, files: [] });
  });

  it('the root release manifest alone selects nothing', () => {
    expect(select(['.release-please-manifest.json'])).toMatchObject({ all: false, files: [] });
  });

  it("create-gco-app's release-please files select everything", () => {
    const selection = select([p('CHANGELOG.md'), p('package.json'), '.release-please-manifest.json']);
    expect(selection.all).toBe(true);
    expect(selection.files).toEqual(suite);
  });

  it('a global path selects everything: the engine, the catalog, the root templates, the harness', () => {
    for (const global of [
      p('src/create.ts'),
      p('dependencies/pnpm/pnpm-workspace.yaml'),
      p('templates/root/package.json.eta'),
      p('acceptance/harness/run.ts'),
      p('acceptance/scenarios.ts'),
      p('acceptance/global-setup.ts'),
      'packages/i18n/src/index.ts',
    ]) {
      expect(select([global]).files, global).toEqual(suite);
    }
  });

  it('an unmatched path selects everything and says so', () => {
    expect(matchPath(p('somewhere/new.ts'))).toMatchObject({ match: undefined, selects: 'all' });
  });

  it('an acceptance file selects itself, and a unit test outside the templates selects nothing', () => {
    expect(select([p(acceptanceFile('run-go-checks'))]).files).toEqual([acceptanceFile('run-go-checks')]);
    expect(select([p('acceptance/harness/ledger.unit.test.ts'), p('src/create.test.ts')]).files).toEqual([]);
    expect(select([p('templates/components/worker/tests/env.unit.test.ts.eta')]).files).toEqual(select([GOLDENS['worker']!.path]).files);
  });

  it('never selects an acceptance file the change deletes', () => {
    const deleted = acceptanceFile('run-go-checks');
    const without = suite.filter((f) => f !== deleted);
    expect(selectFiles([p(deleted)], { suite: without }).files).toEqual([]);
    expect(selectFiles([GOLDENS['go']!.path], { suite: without }).files).not.toContain(deleted);
    expect(selectFiles([p('src/create.ts')], { suite: without }).files).toEqual(without);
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
