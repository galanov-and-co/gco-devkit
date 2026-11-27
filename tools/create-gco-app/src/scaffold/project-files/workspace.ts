import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { existsSync } from 'node:fs';
import * as yaml from 'yaml';
import semver from 'semver';
import type { Component } from '../../engine/template.js';
import type { DatabaseResource } from '../../manifest/read.js';
import { getDependencySources, overridesFor } from '../../dependencies/sources.js';
import { MOBILE_ONLY_CATALOGS } from '../../dependencies/named-catalogs.js';
import { isExactVersion } from '../../dependencies/catalog-shape.js';
import { NEEDED_FLOORS } from '../../dependencies/needed-floors.js';
import { upgradeSectionUrl } from '../../dependencies/upgrade-howto.js';

async function readOrCreateWorkspaceDoc(wsPath: string): Promise<yaml.Document> {
  if (existsSync(wsPath)) {
    const content = await readFile(wsPath, 'utf-8');
    return yaml.parseDocument(content);
  }
  return yaml.parseDocument('packages: []\n');
}

async function appendWorkspacePackage(wsPath: string, packagePath: string): Promise<void> {
  const doc = await readOrCreateWorkspaceDoc(wsPath);

  let packages = doc.get('packages');
  if (!packages || !(packages instanceof yaml.YAMLSeq)) {
    doc.set('packages', new yaml.YAMLSeq());
    packages = doc.get('packages');
  }

  const packageSeq = packages as yaml.YAMLSeq;
  const existing = packageSeq.items.map((item) =>
    item instanceof yaml.Scalar ? String(item.value) : String(item),
  );

  if (!existing.includes(packagePath)) {
    packageSeq.add(new yaml.Scalar(packagePath));
  }

  await writeFile(wsPath, doc.toString(), 'utf-8');
}

/**
 * Append an arbitrary workspace package path to `pnpm-workspace.yaml` if not
 * already present. Used for static root packages (`packages/openapi`) that are
 * neither components nor DB resources.
 */
export async function updateWorkspacePackage(
  projectRoot: string,
  packagePath: string,
): Promise<void> {
  await appendWorkspacePackage(
    path.join(projectRoot, 'pnpm-workspace.yaml'),
    packagePath,
  );
}

/**
 * Append a workspace package path to `pnpm-workspace.yaml` if not already present.
 * No-op for Go components (they are not pnpm packages).
 */
export async function updateWorkspace(
  projectRoot: string,
  component: Component,
): Promise<void> {
  if (component.type === 'go') return;
  await appendWorkspacePackage(
    path.join(projectRoot, 'pnpm-workspace.yaml'),
    component.path,
  );
}

/**
 * Add the mobile-only named catalogs (`expo`, `mobile`) to an existing
 * workspace when a mobile component arrives via `add`.
 *
 * WHY THIS EXISTS AT ALL. `create` renders `pnpm-workspace.yaml` once, deriving
 * the named catalogs from the components it was asked for, and `add` never
 * re-renders that file — it amends the YAML document. So a project created
 * without mobile carries no `catalogs.expo`, and `add mobile` has to put it
 * there or the component it just wrote references `catalog:expo` (24 keys) and
 * `catalog:mobile` (6) that the workspace does not declare. That failure is
 * fail-CLOSED — `pnpm install` refuses an unresolvable catalog reference rather
 * than resolving it to something wrong — but it is still a broken path, and it
 * is the cost of gating the emission rather than shipping the catalog to
 * everyone and calling it inert.
 *
 * DO NOT DELETE THIS AS REDUNDANT WITH THE RENDER PATH. It is not: the render
 * path runs once, at `create`, and `add` never re-runs it. The two writers are
 * deliberate, and the argument for accepting a second one is the direction it
 * fails in. `PEER_ALLOWANCES` in `dependencies/sources.ts` faces the same choice
 * and decides the OTHER way for a reason worth reading before changing either:
 * a missed peer-allowance amendment fails OPEN — an install that resolves when
 * it should not — so the allowances ship into every project unconditionally and
 * are documented as inert without a mobile app. A missed catalog amendment fails
 * CLOSED, loudly, at install. Fail-open is what makes a second writer unaffordable;
 * fail-closed is what makes this one affordable. That asymmetry, not taste, is
 * why the two cases look inconsistent and are not.
 *
 * The pair is what matters: the notifier's caller is re-rendered from the
 * updated component list by `renderWorkflows` on the same `add`, so the catalog
 * has to appear on the same call for `gco-doctor`'s `expo-notifier` rule to stay
 * satisfied. Idempotent — an existing catalog of either name is left exactly as
 * the project has it, so a project that has edited a pin keeps its edit.
 */
