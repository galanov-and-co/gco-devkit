/**
 * UNIT — how Renovate waits, when it runs, and what each of its commits releases.
 *
 * THE WAIT. The shared preset's 7-day `minimumReleaseAge` judges only the package it bumps, never
 * the siblings that package pins exactly, while pnpm's install gate judges every resolved version.
 * So the preset adds an npm rule of 8 days for everything outside `@galanov-and-co/**`, after its
 * first-party 0-day rule, and gco-devkit's own "agent vendor pins" rule, which comes later and wins
 * for its four files, carries the same 8 days. So does the `pnpm` group: the preset's rule reaches
 * its npm pins only, and the vrt-runner image's pin, read by a regex manager, would otherwise move a
 * day earlier than the other three. First-party packages keep 0 days: no later rule may give
 * `@galanov-and-co/**` a wait.
 *
 * WHEN IT RUNS. devkit's Renovate runs daily, one run at a time; no publish dispatches it
 * (gco-portfolio#236). The `first-party pins` rule opens its PR on any run, a major in the same PR,
 * with no approval wait, and a person merges it. Third-party branches open once a week. The
 * preset's window is Monday and Tuesday (UTC), because GitHub starts a consumer's Monday cron up to
 * 20 hours late. devkit's cron is daily, so its own window runs from Monday 08:00 to Tuesday 08:00
 * and holds one run. Only `force` lifts every
 * schedule. The preset's `updateNotScheduled: false` keeps a third-party branch untouched outside
 * that window unless its rebase is asked for. Every PR opens ready: PR CI runs the light checks only.
 *
 * WHAT A COMMIT RELEASES. release-please releases a component for `feat`, `fix` and `deps` commits
 * only. Every move Renovate makes inside create-gco-app commits as `deps(create-gco-app):` on a
 * `renovate/create-gco-app-` branch, and so does every group that spans create-gco-app and a devkit
 * file a test holds equal to it. A bump of an exact pin in a package's `dependencies` or
 * `optionalDependencies` commits as `deps:` on a `renovate/shipped-` branch, through the preset's
 * last rule, and drizzle-kit moves with drizzle-orm. `deps` is in both commitlint `type-enum`s.
 *
 * ONE GROUP FOR CREATE-GCO-APP'S MINORS. Each create-gco-app Renovate branch pays for a CI run of
 * its own. So devkit's first package rule, `create-gco-app non-major`, puts every manager's minor,
 * patch, digest and pin moves on its files on one branch and one run. Being first, it replaces the
 * preset's one `non-major dependencies` group on those files, and every named devkit group after it
 * keeps its own branch. The preset's `playwright` group comes before it, so it names the two
 * Playwright keys out; it leaves `golang` and first-party images out too.
 *
 * ONE GO TOOLCHAIN GROUP. `toolchain-alignment.test.ts` holds every `golang:` tag to the scaffold
 * go.mod's `go` line and postgres-migrate's `toolchain` line to it too, so the `go toolchain` group
 * moves all four on one branch: the golang tags, the `go` line (`rangeStrategy: bump`, since the
 * gomod manager never moves it otherwise) and the program's `toolchain` line. A custom manager reads
 * the tags from go.dev, not Docker Hub, so the release-age gate picks one version for all four.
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

import { execFileSync } from 'node:child_process';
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
  matchDepNames?: string[];
  matchCurrentValue?: string;
  rangeStrategy?: string;
  groupName?: string;
  groupSlug?: string;
  minimumReleaseAge?: string;
  commitMessagePrefix?: string;
  additionalBranchPrefix?: string;
  matchUpdateTypes?: string[];
  schedule?: string[];
  separateMajorMinor?: boolean;
  automerge?: boolean;
  prBodyNotes?: string[];
  dependencyDashboardApproval?: boolean;
  draftPR?: boolean;
  prConcurrentLimit?: number;
  prHourlyLimit?: number;
  enabled?: boolean;
}

interface CustomManager {
  [key: string]: unknown;
  customType?: string;
  description?: string;
  managerFilePatterns?: string[];
  matchStrings?: string[];
  depNameTemplate?: string;
  datasourceTemplate?: string;
}

interface RenovateConfig {
  schedule?: string[];
  draftPR?: boolean;
  updateNotScheduled?: boolean;
  rebaseWhen?: string;
  automerge?: boolean;
  platformAutomerge?: boolean;
  prConcurrentLimit?: number;
  prHourlyLimit?: number;
  vulnerabilityAlerts?: Record<string, unknown>;
  packageRules: Rule[];
  customManagers?: CustomManager[];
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

/**
 * Whether rule `r` can name `name`, erring towards yes: a glob through minimatch, `/…/flags` as a regex, a rule naming
 * nothing names every package, and a negation counts as reaching every name it does not exclude.
 */
