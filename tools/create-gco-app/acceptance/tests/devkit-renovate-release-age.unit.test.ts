/**
 * UNIT — how Renovate waits, when it runs, and what each of its commits releases.
 *
 * THE WAIT. The shared preset's 7-day `minimumReleaseAge` judges only the package it bumps, never
 * the siblings that package pins exactly, while pnpm's install gate judges every resolved version.
 * So the preset adds an npm rule of 8 days for everything outside `@galanov-and-co/**`, after its
 * first-party 0-day rule, and gco-devkit's own "agent vendor pins" rule, which comes later and wins
 * for its four files, carries the same 8 days. First-party packages keep 0 days: no later rule may
 * give `@galanov-and-co/**` a wait.
 *
 * WHEN IT RUNS. A first-party publish dispatches an unforced Renovate run from both publish
 * workflows (`renovate-dispatch`), a daily cron backs a missed dispatch up, and runs never overlap.
 * The `first-party pins` rule opens its PR on any run, a major in the same PR, and merges it once
 * green. Third-party branches open on Mondays: devkit's `schedule: ["on monday"]` replaces the
 * preset's `before 9am on Monday`, because GitHub starts the cron hours late. Only `force` lifts
 * every schedule.
 *
 * WHAT A COMMIT RELEASES. release-please releases a component for `feat`, `fix` and `deps` commits
 * only. Every move Renovate makes inside create-gco-app commits as `deps(create-gco-app):` on a
 * `renovate/create-gco-app-` branch, and so does every group that spans create-gco-app and a devkit
 * file a test holds equal to it. A bump of an exact pin in a package's `dependencies` or
 * `optionalDependencies` commits as `deps:` on a `renovate/shipped-` branch, through the preset's
 * last rule, and drizzle-kit moves with drizzle-orm. `deps` is in both commitlint `type-enum`s.
 *
 * WHAT THIS READS, AND WHAT IT DOES NOT. Renovate applies packageRules in order, the preset's
 * before devkit's, and a later rule wins. This test asserts that shape in the files, and matches
 * `matchFileNames` with minimatch and `{ dot: true }`, as Renovate does. It does not run
 * Renovate: the outcome was measured with `renovate --platform=local --dry-run=lookup` on scratch
 * copies holding this preset inline.
 *
 * WHY `.unit.test.ts`. It reads `DEVKIT_ROOT` and generates no scaffold, so it runs under the
 * DEFAULT config and gates every PR, like the sibling `devkit-*` files.
 */

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import vm from 'node:vm';