export async function ensureNamedCatalogs(
  projectRoot: string,
  component: Component,
): Promise<void> {
  if (component.type !== 'mobile') return;

  const wsPath = path.join(projectRoot, 'pnpm-workspace.yaml');
  const doc = await readOrCreateWorkspaceDoc(wsPath);
  const { catalogs } = await getDependencySources();

  let changed = false;
  for (const name of MOBILE_ONLY_CATALOGS) {
    const entries = catalogs[name];
    if (!entries || Object.keys(entries).length === 0) continue;
    if (doc.getIn(['catalogs', name]) !== undefined) continue;
    doc.setIn(['catalogs', name], entries);
    changed = true;
  }

  if (changed) await writeFile(wsPath, doc.toString(), 'utf-8');
}

/**
 * The workspace's `overrides` mapping, or a new empty one when the key is
 * absent or has nothing under it. Anything else — a scalar, a sequence — throws,
 * because floors cannot be added to it and pnpm would refuse it anyway.
 */
function overridesMapOf(wsPath: string, current: unknown): yaml.YAMLMap {
  if (current instanceof yaml.YAMLMap) return current;
  if (current === undefined || (yaml.isScalar(current) && current.value === null)) {
    return new yaml.YAMLMap();
  }
  throw new Error(
    `${wsPath}: \`overrides\` is not a mapping, so the dependency floors cannot be added to it.`,
  );
}

/**
 * Refuse, before anything is written, an `add` whose later
 * `ensureDependencyOverrides` would throw. `addComponent` and `addDatabase` call
 * this ahead of scaffolding: a refusal at the workspace step would leave the
 * component's or database's directory on disk with no manifest entry.
 */
export async function assertDependencyOverridesWritable(
  projectRoot: string,
  components: readonly { type: string }[],
  databases: readonly { type: string }[],
): Promise<void> {
  if (overridesFor(components, databases).length === 0) return;
  const wsPath = path.join(projectRoot, 'pnpm-workspace.yaml');
  const doc = await readOrCreateWorkspaceDoc(wsPath);
  overridesMapOf(wsPath, doc.get('overrides', true));
}

/**
 * Insert every `DEPENDENCY_OVERRIDES` floor the project's components and
 * databases call for (`overridesFor`) that `pnpm-workspace.yaml`'s `overrides`
 * does not already carry, with its reason and RETIRE condition as the comment
 * above it — the same three lines `create` renders (gco-devkit#593).
 *
 * `create` renders only the floors its components and databases call for, and
 * `add` never re-renders this file, so the first component or database that
 * calls for a floor has to bring it here. Keyed on the selector alone: an entry already
 * present is left exactly as the project has it — its floor, its comments, its
 * position — so a project that raised a floor keeps the raise, and a second call
 * writes nothing. Other entries (`scaffold:dev`'s `link:` overrides) are kept.
 */
