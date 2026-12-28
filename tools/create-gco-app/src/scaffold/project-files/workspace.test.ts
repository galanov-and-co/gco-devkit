/**
 * `ensureDependencyOverrides` — the `add` path's writer for the
 * `DEPENDENCY_OVERRIDES` floors (gco-devkit#593). `create` renders the ones
 * its components and databases call for into `pnpm-workspace.yaml`; `add`
 * amends the YAML document and never re-renders, so the first component or
 * database that calls for a floor needs this to bring it. The create-then-add rows live in
 * `create.integration.test.ts`; these pin the amender's edges on hand-written
 * workspaces, asserted as whole files.
 */
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import semver from 'semver';
import { describe, expect, it } from 'vitest';
import { type DependencyOverride, overridesFor } from '../../dependencies/sources.js';
import { getDependencySources } from '../../dependencies/sources.js';
import { NEEDED_FLOORS } from '../../dependencies/needed-floors.js';
import { applyCatalogPlan, ensureDependencyOverrides, planCatalog } from './workspace.js';

/** A worker calls for ESLint's minimatch floors; see `overridesFor`. */
const WORKER = [{ type: 'worker' }];
const WORKER_FLOORS = overridesFor(WORKER, []);
/** The floor the edge rows below write by hand, in a project's own spelling. */
const EDITED = 'eslint@10>minimatch';

function render(overrides: readonly DependencyOverride[]): string {
  return overrides
    .map((o) => `  # ${o.reason}\n  # RETIRE: ${o.expiry}\n  '${o.selector}': ${o.floor}\n`)
    .join('');
}

const RENDERED_ENTRY = render(WORKER_FLOORS);

const I18N = '@galanov-and-co/i18n';
/** i18n's needed floor and its release line: the rows below spell i18n's ranges from them, not from a fixed major. */
const I18N_FLOOR = NEEDED_FLOORS[I18N]!;
const I18N_LINE = semver.major(I18N_FLOOR);
const I18N_CLI = '@galanov-and-co/i18n-cli';
/** i18n-cli's release line: its rows below are spelled from it, so a floor raised to a new major moves no row. */
const I18N_CLI_LINE = semver.major(NEEDED_FLOORS[I18N_CLI]!);
/** A package whose floor is the first release of its line, whichever has one now. */
const FIRST_OF_LINE = Object.keys(NEEDED_FLOORS).find((name) => NEEDED_FLOORS[name]!.endsWith('.0.0'))!;
const FIRST_LINE = semver.major(NEEDED_FLOORS[FIRST_OF_LINE]!);

/** The worker's floors other than {@link EDITED}, as bare `'selector': floor` lines at this indent. */
function otherFloors(indent: string): string {
  return WORKER_FLOORS.filter((o) => o.selector !== EDITED)
    .map((o) => `${indent}'${o.selector}': ${o.floor}\n`)
    .join('');
}

async function workspaceWith(content: string): Promise<{ root: string; wsPath: string }> {
  const root = await mkdtemp(path.join(tmpdir(), 'cga-ws-overrides-'));
  const wsPath = path.join(root, 'pnpm-workspace.yaml');
  await writeFile(wsPath, content, 'utf-8');
  return { root, wsPath };
}