import { minimatch } from 'minimatch';
import { describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';

import { DEVKIT_ROOT } from '../harness/devkit-root.js';

interface Rule {
  [key: string]: unknown;
  description?: string;
  matchManagers?: string[];
  matchDepTypes?: string[];
  matchFileNames?: string[];
  matchPackageNames?: string[];
  matchCurrentValue?: string;
  groupName?: string;
  groupSlug?: string;
  minimumReleaseAge?: string;
  commitMessagePrefix?: string;
  additionalBranchPrefix?: string;
  matchUpdateTypes?: string[];
  schedule?: string[];
  separateMajorMinor?: boolean;
  automerge?: boolean;
}

interface RenovateConfig {
  schedule?: string[];
  packageRules: Rule[];
}

const readText = (rel: string): string => readFileSync(path.join(DEVKIT_ROOT, rel), 'utf-8');
const readJson = <T>(rel: string): T => JSON.parse(readText(rel)) as T;

const preset = readJson<RenovateConfig>('configs/renovate/default.json');
const devkit = readJson<RenovateConfig>('renovate.json');
const PRESET_RULES = preset.packageRules;
const DEVKIT_RULES = devkit.packageRules;
/** Every rule in the order Renovate applies them: the preset's (devkit's `extends`), then devkit's own. */
const ALL_RULES = [...PRESET_RULES, ...DEVKIT_RULES];

const CGA = 'tools/create-gco-app';
const CATALOG = `${CGA}/dependencies/pnpm/pnpm-workspace.yaml`;
const CGA_PREFIX = 'deps(create-gco-app):';
const CGA_BRANCH = 'create-gco-app-';
const SHIPPED_PREFIX = 'deps:';
const SHIPPED_BRANCH = 'shipped-';
const FIRST_PARTY = '@galanov-and-co/**';
const SHIPPED_TYPES = ['dependencies', 'optionalDependencies'];

/** Renovate's `matchFileNames` matcher: minimatch with `dot: true`, so `.github/` path segments match. */
const fileMatches = (pattern: string, file: string): boolean =>
  minimatch(file, pattern, { dot: true });
const isGlob = (pattern: string): boolean => /[*?[\]{}!]/.test(pattern);
const days = (age: string): number => {
  const m = /^(\d+) days?$/.exec(age);
  if (!m) throw new Error(`unreadable minimumReleaseAge: ${age}`);
  return Number(m[1]);
};

/** The only rule matching `pred`, by index in `rules`; fails when there is none or more than one. */
const only = (rules: Rule[], pred: (r: Rule) => boolean, what: string): number => {
  const hits = rules.flatMap((r, i) => (pred(r) ? [i] : []));
  expect(hits, what).toHaveLength(1);
  return hits[0]!;
};

const setsPrefix = (r: Rule): boolean =>
  r.commitMessagePrefix !== undefined || r.additionalBranchPrefix !== undefined;

/**
 * Whether rule `r` can match some file `files` matches. A rule without `matchFileNames` matches every
 * file. A literal is matched against the other side's patterns; two globs are assumed to overlap.
 */
const overlaps = (r: Rule, files: string[]): boolean => {
  if (!r.matchFileNames) return true;
  return r.matchFileNames.some((theirs) =>
    files.some(
      (ours) =>
        (!isGlob(theirs) && fileMatches(ours, theirs)) ||
        (!isGlob(ours) && fileMatches(theirs, ours)) ||
        (isGlob(theirs) && isGlob(ours)),
    ),
  );
};

/** Rules after `index` in `DEVKIT_RULES` that set either prefix over `files` to anything but `prefix` / `branch`. */
const laterPrefixChanges = (
  index: number,
  files: string[],
  prefix: string,
  branch: string,
): string[] =>
  DEVKIT_RULES.slice(index + 1)
    .filter(setsPrefix)
    .filter((r) => overlaps(r, files))
    .filter((r) => r.commitMessagePrefix !== prefix || r.additionalBranchPrefix !== branch)
    .map((r) => r.groupName ?? r.description?.slice(0, 60) ?? '(rule)');

/** The packages a rule names that `name` falls under (positive patterns only). */
const namesMatch = (r: Rule, name: string): boolean =>
  r.matchPackageNames === undefined ||
  r.matchPackageNames.filter((p) => !p.startsWith('!')).some((p) => minimatch(name, p));

const manifest = (rel: string): Record<string, Record<string, string> | undefined> =>
  readJson<Record<string, Record<string, string> | undefined>>(rel);

const catalogYaml = parseYaml(readText(CATALOG)) as {
  catalogs?: Record<string, Record<string, string>>;
};

/**
 * Why rule `r`, which sets a release-age wait, cannot reach a `@galanov-and-co/**` package, or `undefined`
 * when it can. The reasons are the ones that hold today; any other shape counts as reaching it.
 */
const firstPartyExclusion = (r: Rule): string | undefined => {
  if (r.matchPackageNames?.includes(`!${FIRST_PARTY}`)) return 'excludes the scope';
  if (r.matchPackageNames && !namesMatch(r, '@galanov-and-co/any'))
    return 'names no first-party package';
  if (r.matchDepTypes?.length && r.matchDepTypes.every((t) => t.startsWith('pnpm.catalog.'))) {
    const held = r.matchDepTypes.flatMap((t) =>
      Object.keys(catalogYaml.catalogs?.[t.slice('pnpm.catalog.'.length)] ?? {}),
    );
    if (held.length > 0 && !held.some((name) => name.startsWith('@galanov-and-co/')))
      return 'its named catalogs hold no first-party entry';
  }
  if (
    r.matchFileNames?.length &&
    r.matchFileNames.every((f) => !isGlob(f) && f.endsWith('package.json'))
  ) {
    const values = r.matchFileNames.flatMap((f) => {
      const m = manifest(f);
      return [
        'dependencies',
        'optionalDependencies',
        'peerDependencies',
        'devDependencies',
      ].flatMap((t) =>
        Object.entries(m[t] ?? {}).filter(([name]) => name.startsWith('@galanov-and-co/')),
      );
    });
    // `workspace:` ranges are skipped by Renovate.
    if (values.every(([, v]) => v.startsWith('workspace:')))
      return 'its files hold only workspace: first-party ranges';
  }
  return undefined;
};

/** A workflow's parsed YAML and raw text. */
const workflow = (file: string): { doc: Record<string, unknown>; text: string } => {
  const text = readText(`.github/workflows/${file}`);
  return { doc: parseYaml(text) as Record<string, unknown>, text };
};

interface Job {
  needs?: string | string[];
  if?: string;
  'runs-on'?: string;
  permissions?: unknown;
  steps?: { run?: string; env?: Record<string, string>; if?: string }[];
}

// ---------------------------------------------------------------------------------------------------

describe('Renovate release age: 8 days on npm outside the first-party scope', () => {
  const firstParty = (): number =>
    only(
      PRESET_RULES,
      (r) =>
        r.matchPackageNames?.includes(FIRST_PARTY) === true && r.minimumReleaseAge === '0 days',
      "the preset's first-party 0-day rule",
    );
  const eightDay = (): number =>
    only(PRESET_RULES, (r) => r.minimumReleaseAge === '8 days', "the preset's 8-day npm rule");

  it('the preset holds npm updates outside @galanov-and-co/** for 8 days, after its first-party rule', () => {
    const { description, ...shape } = PRESET_RULES[eightDay()]!;
    expect(typeof description).toBe('string');
    expect(shape).toStrictEqual({
      matchManagers: ['npm'],
      matchPackageNames: [`!${FIRST_PARTY}`],
      minimumReleaseAge: '8 days',
    });
    expect(eightDay(), 'after the first-party rule').toBeGreaterThan(firstParty());
  });

  it("no later rule in devkit's renovate.json sets an npm wait below 8 days", () => {
    const short = DEVKIT_RULES.filter((r) => r.minimumReleaseAge !== undefined)
      .filter((r) => r.matchManagers === undefined || r.matchManagers.includes('npm'))
      // A rule naming first-party packages alone may set any wait at or below theirs; none waits today.
      .filter((r) => !r.matchPackageNames?.every((p) => minimatch(p, FIRST_PARTY)))
      .filter((r) => days(r.minimumReleaseAge!) < 8)
      .map((r) => `${r.groupName ?? '(rule)'}: ${r.minimumReleaseAge}`);
    expect(short).toEqual([]);
    const agent = only(
      DEVKIT_RULES,
      (r) => r.groupName === 'agent vendor pins',
      'the agent vendor pins rule',
    );
    expect(DEVKIT_RULES[agent]!.minimumReleaseAge).toBe('8 days');
  });

  it('no rule after the first-party rule gives @galanov-and-co/** a wait', () => {
    const later = ALL_RULES.slice(firstParty() + 1).filter(
      (r) => r.minimumReleaseAge !== undefined && days(r.minimumReleaseAge) > 0,
    );
    expect(later.length, 'the 8-day rules exist to be checked').toBeGreaterThanOrEqual(2);
    const reaching = later
      .filter((r) => firstPartyExclusion(r) === undefined)
      .map(
        (r) => `${r.groupName ?? r.description?.slice(0, 60) ?? '(rule)'}: ${r.minimumReleaseAge}`,
      );
    expect(reaching).toEqual([]);
  });
});

describe('Renovate commit prefixes: create-gco-app moves commit as deps(create-gco-app):', () => {
  const PATHS = [
    `${CGA}/dependencies/**`,
    `${CGA}/templates/**`,
    `${CGA}/src/dependencies/toolchain.ts`,
  ];
  const depsRule = (): number =>
    only(
      DEVKIT_RULES,
      (r) => r.groupName === undefined && r.commitMessagePrefix !== undefined,
      "devkit's create-gco-app rule",
    );

  it('covers the three paths and nothing more, with its prefix and branch prefix', () => {
    const { description, ...shape } = DEVKIT_RULES[depsRule()]!;
    expect(typeof description).toBe('string');
    expect(shape).toStrictEqual({
      matchFileNames: PATHS,
      commitMessagePrefix: CGA_PREFIX,
      additionalBranchPrefix: CGA_BRANCH,
    });
  });

  it('matches every source Renovate tracks inside create-gco-app, and not its own package.json', () => {
    const covers = (file: string): boolean => PATHS.some((p) => fileMatches(p, file));
    // Read from the rule, so a dropped path fails here as well as above.
    const ruled = (file: string): boolean =>
      (DEVKIT_RULES[depsRule()]!.matchFileNames ?? []).some((p) => fileMatches(p, file));
    for (const file of [
      CATALOG,
      `${CGA}/dependencies/go/go.mod`,
      `${CGA}/templates/components/go/Dockerfile.eta`,
      `${CGA}/templates/.github/workflows/common/renovate.yml`,
      `${CGA}/templates/root/package.json.eta`,
      `${CGA}/src/dependencies/toolchain.ts`,
    ]) {
      expect(covers(file) && ruled(file), file).toBe(true);
    }
    for (const file of [`${CGA}/package.json`, `${CGA}/scripts/expo-doctor-canary.mjs`]) {
      expect(ruled(file), file).toBe(false);
    }
  });

  it('no later rule changes either prefix over those paths', () => {
    expect(laterPrefixChanges(depsRule(), PATHS, CGA_PREFIX, CGA_BRANCH)).toEqual([]);
  });

  const GROUPS: { name: string; slug: string; names: string[]; files: string[] }[] = [
    {
      name: 'prettier',
      slug: 'prettier',
      names: ['prettier', 'prettier-plugin-astro', 'prettier-plugin-svelte'],
      files: [CATALOG, `${CGA}/package.json`],
    },
    {
      name: 'goose',
      slug: 'goose',
      names: ['github.com/pressly/goose/v3'],
      files: [
        `${CGA}/dependencies/go/go.mod`,
        'tools/postgres-migrate/goose-version',
        'tools/postgres-migrate/go/go.mod',
      ],
    },
    {
      name: 'formatjs',
      slug: 'formatjs',
      names: ['@formatjs/intl-*'],
      files: [CATALOG, 'packages/i18n/package.json', 'tools/i18n-cli/package.json'],
    },
    {
      name: 'openapi-toolkit pins',
      slug: 'openapi-toolkit-pins',
      names: ['orval', '@redocly/cli', 'tsx'],
      files: [CATALOG, 'packages/openapi-toolkit/package.json'],
    },
  ];

  for (const group of GROUPS) {
    it(`the "${group.name}" group spans its files, with the create-gco-app prefix and branch prefix`, () => {
      const i = only(DEVKIT_RULES, (r) => r.groupName === group.name, `the "${group.name}" group`);
      const r = DEVKIT_RULES[i]!;
      expect(r.groupSlug).toBe(group.slug);
      expect([...(r.matchPackageNames ?? [])].sort()).toEqual([...group.names].sort());
      expect([...(r.matchFileNames ?? [])].sort()).toEqual([...group.files].sort());
      expect(r.matchUpdateTypes, 'every update type').toBeUndefined();
      expect(r.commitMessagePrefix).toBe(CGA_PREFIX);
      expect(r.additionalBranchPrefix).toBe(CGA_BRANCH);
      expect(laterPrefixChanges(i, group.files, CGA_PREFIX, CGA_BRANCH)).toEqual([]);
    });
  }

  it('the "renovate" group keeps devkit\'s Renovate pins and the template\'s in one create-gco-app PR', () => {
    // The template's `renovate-version` takes the create-gco-app prefixes from the deps rule; devkit's own two
    // pins take them from the group, or they open a branch of their own and the versions part.
    const files = [
      '.github/workflows/devkit-renovate.yml',
      '.github/actions/validate-renovate-config/validate.sh',
      `${CGA}/templates/.github/workflows/common/renovate.yml`,
    ];
    const i = only(DEVKIT_RULES, (r) => r.groupName === 'renovate', 'the "renovate" group');
    const r = DEVKIT_RULES[i]!;
    expect(r.groupSlug).toBe('renovate');
    expect(r.matchManagers).toEqual(['custom.regex']);
    expect(r.matchFileNames, 'every file the regex managers read').toBeUndefined();
    expect(r.commitMessagePrefix).toBe(CGA_PREFIX);
    expect(r.additionalBranchPrefix).toBe(CGA_BRANCH);
    expect(laterPrefixChanges(i, files, CGA_PREFIX, CGA_BRANCH)).toEqual([]);
  });

  it('deps is in both commitlint type-enums', async () => {
    interface Commitlint {
      rules: { 'type-enum': [number, string, string[]] };
    }
    const own = (
      (await import(pathToFileURL(path.join(DEVKIT_ROOT, 'commitlint.config.js')).href)) as {
        default: Commitlint;
      }
    ).default;
    const sandbox = { module: { exports: {} as Commitlint } };
    vm.runInNewContext(readText(`${CGA}/templates/root/commitlint.config.js`), sandbox);
    const template = sandbox.module.exports;
    expect(own.rules['type-enum'][2], 'gco-devkit').toContain('deps');
    expect(template.rules['type-enum'][2], 'the template').toContain('deps');
  });
});

describe('Renovate commit prefixes: a shipped exact pin commits as deps:', () => {
  const shipped = PRESET_RULES.length - 1;
  const rule = PRESET_RULES[shipped]!;

  it("is the preset's last rule, after every group rule", () => {
    expect(rule.commitMessagePrefix, 'the last rule is the shipped-pin rule').toBe(SHIPPED_PREFIX);
    const groups = PRESET_RULES.flatMap((r, i) =>
      r.groupName !== undefined || r.groupSlug !== undefined ? [i] : [],
    );
    const lastGroup = Math.max(-1, ...groups);
    expect(lastGroup).toBeGreaterThanOrEqual(0);
    expect(shipped).toBeGreaterThan(lastGroup);
  });

  it('reads npm dependencies and optionalDependencies, with the deps: prefix and the shipped- branch prefix', () => {
    const { description, matchCurrentValue, ...shape } = rule;
    expect(typeof description).toBe('string');
    expect(typeof matchCurrentValue).toBe('string');
    expect(shape).toStrictEqual({
      matchManagers: ['npm'],
      matchDepTypes: ['dependencies', 'optionalDependencies'],
      commitMessagePrefix: SHIPPED_PREFIX,
      additionalBranchPrefix: SHIPPED_BRANCH,
    });
  });

  it('matches an exact version and nothing else', () => {
    const source = /^\/(.*)\/$/.exec(rule.matchCurrentValue ?? '')?.[1];
    expect(source, 'a /regex/ string').toBeDefined();
    const re = new RegExp(source!);
    for (const exact of ['1.2.3', '1.2.3-rc.1', '0.31.11'])
      expect(re.test(exact), exact).toBe(true);
    for (const other of [
      '^1.2.3',
      '~1.2.3',
      '>=1.2.3',
      'workspace:*',
      'catalog:',
      '1.2',
      '1.2.3 || 2.0.0',
    ])
      expect(re.test(other), other).toBe(false);
  });

  it('no later devkit rule sets a prefix on an exact npm dependencies pin, but the create-gco-app rule and the drizzle group', () => {
    const exact = new RegExp(/^\/(.*)\/$/.exec(rule.matchCurrentValue ?? '')?.[1] ?? '$^');
    const isCreateGcoAppRule = (r: Rule): boolean =>
      r.groupName === undefined && r.commitMessagePrefix === CGA_PREFIX;
    const offenders = DEVKIT_RULES.filter(setsPrefix)
      .filter((r) => !isCreateGcoAppRule(r) && r.groupName !== 'postgres-migrate drizzle')
      .filter((r) => r.matchManagers === undefined || r.matchManagers.includes('npm'))
      .filter(
        (r) =>
          r.matchDepTypes === undefined || r.matchDepTypes.some((t) => SHIPPED_TYPES.includes(t)),
      )
      .filter((r) => {
        // Without literal files the rule could reach any manifest; with them, read each package.json it names.
        const files = r.matchFileNames ?? [];
        if (files.length === 0 || files.some(isGlob)) return true;
        return files
          .filter((f) => f.endsWith('package.json'))
          .some((f) =>
            SHIPPED_TYPES.some((t) =>
              Object.entries(manifest(f)[t] ?? {}).some(
                ([name, value]) => namesMatch(r, name) && exact.test(value),
              ),
            ),
          );
      })
      .map((r) => r.groupName ?? r.description?.slice(0, 60) ?? '(rule)');
    expect(offenders).toEqual([]);
  });

  it('the postgres-migrate drizzle group keeps drizzle-kit and drizzle-orm in one shipped PR', () => {
    const i = only(
      DEVKIT_RULES,
      (r) => r.groupName === 'postgres-migrate drizzle',
      'the drizzle group',
    );
    const { description, ...shape } = DEVKIT_RULES[i]!;
    expect(typeof description).toBe('string');
    expect(shape).toStrictEqual({
      matchFileNames: ['tools/postgres-migrate/package.json'],
      matchPackageNames: ['drizzle-kit', 'drizzle-orm'],
      groupName: 'postgres-migrate drizzle',
      groupSlug: 'postgres-migrate-drizzle',
      commitMessagePrefix: SHIPPED_PREFIX,
      additionalBranchPrefix: SHIPPED_BRANCH,
    });
    expect(
      laterPrefixChanges(
        i,
        ['tools/postgres-migrate/package.json'],
        SHIPPED_PREFIX,
        SHIPPED_BRANCH,
      ),
    ).toEqual([]);
  });
});

describe('Renovate schedule: first-party pins on any run, third-party on Mondays', () => {
  it('the first-party pins rule groups every first-party catalog move, a major included, and merges it once green', () => {
    const i = only(
      DEVKIT_RULES,
      (r) => r.groupName === 'first-party pins',
      'the first-party pins rule',
    );
    const { description, ...shape } = DEVKIT_RULES[i]!;
    expect(typeof description).toBe('string');
    expect(shape).toStrictEqual({
      matchFileNames: [CATALOG],
      matchPackageNames: [FIRST_PARTY],
      groupName: 'first-party pins',
      groupSlug: 'first-party-pins',
      schedule: ['at any time'],
      separateMajorMinor: false,
      automerge: true,
    });
    const later = DEVKIT_RULES.slice(i + 1).filter(
      (r) =>
        overlaps(r, [CATALOG]) &&
        namesMatch(r, '@galanov-and-co/any') &&
        (r.schedule !== undefined ||
          r.separateMajorMinor !== undefined ||
          r.automerge !== undefined ||
          r.groupName !== undefined),
    );
    expect(later.map((r) => r.groupName ?? '(rule)')).toEqual([]);
  });

  it("devkit's own third-party schedule is on monday", () => {
    expect(devkit.schedule).toEqual(['on monday']);
  });
});

describe('Renovate runs: dispatched after every publish, daily, never overlapping', () => {
  for (const [file, publish] of [
    ['devkit-release.yml', 'publish-npm'],
    ['devkit-publish-manual.yml', 'publish'],
  ] as const) {
    it(`${file} dispatches an unforced run after the publish, even when a leg of it failed`, () => {
      const { doc, text } = workflow(file);
      const jobs = doc['jobs'] as Record<string, Job>;
      const job = jobs['renovate-dispatch'];
      expect(job, 'the renovate-dispatch job').toBeDefined();
      expect(job!.needs).toBe(publish);
      expect(job!.if).toBe(`\${{ !cancelled() && needs.${publish}.result != 'skipped' }}`);
      expect(job!.permissions).toStrictEqual({ actions: 'write' });
      expect(job!['runs-on']).toBe('ubuntu-latest');
      const block = text.slice(text.indexOf('\n  renovate-dispatch:'));
      expect(block.slice(0, block.indexOf('runs-on:'))).toMatch(
        /#\s*runner-class:\s*credential-bearing/,
      );
      const steps = job!.steps ?? [];
      expect(steps).toHaveLength(1);
      expect(steps[0]!.env?.['GH_REPO']).toBe('${{ github.repository }}');
      expect(steps[0]!.env?.['GH_TOKEN']).toBe('${{ github.token }}');
      expect(steps[0]!.run?.trim()).toBe('gh workflow run devkit-renovate.yml --ref main');
    });
  }

  it('devkit-renovate.yml runs one at a time, daily, never on push, and forced only when asked', () => {
    const { doc } = workflow('devkit-renovate.yml');
    expect(doc['concurrency']).toStrictEqual({ group: 'renovate', 'cancel-in-progress': false });
    const on = doc['on'] as Record<string, unknown>;
    expect(Object.keys(on).sort()).toEqual(['schedule', 'workflow_dispatch']);
    expect(on['schedule']).toStrictEqual([{ cron: '0 8 * * *' }]);
    const inputs = (on['workflow_dispatch'] as { inputs?: Record<string, Record<string, unknown>> })
      .inputs;
    expect(inputs?.['force']?.['type']).toBe('boolean');
    expect(inputs?.['force']?.['default']).toBe(false);
    const steps = ((doc['jobs'] as Record<string, Job>)['renovate']?.steps ?? []) as {
      run?: string;
      if?: string;
    }[];
    const forcing = steps.filter((s) => s.run?.includes('RENOVATE_FORCE'));
    expect(forcing).toHaveLength(1);
    expect(forcing[0]!.if).toBe('inputs.force');
    expect(forcing[0]!.run).not.toMatch(/LOG_LEVEL/);
  });
});