export async function ensureDependencyOverrides(
  projectRoot: string,
  components: readonly { type: string }[],
  databases: readonly { type: string }[],
): Promise<void> {
  const overrides = overridesFor(components, databases);
  if (overrides.length === 0) return;

  const wsPath = path.join(projectRoot, 'pnpm-workspace.yaml');
  const doc = await readOrCreateWorkspaceDoc(wsPath);
  const current = doc.get('overrides', true);
  const map = overridesMapOf(wsPath, current);

  let changed = false;
  for (const override of overrides) {
    if (map.has(override.selector)) continue;
    const key = new yaml.Scalar(override.selector);
    key.type = yaml.Scalar.QUOTE_SINGLE;
    key.commentBefore = ` ${override.reason}\n RETIRE: ${override.expiry}`;
    map.items.push(new yaml.Pair(key, new yaml.Scalar(override.floor)));
    changed = true;
  }

  if (!changed) return;
  if (map !== current) doc.set('overrides', map);
  await writeFile(wsPath, doc.toString(), 'utf-8');
}

/**
 * Append a DB resource path to `pnpm-workspace.yaml` if not already present.
 * Both D1 and postgres DB resources join the workspace — postgres needs
 * workspace membership so its Dockerfile can resolve `catalog:` deps and
 * use `pnpm install --filter @postgres/<name>`.
 */
export async function updateWorkspaceForDatabase(
  projectRoot: string,
  db: DatabaseResource,
): Promise<void> {
  await appendWorkspacePackage(
    path.join(projectRoot, 'pnpm-workspace.yaml'),
    db.path,
  );
}

export const POSTGRES_MIGRATE = '@galanov-and-co/postgres-migrate';

/**
 * The postgres-migrate release the Postgres templates need: they run `postgres-migrate up` and `generate`, which 2.x
 * does not have, read the `goose-version` file 3.1.0 first publishes, and build the Go migration program 3.2.0 first
 * publishes (`go/`). It is postgres-migrate's needed floor (`needed-floors.ts`).
 */
export const POSTGRES_MIGRATE_NEEDED = NEEDED_FLOORS[POSTGRES_MIGRATE]!;

/**
 * First-party entries `add` raises across a major rather than refusing: postgres-migrate, whose raise from 2.x
 * `describePostgresMigrateCatalogChange` names the cost of (decision 40's behaviour, kept).
 */
const RAISED_ACROSS_A_MAJOR: ReadonlySet<string> = new Set([POSTGRES_MIGRATE]);

/** A catalog line `add` writes: the value written, and the project's value it replaced. */
export interface CatalogChange {
  name: string;
  range: string;
  /** Absent when the catalog had no entry. */
  previous?: string;
}

/** A catalog entry that admits no version of the major the files `add` writes need. */
export interface CatalogRefusal {
  name: string;
  current: string;
  major: number;
}

/** What `add` would write into the project's default catalog, and the entries it refuses. */
export interface CatalogPlan {
  changes: CatalogChange[];
  refusals: CatalogRefusal[];
}

/** What postgres-migrate's own catalog change was, in the shape its callers and message read. */
export type PostgresMigrateCatalogChange = Omit<CatalogChange, 'name'>;

const isFirstParty = (name: string): boolean => name.startsWith('@galanov-and-co/');

/**
 * The value a first-party entry below its needed floor is raised to: the scaffold's pin while it is in the floor's
 * major, the floor itself when the pin has moved past that major, so a raise never crosses one.
 */
function raiseTarget(name: string, scaffolded: string, floor: string): string {
  if (!isExactVersion(scaffolded) || semver.lt(scaffolded, floor)) {
    throw new Error(
      `The scaffold's catalog pins ${name} to ${JSON.stringify(scaffolded)}, not an exact version at or ` +
        `above ${floor}, the release its templates need.`,
    );
  }
  return semver.satisfies(scaffolded, `^${floor}`) ? scaffolded : floor;
}