const canName = (r: Rule, name: string): boolean =>
  r.matchPackageNames === undefined ||
  r.matchPackageNames.some((p) => {
    if (p.startsWith('!')) return !minimatch(name, p.slice(1));
    const regex = /^\/(.+)\/([a-z]*)$/.exec(p);
    return regex ? new RegExp(regex[1]!, regex[2]).test(name) : minimatch(name, p);
  });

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

  const pnpmGroup = (): number => only(DEVKIT_RULES, (r) => r.groupName === 'pnpm', 'the "pnpm" group');

  it('the "pnpm" group holds every pnpm pin 8 days, the regex-managed one included', () => {
    const group = DEVKIT_RULES[pnpmGroup()]!;
    expect(group.matchManagers, 'every manager, the regex one included').toBeUndefined();
    expect(group.minimumReleaseAge).toBe('8 days');
    const later = DEVKIT_RULES.slice(pnpmGroup() + 1)
      .filter(
        (r) =>
          r.minimumReleaseAge !== undefined &&
          canName(r, 'pnpm') &&
          overlaps(r, group.matchFileNames ?? []),
      )
      .map((r) => r.groupName ?? r.description?.slice(0, 60) ?? '(rule)');
    expect(later).toEqual([]);
  });

  it('the "pnpm" group names every file that pins pnpm, and they all pin one version', () => {
    const group = DEVKIT_RULES[pnpmGroup()]!;
    const git = (...args: string[]): string[] =>
      execFileSync('git', args, { cwd: DEVKIT_ROOT, encoding: 'utf-8' })
        .split('\n')
        .filter((rel) => rel !== '');
    const packageManagerOf = (rel: string): string =>
      readJson<{ packageManager?: string }>(rel).packageManager ?? '';
    const pinning = git('ls-files', '*package.json').filter((rel) =>
      packageManagerOf(rel).startsWith('pnpm@'),
    );
    const baking = git('grep', '-l', '^ARG PNPM_VERSION=');
    expect(baking).toEqual(['packages/vrt-runner/Dockerfile']);
    expect([...(group.matchFileNames ?? [])].sort()).toEqual([...pinning, ...baking].sort());
    const versions = new Set([
      ...pinning.map((rel) => /^pnpm@([^+]+)/.exec(packageManagerOf(rel))?.[1]),
      ...baking.map((rel) => /^ARG PNPM_VERSION=(\S+)$/m.exec(readText(rel))?.[1]),
    ]);
    expect([...versions]).toHaveLength(1);
  });

  it("the \"pnpm\" group's PR says what to re-measure on the new pnpm before merging", () => {
    const notes = (DEVKIT_RULES[pnpmGroup()]!.prBodyNotes ?? []).join('\n');
    expect(notes).toContain('ERR_PNPM_NO_MATURE_MATCHING_VERSION');
    expect(notes).toContain('PARSED_PNPM_VERSION');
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
      name: 'typescript-eslint',
      slug: 'typescript-eslint',
      names: ['typescript-eslint', '@typescript-eslint/parser'],
      files: [CATALOG, 'pnpm-workspace.yaml'],
    },
    {
      name: 'cloudflare workers',
      slug: 'cloudflare-workers',
      names: [
        '@astrojs/cloudflare',
        '@cloudflare/vite-plugin',
        'wrangler',
        '@cloudflare/workers-types',
      ],
      files: [CATALOG],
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
      files: [
        CATALOG,
        'packages/i18n/package.json',
        'tools/i18n-cli/package.json',
        'configs/renovate/default.json',
      ],
    },
    {
      name: 'openapi-toolkit pins',
      slug: 'openapi-toolkit-pins',
      names: ['orval', '@redocly/cli', 'tsx'],
      files: [CATALOG, 'packages/openapi-toolkit/package.json'],
    },
    {
      name: 'pnpm',
      slug: 'pnpm',
      names: ['pnpm'],
      files: [
        'package.json',
        'packages/i18n/probe-engines/package.json',
        `${CGA}/dependencies/package-manager/package.json`,
        'packages/vrt-runner/Dockerfile',
      ],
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

  it("a regex manager reads the vrt-runner image's pnpm, at the scaffold's version", () => {
    // Renovate's dockerfile manager reads image references, not build arguments, so this manager is what lets
    // the "pnpm" group move the ARG with the scaffold's pin.
    const dockerfile = 'packages/vrt-runner/Dockerfile';
    const managers = (devkit.customManagers ?? []).filter((m) =>
      (m.managerFilePatterns ?? []).some((p) =>
        new RegExp(p.replace(/^\/|\/$/g, '')).test(dockerfile),
      ),
    );
    expect(managers).toHaveLength(1);
    const manager = managers[0]!;
    expect(manager.datasourceTemplate).toBe('npm');
    expect(manager.depNameTemplate).toBe('pnpm');
    const captured = (manager.matchStrings ?? []).map(
      (m) => new RegExp(m).exec(readText(dockerfile))?.groups?.['currentValue'],
    );
    const scaffold = readJson<{ packageManager: string }>(
      `${CGA}/dependencies/package-manager/package.json`,
    );
    expect(captured).toEqual([/^pnpm@([^+]+)/.exec(scaffold.packageManager)?.[1]]);
  });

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

describe('Renovate group: create-gco-app non-major comes first and stays narrow', () => {
  const NAME = 'create-gco-app non-major';
  const PATHS = [
    `${CGA}/dependencies/**`,
    `${CGA}/templates/**`,
    `${CGA}/src/dependencies/toolchain.ts`,
  ];
  const UPDATE_TYPES = ['minor', 'patch', 'digest', 'pin'];
  /** Every named devkit group: each comes after the create-gco-app group and keeps its own branch. */
  const NAMED = [
    'expo-sdk',
    'agent vendor pins',
    'agent pi pins',
    'goose',
    'renovate',
    'first-party pins',
    'prettier',
    'typescript-eslint',
    'cloudflare workers',
    'formatjs',
    'openapi-toolkit pins',
    'pnpm',
    'postgres-migrate drizzle',
    'go toolchain',
    'golangci-lint',
  ];
  const group = (): number =>
    only(DEVKIT_RULES, (r) => r.groupName === NAME, `the "${NAME}" group`);
  const sorted = (xs: string[] | undefined): string[] | undefined => xs && [...xs].sort();

  it("is devkit's first package rule", () => {
    expect(group()).toBe(0);
  });

  it('matches every manager on create-gco-app files, non-major only, golang, first-party images and Playwright out', () => {
    const { description, ...shape } = DEVKIT_RULES[group()]!;
    expect(typeof description).toBe('string');
    expect({
      ...shape,
      matchFileNames: sorted(shape.matchFileNames),
      matchPackageNames: sorted(shape.matchPackageNames),
      matchUpdateTypes: sorted(shape.matchUpdateTypes),
    }).toStrictEqual({
      matchFileNames: sorted(PATHS),
      matchPackageNames: sorted([
        '!golang',
        '!ghcr.io/galanov-and-co/**',
        '!@playwright/test',
        '!playwright-core',
      ]),
      matchUpdateTypes: sorted(UPDATE_TYPES),
      groupName: NAME,
      automerge: false,
      groupSlug: 'non-major',
    });
  });

  it("replaces the preset's one non-major group, which comes before it, and names the preset's Playwright keys out", () => {
    const i = only(
      PRESET_RULES,
      (r) => r.groupName === 'non-major dependencies',
      "the preset's non-major group",
    );
    expect(PRESET_RULES[i]!.matchManagers, 'every manager').toBeUndefined();
    expect(i).toBeLessThan(PRESET_RULES.length);
    // Every other preset group names a manager and packages; only Playwright's can match a catalog minor.
    const playwright = only(
      PRESET_RULES,
      (r) => r.groupName === 'playwright',
      "the preset's playwright group",
    );
    for (const name of PRESET_RULES[playwright]!.matchPackageNames ?? []) {
      expect(DEVKIT_RULES[group()]!.matchPackageNames).toContain(`!${name}`);
    }
  });

  it('every named devkit group comes after it, with its own groupName', () => {
    const c = group();
    const named = DEVKIT_RULES.flatMap((r, i) =>
      r.groupName !== undefined && i !== c ? [[i, r.groupName] as const] : [],
    );
    // A group may span several rules (expo-sdk has two); each of them comes after it.
    for (const [i, name] of named) expect(i, name).toBeGreaterThan(c);
    expect([...new Set(named.map(([, n]) => n))].sort()).toEqual([...NAMED].sort());
  });

  it('the go toolchain group moves every golang tag, the scaffold go line and the program toolchain line together', () => {
    const c = group();
    const rules = DEVKIT_RULES.flatMap((r, i) =>
      r.groupName === 'go toolchain' ? [[i, r] as const] : [],
    );
    expect(rules.map(([i]) => i > c)).toEqual([true, true]);
    const shapes = rules.map(([, r]) => {
      const { description, ...shape } = r;
      expect(typeof description).toBe('string');
      return shape;
    });
    const pfx = { commitMessagePrefix: CGA_PREFIX, additionalBranchPrefix: CGA_BRANCH };
    expect(shapes).toStrictEqual([
      {
        matchManagers: ['custom.regex', 'gomod'],
        matchFileNames: [`${CGA}/templates/**`, `${CGA}/dependencies/go/go.mod`],
        matchDepNames: ['golang', 'go'],
        rangeStrategy: 'bump',
        groupName: 'go toolchain',
        groupSlug: 'go-toolchain',
        automerge: false,
        ...pfx,
      },
      {
        matchManagers: ['gomod'],
        matchFileNames: ['tools/postgres-migrate/go/go.mod'],
        matchDepTypes: ['toolchain'],
        groupName: 'go toolchain',
        groupSlug: 'go-toolchain',
        automerge: false,
        ...pfx,
      },
    ]);
    // The create-gco-app group still leaves golang to this one.
    expect(DEVKIT_RULES[c]!.matchPackageNames).toContain('!golang');
    // No rule after the group disables, regroups, re-ranges or re-gates any of the four lines it moves.
    const last = rules.at(-1)![0];
    const members: { managers: string[]; files: string[]; dep: string; depType?: string }[] = [
      { managers: ['dockerfile', 'custom.regex'], files: [`${CGA}/templates/**`], dep: 'golang' },
      {
        managers: ['gomod'],
        files: [`${CGA}/dependencies/go/go.mod`],
        dep: 'go',
        depType: 'golang',
      },
      {
        managers: ['gomod'],
        files: ['tools/postgres-migrate/go/go.mod'],
        dep: 'go',
        depType: 'toolchain',
      },
    ];
    const reaches = (r: Rule): boolean =>
      members.some(
        (m) =>
          (r.matchManagers === undefined || r.matchManagers.some((x) => m.managers.includes(x))) &&
          overlaps(r, m.files) &&
          (m.depType === undefined ||
            r.matchDepTypes === undefined ||
            r.matchDepTypes.includes(m.depType)) &&
          namesMatch(r, m.dep) &&
          (r.matchDepNames === undefined || r.matchDepNames.includes(m.dep)),
      );
    const later = DEVKIT_RULES.slice(last + 1).filter(
      (r) =>
        (r.enabled !== undefined ||
          r.groupName !== undefined ||
          r.rangeStrategy !== undefined ||
          r.minimumReleaseAge !== undefined) &&
        reaches(r),
    );
    expect(later.map((r) => r.groupName ?? r.description?.slice(0, 60) ?? '(rule)')).toEqual([]);
    expect(
      laterPrefixChanges(
        last,
        [`${CGA}/dependencies/go/go.mod`, 'tools/postgres-migrate/go/go.mod'],
        CGA_PREFIX,
        CGA_BRANCH,
      ),
    ).toEqual([]);
  });

  it('reads the golang tags from go.dev through a custom manager, with the dockerfile manager off for them', () => {
    const managers = (devkit.customManagers ?? []).filter((m) => m.depNameTemplate === 'golang');
    expect(managers).toHaveLength(1);
    const { description, ...shape } = managers[0]!;
    expect(typeof description).toBe('string');
    expect(shape).toStrictEqual({
      customType: 'regex',
      managerFilePatterns: ['/^tools/create-gco-app/templates/.+/Dockerfile\\.eta$/'],
      matchStrings: ['FROM\\s+(?:--\\S+\\s+)*golang:(?<currentValue>\\d+\\.\\d+\\.\\d+)-alpine'],
      depNameTemplate: 'golang',
      datasourceTemplate: 'golang-version',
    });
    // It reads every golang tag in the templates, and captures the version without `-alpine`.
    const files = new RegExp(shape.managerFilePatterns![0]!.slice(1, -1));
    const tag = new RegExp(shape.matchStrings![0]!, 'g');
    const goLine = /^go (\S+)$/m.exec(readText(`${CGA}/dependencies/go/go.mod`))?.[1];
    for (const rel of ['components/go/Dockerfile.eta', 'databases/postgres/Dockerfile.eta']) {
      const file = `${CGA}/templates/${rel}`;
      expect(files.test(file), file).toBe(true);
      const captured = [...readText(file).matchAll(tag)].map((m) => m.groups?.['currentValue']);
      expect(captured, file).toEqual([goLine]);
    }
    // The dockerfile manager leaves the template tags to it, before the group.
    const off = only(
      DEVKIT_RULES,
      (r) =>
        r.enabled === false &&
        r.matchManagers?.includes('dockerfile') === true &&
        r.matchDepNames?.includes('golang') === true,
      'the rule that turns the dockerfile manager off for golang',
    );
    const { description: offDescription, ...offShape } = DEVKIT_RULES[off]!;
    expect(typeof offDescription).toBe('string');
    expect(offShape).toStrictEqual({
      matchManagers: ['dockerfile'],
      matchFileNames: [`${CGA}/templates/**`],
      matchDepNames: ['golang'],
      enabled: false,
    });
    expect(off).toBeLessThan(DEVKIT_RULES.findIndex((r) => r.groupName === 'go toolchain'));
  });

  it('takes the create-gco-app prefixes from the deps rule after it, and sets none itself', () => {
    const r = DEVKIT_RULES[group()]!;
    expect(setsPrefix(r)).toBe(false);
    const deps = only(
      DEVKIT_RULES,
      (x) => x.groupName === undefined && x.commitMessagePrefix !== undefined,
      "devkit's create-gco-app rule",
    );
    expect(deps).toBeGreaterThan(group());
    expect(DEVKIT_RULES[deps]!.additionalBranchPrefix).toBe(CGA_BRANCH);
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
      automerge: false,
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

describe('Renovate schedule: first-party pins on any run, third-party once a week', () => {
  it('the first-party pins rule groups every first-party catalog move, a major included, with no approval wait and no automerge', () => {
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
      dependencyDashboardApproval: false,
      automerge: false,
      prConcurrentLimit: 0,
      prHourlyLimit: 0,
    });
    const later = DEVKIT_RULES.slice(i + 1).filter(
      (r) =>
        overlaps(r, [CATALOG]) &&
        namesMatch(r, '@galanov-and-co/any') &&
        (r.schedule !== undefined ||
          r.separateMajorMinor !== undefined ||
          r.automerge !== undefined ||
          r.dependencyDashboardApproval !== undefined ||
          r.draftPR !== undefined ||
          r.prConcurrentLimit !== undefined ||
          r.prHourlyLimit !== undefined ||
          r.groupName !== undefined),
    );
    expect(later.map((r) => r.groupName ?? '(rule)')).toEqual([]);
  });

  it("devkit's window holds one daily run, and it sets no draft or rebase key of its own", () => {
    expect(devkit.schedule).toEqual(['* 8-23 * * 1', '* 0-7 * * 2']);
    for (const key of [
      'draftPR',
      'updateNotScheduled',
      'vulnerabilityAlerts',
      'rebaseWhen',
    ] as const) {
      expect(devkit[key], key).toBeUndefined();
    }
    expect(DEVKIT_RULES.filter((r) => r.draftPR !== undefined).map((r) => r.groupName)).toEqual([]);
  });

  it("the preset's third-party window is Monday and Tuesday; branches stay untouched outside it", () => {
    expect(preset.schedule).toEqual(['* * * * 1,2']);
    expect(preset.updateNotScheduled).toBe(false);
    expect(preset.rebaseWhen).toBe('conflicted');
    const presetKeys = JSON.stringify(preset);
    for (const key of ['draftPR', 'vulnerabilityAlerts'])
      expect(presetKeys).not.toContain(`"${key}"`);
    // A scaffold's workflow runs on the day the preset's window opens; GitHub may start it a day later.
    const { on } = parseYaml(
      readText(`${CGA}/templates/.github/workflows/common/renovate.yml`),
    ) as {
      on: { schedule: unknown };
    };
    expect(on.schedule).toEqual([{ cron: '0 8 * * 1' }]);
  });

  // Any other `schedule` or `timezone` moves the window: on a rule, on a manager block such as
  // `npm`, on an update-type block such as `minor`, or through an `extends` entry, so those
  // lists are exact, in the preset, the scaffold template and gco-devkit's own file.
  it("the preset, the scaffold template and devkit's file set exactly these window keys", () => {
    const windowKeys = (rel: string): string[] => {
      const found: string[] = [];
      JSON.parse(readText(rel), (key: string, value: unknown) => {
        if (key === 'schedule' || key === 'timezone' || key === 'extends') {
          found.push(`${key}: ${JSON.stringify(value)}`);
        }
        return value;
      });
      return found.sort();
    };
    expect(windowKeys('configs/renovate/default.json')).toEqual([
      'extends: ["config:recommended",":dependencyDashboard","group:monorepos"]',
      'schedule: ["* * * * 1,2"]',
      'schedule: ["at any time"]',
      'timezone: "UTC"',
    ]);
    expect(
      PRESET_RULES.filter((r) => r.schedule !== undefined).map((r) => r.matchPackageNames),
    ).toEqual([['@galanov-and-co/check-stale-overrides']]);
    expect(windowKeys('tools/create-gco-app/templates/root/renovate.json')).toEqual([
      'extends: ["local>galanov-and-co/gco-devkit//configs/renovate/default"]',
    ]);
    expect(windowKeys('renovate.json')).toEqual([
      'extends: ["local>galanov-and-co/gco-devkit//configs/renovate/default"]',
      'schedule: ["* 8-23 * * 1","* 0-7 * * 2"]',
      'schedule: ["at any time"]',
    ]);
  });
});

// The owner's guarantee (gco-portfolio#236): a weekly batch never brings back a pile of open bot PRs
// running CI. One group merges itself; the rest wait for a person, and none may pile up.
describe('Renovate volume: one automerged non-major group, no rebase churn, a hard PR cap', () => {
  const template = readJson<RenovateConfig>(`${CGA}/templates/root/renovate.json`);
  const rules = [...PRESET_RULES, ...DEVKIT_RULES, ...(template.packageRules ?? [])];

  it('the preset leaves the merge to devkit-merge-updates.yml, rebases only on a conflict and caps open PRs at 3', () => {
    expect(preset.automerge).toBe(false);
    expect(preset.platformAutomerge).toBe(false);
    expect(preset.rebaseWhen).toBe('conflicted');
    expect(preset.prConcurrentLimit).toBe(3);
    // Renovate's default hourly limit stays: no file sets it outside the first-party pins rule.
    for (const config of [preset, devkit, template]) {
      expect(config.prHourlyLimit).toBeUndefined();
      expect(JSON.stringify(config)).not.toContain(':disableRateLimiting');
    }
    for (const key of [
      'automerge',
      'platformAutomerge',
      'rebaseWhen',
      'prConcurrentLimit',
    ] as const) {
      expect(devkit[key], key).toBeUndefined();
      expect(template[key], key).toBeUndefined();
    }
  });

  it("only the preset's non-major group automerges; every other group sets automerge: false", () => {
    // A rule's `automerge` carries over to a later rule that regroups the same update, so each
    // group after the non-major one turns it off itself.
    const groups = rules.filter((r) => r.groupName);
    expect(groups.filter((r) => r.automerge === true).map((r) => r.groupName)).toEqual([
      'non-major dependencies',
    ]);
    expect(groups.filter((r) => typeof r.automerge !== 'boolean').map((r) => r.groupName)).toEqual(
      [],
    );
    const nonMajor = only(
      PRESET_RULES,
      (r) => r.groupName === 'non-major dependencies',
      'non-major group',
    );
    expect(PRESET_RULES[nonMajor]?.matchUpdateTypes).toEqual(['minor', 'patch', 'pin', 'digest']);
    // No ungrouped rule turns automerge on: a major stays behind approval and a person merges it.
    expect(rules.filter((r) => !r.groupName && r.automerge === true)).toEqual([]);
  });
});

describe('Renovate runs: daily, never overlapping, never dispatched by a publish', () => {
  // gco-portfolio#236: a dispatch after every publish ran the first-party pins branch 277 times in a week.
  for (const file of ['devkit-release.yml', 'devkit-publish-manual.yml']) {
    it(`${file} starts no Renovate run`, () => {
      const { doc, text } = workflow(file);
      expect(Object.keys(doc['jobs'] as Record<string, Job>)).not.toContain('renovate-dispatch');
      expect(text).not.toContain('devkit-renovate.yml');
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

describe('Renovate retries once, in the same job, after a run that aborted', () => {
  interface Step {
    id?: string;
    name?: string;
    if?: string;
    uses?: string;
    run?: string;
    with?: Record<string, unknown>;
    env?: Record<string, unknown>;
  }
  const RESULT_SCRIPT = 'node tools/create-gco-app/scripts/renovate-run-result.mjs';
  const RETRY_IF = "${{ !cancelled() && steps.result.outputs.aborted == 'true' }}";
  const renovateJob = (): Record<string, unknown> & { steps: Step[] } =>
    (
      workflow('devkit-renovate.yml').doc['jobs'] as Record<
        string,
        Record<string, unknown> & { steps: Step[] }
      >
    )['renovate']!;
  const actionSteps = (steps: Step[]): number[] =>
    steps.flatMap((s, i) => (s.uses?.startsWith('renovatebot/github-action@') ? [i] : []));
  const resultSteps = (steps: Step[]): number[] =>
    steps.flatMap((s, i) => (s.run?.includes('renovate-run-result.mjs') ? [i] : []));

  it("passes Renovate's log out at info, to a lowercase /tmp path, under the RENOVATE_ prefix the action passes", () => {
    const { steps } = renovateJob();
    const [first] = actionSteps(steps);
    const env = steps[first!]!.env ?? {};
    const file = env['RENOVATE_LOG_FILE'];
    expect(typeof file).toBe('string');
    expect(file).toMatch(/^\/tmp\/[^/]+$/);
    // Renovate lowercases the value it reads, so an uppercase path names a file nobody reads.
    expect(file).toBe((file as string).toLowerCase());
    expect(env['RENOVATE_LOG_FILE_LEVEL']).toBe('info');
    // The action's default env-regex passes RENOVATE_* into the container; a bare LOG_FILE stays outside.
    expect(
      Object.keys(env).filter((k) => k.includes('LOG_FILE') && !k.startsWith('RENOVATE_')),
    ).toEqual([]);
  });

  it('reads the result after the Renovate step, retries on an abort with the same inputs, and reads the retry', () => {
    const { steps } = renovateJob();
    const actions = actionSteps(steps);
    expect(actions).toHaveLength(2);
    const [run, retry] = actions as [number, number];
    const results = resultSteps(steps);
    expect(results).toEqual([run + 1, retry + 1]);
    expect(retry).toBe(run + 2);
    const file = steps[run]!.env?.['RENOVATE_LOG_FILE'];
    const [first, second] = [steps[run + 1]!, steps[retry + 1]!];
    expect(first.id).toBe('result');
    expect(first.if).toBe('${{ !cancelled() }}');
    expect(first.run?.trim()).toBe(`${RESULT_SCRIPT} ${String(file)}`);
    expect(first.env?.['RETRY']).toBeUndefined();
    expect(steps[retry]!.name).toBe('Retry Renovate once');
    expect(steps[retry]!.if).toBe(RETRY_IF);
    expect(second.if).toBe(RETRY_IF);
    expect(second.run?.trim()).toBe(`${RESULT_SCRIPT} ${String(file)}`);
    expect(second.env).toStrictEqual({ RETRY: 'true' });
  });

  it("the retry runs the Renovate step's action, version, with: and env: unchanged", () => {
    const { steps } = renovateJob();
    const [run, retry] = actionSteps(steps) as [number, number];
    expect(steps[retry]!.uses).toBe(steps[run]!.uses);
    expect(steps[retry]!.with).toStrictEqual(steps[run]!.with);
    expect(steps[retry]!.env).toStrictEqual(steps[run]!.env);
  });

  it('the force step comes before both Renovate steps, so the retry runs forced when the run is', () => {
    const { steps } = renovateJob();
    const force = steps.findIndex((s) => s.run?.includes('RENOVATE_FORCE'));
    expect(force).toBeGreaterThanOrEqual(0);
    for (const i of actionSteps(steps)) expect(force).toBeLessThan(i);
  });

  it('holds no actions scope anywhere in the file: the retry dispatches nothing', () => {
    const { doc, text } = workflow('devkit-renovate.yml');
    expect(text).not.toMatch(/^\s*actions:/m);
    expect(Object.keys((doc['permissions'] as Record<string, unknown>) ?? {})).not.toContain(
      'actions',
    );
    expect(renovateJob()['permissions']).toBeUndefined();
  });

  it("the Renovate job's budget is 30 minutes, with its sample recorded at the declaration", () => {
    const { text } = workflow('devkit-renovate.yml');
    expect(renovateJob()['timeout-minutes']).toBe(30);
    const declaration = text.slice(0, text.indexOf('timeout-minutes:'));
    const comment = declaration.slice(declaration.lastIndexOf('runs-on:'));
    expect(comment).toMatch(/n = 12/);
    expect(comment).toMatch(/2026-08-31 to 2026-11-23/);
    expect(comment).toMatch(/626 s/);
    expect(comment).toMatch(/905 s/);
    expect(comment).toMatch(/903 s/);
  });

  it("the scaffold template's Renovate job allows 30 minutes, with its sample at the declaration", () => {
    const text = readText(`${CGA}/templates/.github/workflows/common/renovate.yml`);
    const jobs = (parseYaml(text) as { jobs: Record<string, Record<string, unknown>> }).jobs;
    expect(jobs['renovate']?.['timeout-minutes']).toBe(30);
    const declaration = text.slice(0, text.indexOf('timeout-minutes:'));
    const comment = declaration.slice(declaration.lastIndexOf('runs-on:'));
    expect(comment).toMatch(/n = 3/);
    expect(comment).toMatch(/2026-11-22 and 2026-11-23/);
    expect(comment).toMatch(/2 x 15/);
  });
});
