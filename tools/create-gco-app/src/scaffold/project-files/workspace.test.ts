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
    const original = `packages:\n    - e2e\n\n\noverrides:\n    '${EDITED}':   ^11.0.1\n${otherFloors('    ')}`;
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
 * the files it writes name. Each row reads the scaffold's own catalog for the value it expects, so a Renovate move of a
 * pin moves no row.
 */
describe('planCatalog and applyCatalogPlan', () => {
  const pin = async (name: string): Promise<string> => {
    const value = (await getDependencySources()).catalog[name];
    if (value === undefined) throw new Error(`the scaffold catalog has no ${name}`);
    return value;
  };
  const major = (version: string): number => Number(version.split('.')[0]);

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

  // i18n's needed floor is 3.6.1, and the scaffold pins a later 3.x.
  it.each([
    ['^3.2.0', 'a caret on the pin'],
    ["'>=3.0.0'", 'a caret on the pin'],
    ['~3.4.1', 'a caret on the pin'],
  ])('raises the first-party range %s below its floor within its major to %s', async (range) => {
    const i18n = await pin('@galanov-and-co/i18n');
    const { root, wsPath } = await workspaceWith(`catalog:\n  '@galanov-and-co/i18n': ${range}\n  zod: ^4.0.0\n`);

    const plan = await planCatalog(root, ['@galanov-and-co/i18n']);
    await applyCatalogPlan(root, plan);

    const previous = range.replace(/^'|'$/g, '');
    expect(plan.changes).toEqual([{ name: '@galanov-and-co/i18n', range: `^${i18n}`, previous }]);
    expect(await readFile(wsPath, 'utf-8')).toBe(`catalog:\n  '@galanov-and-co/i18n': ^${i18n}\n  zod: ^4.0.0\n`);
  });

  it('raises an exact first-party entry below its floor to the exact pin', async () => {
    const i18n = await pin('@galanov-and-co/i18n');
    const { root, wsPath } = await workspaceWith("catalog:\n  '@galanov-and-co/i18n': 3.4.1\n");

    const plan = await planCatalog(root, ['@galanov-and-co/i18n']);
    await applyCatalogPlan(root, plan);

    expect(plan.changes).toEqual([{ name: '@galanov-and-co/i18n', range: i18n, previous: '3.4.1' }]);
    expect(await readFile(wsPath, 'utf-8')).toBe(`catalog:\n  '@galanov-and-co/i18n': ${i18n}\n`);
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

  it.each([
    ['@galanov-and-co/i18n', '^3.6.1'],
    ['@galanov-and-co/i18n', '^4.0.0'],
    ['@galanov-and-co/gco-doctor', '^5.0.0'],
    ['@galanov-and-co/openapi-toolkit', '^2.2.0'],
    ['vitest', '^5.0.0'],
    ['vitest', '^6.0.0'],
    ['@galanov-and-co/i18n', "'link:../gco-devkit/packages/i18n'"],
    ['vitest', "'workspace:*'"],
  ])('leaves %s at %s', async (name, range) => {
    const content = `catalog:\n  '${name}': ${range}\n`;
    const { root, wsPath } = await workspaceWith(content);

    const plan = await planCatalog(root, [name]);
    await applyCatalogPlan(root, plan);

    expect(plan).toEqual({ changes: [], refusals: [] });
    expect(await readFile(wsPath, 'utf-8')).toBe(content);
  });

  it('refuses an entry, first- or third-party, that admits no version of the major the written files need', async () => {
    const vitest = major(await pin('vitest'));
    const d1 = major(NEEDED_FLOORS['@galanov-and-co/d1-migrate']!);
    const content =
      'catalog:\n' +
      "  '@galanov-and-co/d1-migrate': ^" + `${d1 - 1}.0.0\n` +
      "  '@galanov-and-co/gco-doctor': ^4.0.0\n" +
      "  '@galanov-and-co/i18n': ^3.0.0\n" +
      `  vitest: ^${vitest - 1}.0.0\n`;
    const { root } = await workspaceWith(content);

    const plan = await planCatalog(root, ['vitest', '@galanov-and-co/gco-doctor', '@galanov-and-co/d1-migrate', '@galanov-and-co/i18n']);

    expect(plan.refusals).toEqual([
      { name: 'vitest', current: `^${vitest - 1}.0.0`, major: vitest },
      { name: '@galanov-and-co/gco-doctor', current: '^4.0.0', major: 5 },
      { name: '@galanov-and-co/d1-migrate', current: `^${d1 - 1}.0.0`, major: d1 },
    ]);
  });

  // postgres-migrate keeps decision 40's raise from a range that admits only 2.x: its message names what the raise costs.
  it('raises a postgres-migrate range that admits only 2.x to a caret on the pin, not refusing it', async () => {
    const { root } = await workspaceWith("catalog:\n  '@galanov-and-co/postgres-migrate': ^2.0.1\n");

    const plan = await planCatalog(root, ['@galanov-and-co/postgres-migrate']);

    expect(plan).toEqual({
      changes: [
        { name: '@galanov-and-co/postgres-migrate', range: `^${await pin('@galanov-and-co/postgres-migrate')}`, previous: '^2.0.1' },
      ],
      refusals: [],
    });
  });

  it('plans each name once, however often it is given', async () => {
    const { root } = await workspaceWith('packages: []\n');

    const plan = await planCatalog(root, ['vitest', 'vitest']);

    expect(plan.changes).toEqual([{ name: 'vitest', range: await pin('vitest') }]);
  });
});