/**
 * Plan the project's default catalog for the `catalog:` names in the files an `add` writes, reading nothing but
 * `pnpm-workspace.yaml` and the scaffold's catalog, so it runs before anything is written:
 * - a name the catalog lacks is written at the scaffold's value;
 * - a first-party entry that admits a release below its needed floor (`needed-floors.ts`) is raised in its own shape:
 *   an exact version becomes the target, a range `^<target>` (`raiseTarget`);
 * - an entry that admits only releases below the major the files need, the needed floor's for a first-party package
 *   that has one and the scaffold pin's otherwise, is refused (`assertCatalogSufficient`), but for postgres-migrate
 *   (`RAISED_ACROSS_A_MAJOR`);
 * - any other entry is left: a newer one, a third-party one below the pin within its major, and a value that is not
 *   a semver range (`workspace:`, `link:`).
 */
export async function planCatalog(projectRoot: string, names: Iterable<string>): Promise<CatalogPlan> {
  const doc = await readOrCreateWorkspaceDoc(path.join(projectRoot, 'pnpm-workspace.yaml'));
  const { catalog: scaffold } = await getDependencySources();
  const plan: CatalogPlan = { changes: [], refusals: [] };
  for (const name of new Set(names)) {
    const scaffolded = scaffold[name];
    if (scaffolded === undefined) continue;
    const current: unknown = doc.getIn(['catalog', name]);
    if (current === undefined) {
      if (semver.validRange(scaffolded) === null) {
        throw new Error(`The scaffold's catalog has no semver range for ${name}.`);
      }
      plan.changes.push({ name, range: scaffolded });
      continue;
    }
    if (typeof current !== 'string' || semver.validRange(current) === null) continue;
    const floor = isFirstParty(name) ? NEEDED_FLOORS[name] : undefined;
    const major = semver.major(floor ?? semver.minVersion(scaffolded) ?? scaffolded);
    if (semver.subset(current, `<${major}.0.0-0`) && !RAISED_ACROSS_A_MAJOR.has(name)) {
      plan.refusals.push({ name, current, major });
      continue;
    }
    if (floor === undefined || semver.subset(current, `>=${floor}`)) continue;
    const target = raiseTarget(name, scaffolded, floor);
    plan.changes.push({ name, range: semver.valid(current) === null ? `^${target}` : target, previous: current });
  }
  return plan;
}

/**
 * Refuse a plan that holds an entry a major behind, before anything is written: name each entry, the major the
 * written files need, and the upgrade how-to's section for the running create-gco-app's major. Raising a major is
 * never `add`'s, since it can need changes elsewhere in the project.
 */
export function assertCatalogSufficient(projectRoot: string, plan: CatalogPlan): void {
  if (plan.refusals.length === 0) return;
  const key = (name: string): string => (name.startsWith('@') ? `'${name}'` : name);
  throw new Error(
    [
      `${path.join(projectRoot, 'pnpm-workspace.yaml')}'s catalog holds entries a major behind the files this add ` +
        'writes, so nothing was changed:',
      ...plan.refusals.map(({ name, current, major }) => `  ${key(name)}: ${current} admits no ${name} ${major}.x`),
      `Raising a major can need changes elsewhere in the project: follow ${upgradeSectionUrl()}, then run the ` +
        'command again.',
    ].join('\n'),
  );
}

/**
 * Write a plan's changes into `pnpm-workspace.yaml`: a raised entry in place, a missing one the way `create` renders
 * the catalog, a scoped name single-quoted, before the first entry whose name sorts after it.
 */
export async function applyCatalogPlan(projectRoot: string, plan: CatalogPlan): Promise<void> {
  if (plan.changes.length === 0) return;
  const wsPath = path.join(projectRoot, 'pnpm-workspace.yaml');
  const doc = await readOrCreateWorkspaceDoc(wsPath);
  const existing = doc.get('catalog', true);
  if (existing !== undefined && !yaml.isMap(existing)) {
    throw new Error(`${wsPath}: \`catalog\` is not a mapping.`);
  }
  const map = existing ?? new yaml.YAMLMap();
  const keyOf = (pair: yaml.Pair): string => String(yaml.isScalar(pair.key) ? pair.key.value : pair.key);
  for (const { name, range } of plan.changes) {
    const held = map.items.find((pair) => keyOf(pair) === name);
    if (held !== undefined) {
      held.value = new yaml.Scalar(range);
      continue;
    }
    const key = new yaml.Scalar(name);
    if (name.startsWith('@')) key.type = yaml.Scalar.QUOTE_SINGLE;
    const at = map.items.findIndex((pair) => keyOf(pair) > name);
    map.items.splice(at === -1 ? map.items.length : at, 0, new yaml.Pair(key, new yaml.Scalar(range)));
  }
  if (existing === undefined) doc.set('catalog', map);
  await writeFile(wsPath, doc.toString(), 'utf-8');
}