describe('ensureDependencyOverrides', () => {
  it('appends an overrides block to a workspace that has none', async () => {
    const { root, wsPath } = await workspaceWith('packages:\n  - e2e\n');

    await ensureDependencyOverrides(root, WORKER, []);

    expect(await readFile(wsPath, 'utf-8')).toBe(
      `packages:\n  - e2e\noverrides:\n${RENDERED_ENTRY}`,
    );
  });

  // `overrides:` with nothing under it parses as a null value, not a missing
  // key and not a mapping. It is an empty block a person left behind, so it is
  // filled rather than refused.
  it('fills an overrides key that has nothing under it', async () => {
    const { root, wsPath } = await workspaceWith('packages:\n  - e2e\noverrides:\n');

    await ensureDependencyOverrides(root, WORKER, []);

    expect(await readFile(wsPath, 'utf-8')).toBe(
      `packages:\n  - e2e\noverrides:\n${RENDERED_ENTRY}`,
    );
  });

  it('adds the floor beside existing link: entries, keeping them and their comment', async () => {
    const original =
      'packages:\n  - e2e\n' +
      'overrides:\n' +
      '  # linked by scaffold:dev\n' +
      '  "@galanov-and-co/issues": link:../issues\n';
    const { root, wsPath } = await workspaceWith(original);

    await ensureDependencyOverrides(root, WORKER, []);

    expect(await readFile(wsPath, 'utf-8')).toBe(`${original}${RENDERED_ENTRY}`);
  });

  it("leaves a project's own edit of the floor alone, byte for byte", async () => {
    const original = `packages:\n  - e2e\noverrides:\n  '${EDITED}': ^11.1.0\n${otherFloors('  ')}`;
    const { root, wsPath } = await workspaceWith(original);

    await ensureDependencyOverrides(root, WORKER, []);

    expect(await readFile(wsPath, 'utf-8')).toBe(original);
  });

  // The file is not rewritten at all when nothing is missing, not merely
  // re-serialised: a YAML round trip is not byte-stable (four-space indents
  // become two, stacked blank lines collapse), so a pass that always wrote would
  // reformat a project's hand-kept workspace on every `add`.
  it('does not rewrite a workspace that already carries every floor, however it is formatted', async () => {
    const original = `packages:\n    - e2e\n\n\noverrides:\n    '${EDITED}':   ^11.0.10\n${otherFloors('    ')}`;
    const { root, wsPath } = await workspaceWith(original);

    await ensureDependencyOverrides(root, WORKER, []);

    expect(await readFile(wsPath, 'utf-8')).toBe(original);
  });

  it('writes nothing for a project with no components and no databases', async () => {
    const original = 'packages:\n  - e2e\n';
    const { root, wsPath } = await workspaceWith(original);

    await ensureDependencyOverrides(root, [], []);

    expect(await readFile(wsPath, 'utf-8')).toBe(original);
  });

  // gco-devkit#1172: the D1 package lints with ESLint 10, so the first D1
  // database of a root-only project brings ESLint's minimatch floors.
  it('appends the floors for a project whose only resource is a d1 database', async () => {
    const { root, wsPath } = await workspaceWith('packages:\n  - e2e\n');

    await ensureDependencyOverrides(root, [], [{ type: 'd1' }]);

    const expected = overridesFor([], [{ type: 'd1' }]);
    expect(expected.map((o) => o.selector)).toContain(EDITED);
    expect(await readFile(wsPath, 'utf-8')).toBe(
      `packages:\n  - e2e\noverrides:\n${render(expected)}`,
    );
  });

  // gco-devkit#1172: the Postgres package lints with ESLint 10.
  it('appends the ESLint minimatch floors for a project whose only resource is a postgres database', async () => {
    const { root, wsPath } = await workspaceWith('packages:\n  - e2e\n');

    await ensureDependencyOverrides(root, [], [{ type: 'postgres' }]);

    const expected = overridesFor([], [{ type: 'postgres' }]);
    expect(expected.map((o) => o.selector)).toContain(EDITED);
    expect(await readFile(wsPath, 'utf-8')).toBe(
      `packages:\n  - e2e\noverrides:\n${render(expected)}`,
    );
  });

  it('is idempotent: a second call writes nothing', async () => {
    const { root, wsPath } = await workspaceWith('packages:\n  - e2e\n');
    await ensureDependencyOverrides(root, WORKER, []);
    const once = await readFile(wsPath, 'utf-8');

    await ensureDependencyOverrides(root, WORKER, []);

    expect(await readFile(wsPath, 'utf-8')).toBe(once);
  });
});

/**
 * `planCatalog` and `applyCatalogPlan` — what `add` writes into a project's default catalog for the `catalog:` names
 * the files it writes name.
 */