/**
 * Raise the project's catalog entry for postgres-migrate when it admits a release below the one the templates need
 * (`POSTGRES_MIGRATE_NEEDED`), or add it when it is missing: `planCatalog`'s rule for that one name (decision 40), which
 * raises a range admitting only 2.x too. Returns what was written, or undefined when nothing was.
 */
export async function ensurePostgresMigrateCatalog(
  projectRoot: string,
): Promise<PostgresMigrateCatalogChange | undefined> {
  const plan = await planCatalog(projectRoot, [POSTGRES_MIGRATE]);
  await applyCatalogPlan(projectRoot, plan);
  return postgresMigrateChange(plan.changes);
}

/** postgres-migrate's change among `changes`, in the shape `describePostgresMigrateCatalogChange` reads. */
export function postgresMigrateChange(changes: readonly CatalogChange[]): PostgresMigrateCatalogChange | undefined {
  const change = changes.find(({ name }) => name === POSTGRES_MIGRATE);
  if (change === undefined) return undefined;
  return change.previous === undefined ? { range: change.range } : { range: change.range, previous: change.previous };
}

/**
 * The line `add` prints for a catalog line it wrote. postgres-migrate's says what its templates need and what a raise
 * from 2.x costs (`describePostgresMigrateCatalogChange`).
 */
export function describeCatalogChange(change: CatalogChange): string {
  const { name, range, previous } = change;
  if (name === POSTGRES_MIGRATE) {
    return describePostgresMigrateCatalogChange(previous === undefined ? { range } : { range, previous });
  }
  const line = `'${name}': ${range}`;
  if (previous === undefined) return `Added ${line} to the catalog: run \`pnpm install\`.`;
  return (
    `Raised the catalog's ${line} from ${previous}, because this scaffold's templates need ${NEEDED_FLOORS[name]!} ` +
    'or later. Run `pnpm install`.'
  );
}

/**
 * The line `add` prints for a catalog change. A raise from a range admitting 2.x is a major upgrade for every
 * `@postgres/*` package; a raise within 3.x names the value written apart from the release the templates need.
 */
export function describePostgresMigrateCatalogChange(change: PostgresMigrateCatalogChange): string {
  if (change.previous === undefined) {
    return `Added ${POSTGRES_MIGRATE} ${change.range} to the catalog: run \`pnpm install\`.`;
  }
  const from = semver.validRange(change.previous) === null ? null : semver.minVersion(change.previous);
  const to = semver.minVersion(change.range);
  if (from !== null && to !== null && from.major === to.major) {
    return (
      `Raised the catalog's ${POSTGRES_MIGRATE} from ${change.previous} to ${change.range}, because this ` +
      `scaffold's templates need ${POSTGRES_MIGRATE_NEEDED} or later (from ${POSTGRES_MIGRATE_NEEDED}, the Go ` +
      'migration program the migration image builds; from 3.1.0, the `goose-version` file the Go `Makefile` ' +
      'reads). Run `pnpm install`.'
    );
  }
  return (
    `Raised the catalog's ${POSTGRES_MIGRATE} from ${change.previous} to ${change.range}, a major upgrade for ` +
    'every @postgres/* package in this project. postgres-migrate 3 has no staging or production mode, so their ' +
    '`db:migrate:staging` and `db:migrate:production` scripts stop working; a deployed database is migrated by ' +
    "its package's migration image (`up --schemas`). Run `pnpm install`."
  );
}