describe('planCatalog and applyCatalogPlan', () => {
  const pin = async (name: string): Promise<string> => {
    const value = (await getDependencySources()).catalog[name];
    if (value === undefined) throw new Error(`the scaffold catalog has no ${name}`);
    return value;
  };
  const major = (version: string): number => Number(version.split('.')[0]);
  /**
   * The scaffold's pin of `name`, for a case that expects `add` to raise an entry to it: the pin must be on the needed
   * floor's release line. A pin past that line fails here first, and the floor may then be stale: check its rows in
   * `first-party-floors.test.ts`.
   */
  const pinOnFloorLine = async (name: string): Promise<string> => {
    const value = await pin(name);
    expect(semver.satisfies(value, `^${NEEDED_FLOORS[name]}`), `${name} ${value} is off its floor's line`).toBe(true);
    return value;
  };

  it("writes a missing name at the scaffold's value, a scoped one single-quoted, each in name order", async () => {
    const { root, wsPath } = await workspaceWith(
      "packages:\n  - e2e\ncatalog:\n  '@galanov-and-co/agent': 1.0.0\n  zod: ^4.0.0\n",
    );

    const plan = await planCatalog(root, ['vitest', '@galanov-and-co/d1-migrate']);
    await applyCatalogPlan(root, plan);

    const [d1, vitest] = [await pin('@galanov-and-co/d1-migrate'), await pin('vitest')];
    expect(plan.refusals).toEqual([]);
    expect(plan.changes).toEqual([
      { name: 'vitest', range: vitest },
      { name: '@galanov-and-co/d1-migrate', range: d1 },
    ]);
    expect(await readFile(wsPath, 'utf-8')).toBe(
      "packages:\n  - e2e\ncatalog:\n  '@galanov-and-co/agent': 1.0.0\n" +
        `  '@galanov-and-co/d1-migrate': ${d1}\n  vitest: ${vitest}\n  zod: ^4.0.0\n`,
    );
  });

  it('adds a catalog to a workspace that has none', async () => {
    const { root, wsPath } = await workspaceWith('packages:\n  - e2e\n');

    await applyCatalogPlan(root, await planCatalog(root, ['vitest']));

    expect(await readFile(wsPath, 'utf-8')).toBe(`packages:\n  - e2e\ncatalog:\n  vitest: ${await pin('vitest')}\n`);
  });

  // Each range admits a release below i18n's needed floor: a prerelease on the floor's line, or a release on the line
  // before it as well as the floor's.
  it.each([
    [`^${I18N_LINE}.0.0-0`],
    [`'>=${I18N_LINE - 1}.0.0'`],
    [`'^${I18N_LINE - 1}.0.0 || ^${I18N_LINE}.0.0'`],
  ])('raises the first-party range %s, which admits a release below its floor, to a caret on the pin', async (range) => {
    const i18n = await pinOnFloorLine(I18N);
    const { root, wsPath } = await workspaceWith(`catalog:\n  '@galanov-and-co/i18n': ${range}\n  zod: ^4.0.0\n`);

    const plan = await planCatalog(root, ['@galanov-and-co/i18n']);
    await applyCatalogPlan(root, plan);

    const previous = range.replace(/^'|'$/g, '');
    // The value is written in place, so a quoted range stays quoted.
    const written = range.startsWith("'") ? `'^${i18n}'` : `^${i18n}`;
    expect(plan.changes).toEqual([{ name: '@galanov-and-co/i18n', range: `^${i18n}`, previous }]);
    expect(await readFile(wsPath, 'utf-8')).toBe(`catalog:\n  '@galanov-and-co/i18n': ${written}\n  zod: ^4.0.0\n`);
  });

  // A range that admits a prerelease or a release below the needed floor is raised.
  it.each([
    [I18N_CLI, `'>=${I18N_CLI_LINE}.0.0-0'`],
    [I18N_CLI, `'^${I18N_CLI_LINE}.0.0-rc.1'`],
    ['@galanov-and-co/i18n', "'*'"],
  ])('raises %s at %s, which admits a release below its floor, to a caret on the pin', async (name, range) => {
    const pinned = await pinOnFloorLine(name);
    const { root } = await workspaceWith(`catalog:\n  '${name}': ${range}\n`);

    const plan = await planCatalog(root, [name]);

    expect(plan.changes).toEqual([{ name, range: `^${pinned}`, previous: range.replace(/^'|'$/g, '') }]);
  });

  it("keeps a raised entry's trailing comment", async () => {
    const i18n = await pinOnFloorLine(I18N);
    const { root, wsPath } = await workspaceWith(`catalog:\n  '${I18N}': ^${I18N_LINE}.0.0-0 # pinned by hand\n`);

    await applyCatalogPlan(root, await planCatalog(root, ['@galanov-and-co/i18n']));

    expect(await readFile(wsPath, 'utf-8')).toBe(`catalog:\n  '@galanov-and-co/i18n': ^${i18n} # pinned by hand\n`);
  });

  // postgres-migrate's and i18n's floors are past their lines' first release, so an exact release on that line sits
  // below each: a project scaffolded before a floor was raised holds one.
  it.each(['@galanov-and-co/postgres-migrate', I18N])(
    'raises an exact %s entry below its floor to the exact pin',
    async (name) => {
      const pinned = await pinOnFloorLine(name);
      const exact = `${major(NEEDED_FLOORS[name]!)}.0.0`;
      expect(semver.lt(exact, NEEDED_FLOORS[name]!)).toBe(true);
      const { root, wsPath } = await workspaceWith(`catalog:\n  '${name}': ${exact}\n`);

      const plan = await planCatalog(root, [name]);
      await applyCatalogPlan(root, plan);

      expect(plan.changes).toEqual([{ name, range: pinned, previous: exact }]);
      expect(await readFile(wsPath, 'utf-8')).toBe(`catalog:\n  '${name}': ${pinned}\n`);
    },
  );

  // postgres-migrate's and i18n's floors are past their lines' first minor, so a caret on that line's first release
  // and a tilde on the minor before the floor's each admit real releases below it, on its line.
  it.each(
    ['@galanov-and-co/postgres-migrate', I18N].flatMap((name) => [
      [name, 'a caret on its line', (floor: semver.SemVer) => `^${floor.major}.0.0`] as const,
      [
        name,
        'a tilde on the minor before its floor',
        (floor: semver.SemVer) => `~${floor.major}.${floor.minor - 1}.0`,
      ] as const,
    ]),
  )('raises %s at %s, which admits a release below its floor, to a caret on the pin', async (name, _, spell) => {
    const pinned = await pinOnFloorLine(name);
    const floor = new semver.SemVer(NEEDED_FLOORS[name]!);
    expect(floor.minor).toBeGreaterThan(0);
    const range = spell(floor);
    expect(semver.minVersion(range)!.major).toBe(floor.major);
    expect(semver.lt(semver.minVersion(range)!, floor)).toBe(true);
    const { root, wsPath } = await workspaceWith(`catalog:\n  '${name}': ${range}\n`);

    const plan = await planCatalog(root, [name]);
    await applyCatalogPlan(root, plan);

    expect(plan).toEqual({ changes: [{ name, range: `^${pinned}`, previous: range }], refusals: [] });
    expect(await readFile(wsPath, 'utf-8')).toBe(`catalog:\n  '${name}': ^${pinned}\n`);
  });

  // openapi-toolkit's floor is 2.2.0, on a line below the scaffold's pin: the raise stays in the floor's major.
  it.each([
    ['^2.0.0', '^2.2.0'],
    ['2.1.0', '2.2.0'],
  ])("raises %s to %s when the pin's major is past the floor's", async (range, raised) => {
    expect(major(await pin('@galanov-and-co/openapi-toolkit'))).toBeGreaterThan(2);
    const { root } = await workspaceWith(`catalog:\n  '@galanov-and-co/openapi-toolkit': ${range}\n`);

    const plan = await planCatalog(root, ['@galanov-and-co/openapi-toolkit']);

    expect(plan.changes).toEqual([{ name: '@galanov-and-co/openapi-toolkit', range: raised, previous: range }]);
  });

  // An entry that admits the line before the floor's and the floor's line but nothing later is raised within the
  // floor's line.
  it.each([["'^1.0.0 || ^2.0.0'"], ["'>=1.0.0 <3.0.0'"]])(
    "raises openapi-toolkit %s to a caret on its floor when the pin's major is past the floor's",
    async (range) => {
      expect(major(await pin('@galanov-and-co/openapi-toolkit'))).toBeGreaterThan(2);
      const { root } = await workspaceWith(`catalog:\n  '@galanov-and-co/openapi-toolkit': ${range}\n`);

      const plan = await planCatalog(root, ['@galanov-and-co/openapi-toolkit']);

      expect(plan.changes).toEqual([
        { name: '@galanov-and-co/openapi-toolkit', range: '^2.2.0', previous: range.replace(/^'|'$/g, '') },
      ]);
    },
  );

  // An exact prerelease on the needed line admits that line: below the floor it is raised to the exact pin.
  it.each([
    ['@galanov-and-co/i18n-cli', 'a prerelease of its floor', (floor: string) => `${floor}-rc.1`],
    ['@galanov-and-co/postgres-migrate', 'a prerelease of its floor', (floor: string) => `${floor}-beta.1`],
    ['@galanov-and-co/i18n', "a prerelease of its line's first release", (floor: string) => `${major(floor)}.0.0-rc.1`],
  ])('raises %s at %s to the exact pin', async (name, _, spell) => {
    const pinned = await pinOnFloorLine(name);
    const range = spell(NEEDED_FLOORS[name]!);
    const { root } = await workspaceWith(`catalog:\n  '${name}': ${range}\n`);

    const plan = await planCatalog(root, [name]);

    expect(plan).toEqual({ changes: [{ name, range: pinned, previous: range }], refusals: [] });
  });

  it.each([
    [I18N, `^${I18N_FLOOR}`],
    // A caret on a later line than the floor's is newer.
    [I18N, `^${I18N_LINE + 1}.0.0`],
    ['@galanov-and-co/openapi-toolkit', '^2.2.0'],
    // An exact prerelease on a later line than the floor's is newer.
    ['@galanov-and-co/openapi-toolkit', '3.0.0-beta.1'],
    ['@galanov-and-co/i18n', "'link:../gco-devkit/packages/i18n'"],
    ['vitest', "'workspace:*'"],
    // A prerelease newer than the floor is newer, not below it.
    [I18N, `^${I18N_LINE}.99.0-beta.1`],
    // A short range admits no prerelease, so none below a floor that is its line's first release.
    [FIRST_OF_LINE, `'^${FIRST_LINE}'`],
    [FIRST_OF_LINE, `'>=${FIRST_LINE}'`],
    [FIRST_OF_LINE, `${FIRST_LINE}`],
  ])('leaves %s at %s', async (name, range) => {
    const content = `catalog:\n  '${name}': ${range}\n`;
    const { root, wsPath } = await workspaceWith(content);

    const plan = await planCatalog(root, [name]);
    await applyCatalogPlan(root, plan);

    expect(plan).toEqual({ changes: [], refusals: [] });
    expect(await readFile(wsPath, 'utf-8')).toBe(content);
  });

  // Each range is spelled from the scaffold's pin, so a routine major bump moves no row. An entry without a floor below
  // the pin within its line, an exact prerelease included, is left.
  it.each([
    ['vitest', 'a caret on its line', (m: number) => `^${m}.0.0`],
    ['vitest', 'a caret on a later line', (m: number) => `^${m + 1}.0.0`],
    ['@galanov-and-co/config-prettier', 'a caret on its line', (m: number) => `^${m}.0.0`],
    ['vitest', 'an exact prerelease on its line', (m: number) => `${m}.0.0-beta.3`],
  ])('leaves %s at %s', async (name, _, spell) => {
    const content = `catalog:\n  '${name}': ${spell(major(await pin(name)))}\n`;
    const { root, wsPath } = await workspaceWith(content);

    const plan = await planCatalog(root, [name]);
    await applyCatalogPlan(root, plan);

    expect(plan).toEqual({ changes: [], refusals: [] });
    expect(await readFile(wsPath, 'utf-8')).toBe(content);
  });

  it('refuses an entry, first- or third-party, that admits no version of the major the written files need', async () => {
    const vitest = major(await pin('vitest'));
    const d1 = major(NEEDED_FLOORS['@galanov-and-co/d1-migrate']!);
    const doctor = major(NEEDED_FLOORS['@galanov-and-co/gco-doctor']!);
    const content =
      'catalog:\n' +
      "  '@galanov-and-co/d1-migrate': ^" + `${d1 - 1}.0.0\n` +
      "  '@galanov-and-co/gco-doctor': ^" + `${doctor - 1}.0.0\n` +
      `  '${I18N}': ^${I18N_LINE}.0.0-0\n` +
      `  vitest: ^${vitest - 1}.0.0\n`;
    const { root } = await workspaceWith(content);

    const plan = await planCatalog(root, ['vitest', '@galanov-and-co/gco-doctor', '@galanov-and-co/d1-migrate', '@galanov-and-co/i18n']);

    expect(plan.refusals).toEqual([
      { name: 'vitest', current: `^${vitest - 1}.0.0`, line: `${vitest}` },
      { name: '@galanov-and-co/gco-doctor', current: `^${doctor - 1}.0.0`, line: `${doctor}` },
      { name: '@galanov-and-co/d1-migrate', current: `^${d1 - 1}.0.0`, line: `${d1}` },
    ]);
  });

  // An entry that admits no release of the line or a later one is refused, a range bounded above the line's start
  // included, though such a range is no subset of `<line>.0.0-0`.
  it.each([
    ['vitest', 'a range bounded below its line', (v: number) => `'>=${v - 1}.0.0 <${v}.0.0'`],
    ['vitest', 'a bare number below its line', (v: number) => `${v - 1}`],
    [I18N, 'a range below its line, not raising it across a line', (v: number) => `'<${v}.0.0'`],
    [I18N, 'a caret on the line before, as a project made before its floor holds', (v: number) => `^${v - 1}.2.0`],
    [I18N, 'a tilde on the line before', (v: number) => `~${v - 1}.4.1`],
    ['@galanov-and-co/postgres-migrate', 'a range admitting no 2.x', () => '^1.0.0'],
    ['@galanov-and-co/postgres-migrate', 'an exact prerelease below 2.0.0', () => '2.0.0-beta.1'],
    ['@galanov-and-co/postgres-migrate', "'<2.0.0'", () => "'<2.0.0'"],
    ['@galanov-and-co/postgres-migrate', 'an exact release below 2.0.0', () => '1.9.9'],
    ['@galanov-and-co/i18n-cli', 'an exact release a line behind', (v: number) => `${v - 1}.9.9`],
  ])('refuses %s at %s', async (name, _, spell) => {
    const needed = name === 'vitest' ? major(await pin('vitest')) : major(NEEDED_FLOORS[name]!);
    const range = spell(needed);
    const content = `catalog:\n  '${name}': ${range}\n`;
    const { root, wsPath } = await workspaceWith(content);

    const plan = await planCatalog(root, [name]);
    await applyCatalogPlan(root, plan);

    expect(plan).toEqual({ changes: [], refusals: [{ name, current: range.replace(/^'|'$/g, ''), line: `${needed}` }] });
    expect(await readFile(wsPath, 'utf-8')).toBe(content);
  });

  it('refuses a catalog that is not a mapping before writing into it', async () => {
    const content = 'packages: []\ncatalog: []\n';
    const { root, wsPath } = await workspaceWith(content);

    await expect(planCatalog(root, ['vitest'])).rejects.toThrow(/`catalog` is not a mapping, so nothing was changed/);
    expect(await readFile(wsPath, 'utf-8')).toBe(content);
  });

  it('fills an entry that names no value', async () => {
    const vitest = await pin('vitest');
    const { root, wsPath } = await workspaceWith('catalog:\n  vitest:\n');

    const plan = await planCatalog(root, ['vitest']);
    await applyCatalogPlan(root, plan);

    expect(plan).toEqual({ changes: [{ name: 'vitest', range: vitest }], refusals: [] });
    expect(await readFile(wsPath, 'utf-8')).toBe(`catalog:\n  vitest: ${vitest}\n`);
  });

  // A product's own `catalog:` dependency in a worker's `package.json` reaches the plan through the whole file.
  it('leaves a name the scaffold catalog lacks as the project has it', async () => {
    const content = 'catalog:\n  not-in-scaffold: ^1.0.0\n';
    const { root, wsPath } = await workspaceWith(content);

    const plan = await planCatalog(root, ['not-in-scaffold']);
    await applyCatalogPlan(root, plan);

    expect(plan).toEqual({ changes: [], refusals: [] });
    expect(await readFile(wsPath, 'utf-8')).toBe(content);
  });

  it('writes into an empty `catalog:`', async () => {
    const { root, wsPath } = await workspaceWith('packages: []\ncatalog:\n');

    await applyCatalogPlan(root, await planCatalog(root, ['vitest']));

    expect(await readFile(wsPath, 'utf-8')).toBe(`packages: []\ncatalog:\n  vitest: ${await pin('vitest')}\n`);
  });

  // Below 1.0.0 a minor is semver's breaking line, as a major is above it: `^0.30.0` admits no 0.45.x.
  it('refuses a 0.x entry that admits no version of the minor line the written files need, and leaves one that does', async () => {
    const drizzle = await pin('drizzle-orm');
    expect(major(drizzle)).toBe(0);
    const minor = Number(drizzle.split('.')[1]);
    const { root } = await workspaceWith(`catalog:\n  drizzle-orm: ^0.${minor - 1}.0\n`);
    const { root: within } = await workspaceWith(`catalog:\n  drizzle-orm: ^0.${minor}.0\n`);
    const { root: bounded } = await workspaceWith(`catalog:\n  drizzle-orm: '<0.${minor}.0'\n`);

    expect((await planCatalog(root, ['drizzle-orm'])).refusals).toEqual([
      { name: 'drizzle-orm', current: `^0.${minor - 1}.0`, line: `0.${minor}` },
    ]);
    expect((await planCatalog(bounded, ['drizzle-orm'])).refusals).toEqual([
      { name: 'drizzle-orm', current: `<0.${minor}.0`, line: `0.${minor}` },
    ]);
    expect(await planCatalog(within, ['drizzle-orm'])).toEqual({ changes: [], refusals: [] });
  });

  // postgres-migrate keeps its raise from a range that admits only 2.x: its message names what the raise costs.
  it('raises a postgres-migrate range that admits only 2.x to a caret on the pin, not refusing it', async () => {
    const pinned = await pinOnFloorLine('@galanov-and-co/postgres-migrate');
    const { root } = await workspaceWith("catalog:\n  '@galanov-and-co/postgres-migrate': ^2.0.1\n");

    const plan = await planCatalog(root, ['@galanov-and-co/postgres-migrate']);

    expect(plan).toEqual({
      changes: [{ name: '@galanov-and-co/postgres-migrate', range: `^${pinned}`, previous: '^2.0.1' }],
      refusals: [],
    });
  });

  // An exact 2.x release or prerelease from 2.0.0 on is raised from 2.x; `2.0.0-beta.1` sorts below 2.0.0 and stays
  // refused.
  it.each(['2.0.0', '2.5.0-beta.1'])('raises postgres-migrate at exactly %s to the exact pin, not refusing it', async (exact) => {
    const pinned = await pinOnFloorLine('@galanov-and-co/postgres-migrate');
    const { root } = await workspaceWith(`catalog:\n  '@galanov-and-co/postgres-migrate': ${exact}\n`);

    const plan = await planCatalog(root, ['@galanov-and-co/postgres-migrate']);

    expect(plan).toEqual({
      changes: [{ name: '@galanov-and-co/postgres-migrate', range: pinned, previous: exact }],
      refusals: [],
    });
  });

  it('refuses a postgres-migrate range that admits no 2.x or 3.x', async () => {
    const { root } = await workspaceWith("catalog:\n  '@galanov-and-co/postgres-migrate': ^1.0.0\n");

    expect(await planCatalog(root, ['@galanov-and-co/postgres-migrate'])).toEqual({
      changes: [],
      refusals: [{ name: '@galanov-and-co/postgres-migrate', current: '^1.0.0', line: '3' }],
    });
  });

  describe('a root tool, which the files an add writes do not name', () => {
    const TOOL = '@galanov-and-co/gco-doctor';
    const line = major(NEEDED_FLOORS[TOOL]!);
    const planned = async (catalog: string) => planCatalog((await workspaceWith(catalog)).root, [], [TOOL]);

    it.each([
      ['no catalog', 'packages: []\n'],
      ['a catalog without it', 'catalog:\n  zod: ^4.0.0\n'],
      ['an entry with no value', `catalog:\n  '${TOOL}':\n`],
      ['an entry at its floor', `catalog:\n  '${TOOL}': ^${NEEDED_FLOORS[TOOL]}\n`],
      ['an entry on a later line', `catalog:\n  '${TOOL}': ^${line + 1}.0.0\n`],
      ['a link', `catalog:\n  '${TOOL}': link:../gco-doctor\n`],
    ])('is left as it is with %s', async (_state, catalog) => {
      expect(await planned(catalog)).toEqual({ changes: [], refusals: [] });
    });

    it.each([
      [`^${line}.0.0`, '^'],
      [`${line}.0.0`, ''],
    ])('is raised within its line from %s, in the same shape', async (previous, shape) => {
      const range = `${shape}${await pinOnFloorLine(TOOL)}`;
      expect(await planned(`catalog:\n  '${TOOL}': ${previous}\n`)).toEqual({
        changes: [{ name: TOOL, range, previous }],
        refusals: [],
      });
    });

    it('is refused a line behind', async () => {
      const current = `^${line - 1}.0.0`;
      expect(await planned(`catalog:\n  '${TOOL}': ${current}\n`)).toEqual({
        changes: [],
        refusals: [{ name: TOOL, current, line: `${line}` }],
      });
    });

    it('is written like any other name when the files name it too', async () => {
      const { root } = await workspaceWith('packages: []\n');
      expect((await planCatalog(root, [TOOL], [TOOL])).changes).toEqual([{ name: TOOL, range: await pin(TOOL) }]);
    });
  });

  // The scaffold pins openapi-toolkit on a later line than its floor: an entry that admits a release
  // on a later line than its floor's is left, neither narrowed to the floor's line nor raised to the pin's.
  it.each([
    ['@galanov-and-co/openapi-toolkit', "'*'"],
    ['@galanov-and-co/openapi-toolkit', "'>=2.0.0'"],
    ['@galanov-and-co/openapi-toolkit', "'^2.0.0 || ^4.0.0'"],
    ['@galanov-and-co/openapi-toolkit', "'^2.0.0 || ^3.0.0'"],
    ['@galanov-and-co/openapi-toolkit', "'>=2.0.0 <4.0.0'"],
  ])("leaves %s at %s, which admits a release on a later line than its floor's", async (name, range) => {
    const scaffolded = await pin(name);
    expect(major(scaffolded)).toBeGreaterThan(major(NEEDED_FLOORS[name]!));
    const content = `catalog:\n  '${name}': ${range}\n`;
    const { root, wsPath } = await workspaceWith(content);

    const plan = await planCatalog(root, [name]);
    await applyCatalogPlan(root, plan);

    expect(plan).toEqual({ changes: [], refusals: [] });
    expect(await readFile(wsPath, 'utf-8')).toBe(content);
  });

  it('plans each name once, however often it is given', async () => {
    const { root } = await workspaceWith('packages: []\n');

    const plan = await planCatalog(root, ['vitest', 'vitest']);

    expect(plan.changes).toEqual([{ name: 'vitest', range: await pin('vitest') }]);
  });
});
