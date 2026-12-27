import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { existsSync } from 'node:fs';
import * as yaml from 'yaml';
import semver from 'semver';
import type { Component } from '../../engine/template.js';
import type { DatabaseResource } from '../../manifest/read.js';
import { getDependencySources, overridesFor, PEER_ALLOWANCES } from '../../dependencies/sources.js';
import { isExactVersion } from '../../dependencies/catalog-shape.js';
import { NEEDED_FLOORS } from '../../dependencies/needed-floors.js';
import { UPGRADE_HOWTO_URL } from '../../dependencies/upgrade-howto.js';
import { ensureFirstPartyLicenceEntries } from './osv-ledger.js';

/** What a refusal on the project's catalogs tells the user to do. */
const TAKE_THE_UPGRADE_GUIDE =
  'take the sections of the upgrade guide in order, from the first one the project does not carry yet, then run the ' +
  `command again: ${UPGRADE_HOWTO_URL}`;

/** A catalog name as `pnpm-workspace.yaml` spells it: a scoped one quoted. */
const catalogKey = (name: string): string => (name.startsWith('@') ? `'${name}'` : name);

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
 * Refuse, before anything is written, an `add` on a project where one of the named `catalogs` it brings lacks a name
 * the new files take from it: `ensureNamedCatalogs` leaves a catalog the project has as it is, so the install would fail on the
 * missing entry. Refused rather than completed, since the entries move together: the missing one at this release's
 * version can disagree with the older `react-native` beside it.
 */
export async function assertNamedCatalogsComplete(projectRoot: string, names: readonly string[]): Promise<void> {
  if (names.length === 0) return;
  const wsPath = path.join(projectRoot, 'pnpm-workspace.yaml');
  const doc = await readOrCreateWorkspaceDoc(wsPath);
  const { catalogs } = await getDependencySources();
  const missing = names.flatMap((catalog) =>
    doc.getIn(['catalogs', catalog]) === undefined
      ? []
      : Object.keys(catalogs[catalog] ?? {})
          .filter((name) => doc.getIn(['catalogs', catalog, name]) === undefined)
          .map((name) => `  catalogs.${catalog}: ${catalogKey(name)}`),
  );
  if (missing.length === 0) return;
  throw new Error(
    [
      `Nothing was changed: ${wsPath} lacks catalog entries the files this add writes need:`,
      ...missing,
      `Adding one can need changes elsewhere in the project: ${TAKE_THE_UPGRADE_GUIDE}`,
    ].join('\n'),
  );
}

/**
 * Add the named catalogs an `add` brings (`expo` and `mobile`, with a mobile
 * component) to an existing workspace.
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
  names: readonly string[],
): Promise<void> {
  if (names.length === 0) return;

  const wsPath = path.join(projectRoot, 'pnpm-workspace.yaml');
  const doc = await readOrCreateWorkspaceDoc(wsPath);
  const { catalogs } = await getDependencySources();

  let changed = false;
  for (const name of names) {
    const entries = catalogs[name];
    if (!entries || Object.keys(entries).length === 0) continue;
    if (doc.getIn(['catalogs', name]) !== undefined) continue;
    doc.setIn(['catalogs', name], entries);
    changed = true;
  }

  if (changed) await writeFile(wsPath, doc.toString(), 'utf-8');
}

/**
 * A mapping of the workspace, such as `overrides`, or a new empty one when the
 * key is absent or has nothing under it. Anything else — a scalar, a sequence —
 * throws, because entries cannot be added to it and pnpm would refuse it anyway.
 */
function mapOf(wsPath: string, key: string, current: unknown): yaml.YAMLMap {
  if (current instanceof yaml.YAMLMap) return current;
  if (current === undefined || (yaml.isScalar(current) && current.value === null)) {
    return new yaml.YAMLMap();
  }
  throw new Error(
    `${wsPath}: \`${key}\` is not a mapping, so the scaffold's entries cannot be added to it.`,
  );
}

/** The entry of an override or a peer allowance, with its reason and RETIRE condition as the comment above it. */
function commentedEntry(selector: string, value: yaml.Scalar, reason: string, expiry: string): yaml.Pair {
  const key = new yaml.Scalar(selector);
  key.type = yaml.Scalar.QUOTE_SINGLE;
  key.commentBefore = ` ${reason}\n RETIRE: ${expiry}`;
  return new yaml.Pair(key, value);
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
  mapOf(wsPath, 'overrides', doc.get('overrides', true));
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
  const map = mapOf(wsPath, 'overrides', current);

  let changed = false;
  for (const override of overrides) {
    if (map.has(override.selector)) continue;
    map.items.push(
      commentedEntry(override.selector, new yaml.Scalar(override.floor), override.reason, override.expiry),
    );
    changed = true;
  }

  if (!changed) return;
  if (map !== current) doc.set('overrides', map);
  await writeFile(wsPath, doc.toString(), 'utf-8');
}

const PEER_ALLOWANCES_PATH = ['peerDependencyRules', 'allowedVersions'] as const;

/** The workspace's `peerDependencyRules.allowedVersions`, or a new empty mapping; see `mapOf`. */
function peerAllowancesOf(wsPath: string, doc: yaml.Document): yaml.YAMLMap {
  mapOf(wsPath, PEER_ALLOWANCES_PATH[0], doc.get(PEER_ALLOWANCES_PATH[0], true));
  return mapOf(wsPath, PEER_ALLOWANCES_PATH.join('.'), doc.getIn(PEER_ALLOWANCES_PATH, true));
}

/** Refuse, before anything is written, an `add` whose later `ensureWebsitePeerAllowances` would throw. */
export async function assertPeerAllowancesWritable(projectRoot: string): Promise<void> {
  const wsPath = path.join(projectRoot, 'pnpm-workspace.yaml');
  peerAllowancesOf(wsPath, await readOrCreateWorkspaceDoc(wsPath));
}

/**
 * Insert the `PEER_ALLOWANCES` a website needs and the workspace lacks, as `create` renders them. The weekly
 * `check-overrides.yml` job removes them from a project without a website. An entry the project has is left as it is.
 */
export async function ensureWebsitePeerAllowances(projectRoot: string): Promise<void> {
  const wsPath = path.join(projectRoot, 'pnpm-workspace.yaml');
  const doc = await readOrCreateWorkspaceDoc(wsPath);
  const map = peerAllowancesOf(wsPath, doc);
  const missing = PEER_ALLOWANCES.filter(({ selector, website }) => website && !map.has(selector));
  if (missing.length === 0) return;
  for (const { selector, allowed, reason, expiry } of missing) {
    const value = new yaml.Scalar(allowed);
    value.type = yaml.Scalar.QUOTE_SINGLE;
    map.items.push(commentedEntry(selector, value, reason, expiry));
  }
  map.flow = false;
  if (!yaml.isMap(doc.get(PEER_ALLOWANCES_PATH[0], true))) doc.set(PEER_ALLOWANCES_PATH[0], new yaml.YAMLMap());
  doc.setIn(PEER_ALLOWANCES_PATH, map);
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
 * First-party entries `add` raises across a release line rather than refusing, with the earlier line it raises from:
 * postgres-migrate from 2.x, whose cost `describePostgresMigrateCatalogChange` names.
 * An entry admitting no release of that earlier line is refused like any other.
 */
const RAISED_ACROSS_A_LINE: ReadonlyMap<string, string> = new Map([[POSTGRES_MIGRATE, '>=2.0.0 <3.0.0-0']]);

/** A catalog line `add` writes: the value written, and the project's value it replaced. */
export interface CatalogChange {
  name: string;
  range: string;
  /** Absent when the catalog had no entry. */
  previous?: string;
}

/** A catalog entry that admits no release of the line the files `add` writes need, or of a later one. */
export interface CatalogRefusal {
  name: string;
  current: string;
  /** The line: the major (`5`), or below 1.0.0 the minor (`0.45`), semver's breaking line there. */
  line: string;
}

/** What `add` would write into the project's default catalog, and the entries it refuses. */
export interface CatalogPlan {
  changes: CatalogChange[];
  refusals: CatalogRefusal[];
}

/** What postgres-migrate's own catalog change was, in the shape its callers and message read. */
export type PostgresMigrateCatalogChange = Omit<CatalogChange, 'name'>;

/**
 * The release line of `version`, the range from its start and the range from the next line's start: its major, or
 * below 1.0.0 its minor, since a caret on 0.y stops at 0.(y+1), so 0.30 and 0.45 are no more compatible than 4 and 5
 * are.
 */
function releaseLine(version: semver.SemVer): { line: string; from: string; next: string } {
  return version.major > 0
    ? { line: `${version.major}`, from: `>=${version.major}.0.0`, next: `>=${version.major + 1}.0.0` }
    : { line: `0.${version.minor}`, from: `>=0.${version.minor}.0`, next: `>=0.${version.minor + 1}.0` };
}

/**
 * The project's default catalog node: undefined when `pnpm-workspace.yaml` has none or an empty `catalog:`; refused
 * when it is anything but a mapping, since no entry can be written into it.
 */
function catalogMapOf(wsPath: string, doc: yaml.Document): yaml.YAMLMap | undefined {
  const node: unknown = doc.get('catalog', true);
  if (node === undefined || node === null || (yaml.isScalar(node) && node.value === null)) return undefined;
  if (!yaml.isMap(node)) throw new Error(`${wsPath}: \`catalog\` is not a mapping, so nothing was changed.`);
  return node;
}

/**
 * The value a first-party entry below its needed floor is raised to: the scaffold's pin while it is on the floor's
 * release line, the floor itself when the pin has moved past that line, so a raise never crosses one.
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
 *   an exact version becomes the target, a range `^<target>` (`raiseTarget`), but for the later-line case below;
 * - an entry that admits no release of the line the files need, or of a later line, the needed floor's for a
 *   first-party package that has one and the scaffold pin's otherwise, is refused (`assertCatalogSufficient`), but
 *   for postgres-migrate from 2.x (`RAISED_ACROSS_A_LINE`). The line is the major, or below 1.0.0 the minor
 *   (`releaseLine`), and an exact prerelease is on the line its numbers name;
 * - any other entry is left: a newer one, prereleases included, one without a floor below the pin within its line,
 *   one that admits a release on a later line than its floor's while the scaffold pin is on one, and a value that
 *   is not a semver range (`workspace:`, `link:`).
 * A bare YAML number (`vitest: 4`) is read as the range it spells. A `catalog` that is not a mapping is refused when
 * the plan would write into it.
 */
export async function planCatalog(projectRoot: string, names: Iterable<string>): Promise<CatalogPlan> {
  const wsPath = path.join(projectRoot, 'pnpm-workspace.yaml');
  const doc = await readOrCreateWorkspaceDoc(wsPath);
  const { catalog: scaffold } = await getDependencySources();
  const plan: CatalogPlan = { changes: [], refusals: [] };
  for (const name of new Set(names)) {
    const scaffolded = scaffold[name];
    if (scaffolded === undefined) continue;
    const held: unknown = doc.getIn(['catalog', name]);
    if (held === undefined || held === null) {
      if (semver.validRange(scaffolded) === null) {
        throw new Error(`The scaffold's catalog has no semver range for ${name}.`);
      }
      plan.changes.push({ name, range: scaffolded });
      continue;
    }
    const current = typeof held === 'number' ? String(held) : held;
    if (typeof current !== 'string' || semver.validRange(current) === null) continue;
    const floor = NEEDED_FLOORS[name];
    const { line, from, next } = releaseLine(new semver.SemVer(floor ?? semver.minVersion(scaffolded) ?? scaffolded));
    const raisedFrom = RAISED_ACROSS_A_LINE.get(name);
    // An exact prerelease admits its line by its own numbers: `>=7.0.0` leaves out `7.0.0-rc.1`, but it is on line 7.
    const admitsLine =
      semver.intersects(current, from) ||
      (semver.valid(current) !== null && semver.satisfies(current, `${from}-0`, { includePrerelease: true }));
    const raisedAcross =
      raisedFrom !== undefined && semver.intersects(current, raisedFrom, { includePrerelease: true });
    if (!admitsLine && !raisedAcross) {
      plan.refusals.push({ name, current, line });
      continue;
    }
    // At or above the floor under either reading of prereleases: `^7` admits no prerelease, so none below 7.0.0, and
    // `^<line>.99.0-beta.1` admits only prereleases above a floor on that line.
    if (
      floor === undefined ||
      semver.subset(current, `>=${floor}`) ||
      semver.subset(current, `>=${floor}`, { includePrerelease: true })
    ) {
      continue;
    }
    // An entry that admits a release on a later line than the floor's, while the pin is on one, is left: narrowing it
    // to the floor's line is a downgrade, and `^<pin>` a raise across a line.
    if (!semver.satisfies(scaffolded, `^${floor}`) && semver.intersects(current, next)) continue;
    const target = raiseTarget(name, scaffolded, floor);
    plan.changes.push({ name, range: semver.valid(current) === null ? `^${target}` : target, previous: current });
  }
  if (plan.changes.length > 0) catalogMapOf(wsPath, doc);
  return plan;
}

/**
 * Refuse a plan that holds an entry a release line behind, before anything is written: name each entry, the line the
 * written files need, and the upgrade how-to. The link names no section: the first one to take depends on the release
 * the project carries, which each section's own check tells. Raising a line is never `add`'s but postgres-migrate's
 * from 2.x (`RAISED_ACROSS_A_LINE`), since it can need changes elsewhere in the project.
 */
export function assertCatalogSufficient(projectRoot: string, plan: CatalogPlan): void {
  if (plan.refusals.length === 0) return;
  throw new Error(
    [
      `Nothing was changed: the catalog in ${path.join(projectRoot, 'pnpm-workspace.yaml')} is too old for the ` +
        'files this add writes:',
      ...plan.refusals.map(({ name, current, line }) => `  ${catalogKey(name)}: ${current} admits no ${name} ${line}.x`),
      `Updating it can need changes elsewhere in the project: ${TAKE_THE_UPGRADE_GUIDE}`,
    ].join('\n'),
  );
}

/**
 * Write a plan's changes into `pnpm-workspace.yaml`: a raised entry in place, a missing one the way `create` renders
 * the catalog, a scoped name single-quoted, before the first entry whose name sorts after it. A first-party name
 * among them also gets its licence entry in `osv-scanner.toml` when the project's lacks one
 * (`ensureFirstPartyLicenceEntries`), as `create` renders one for every first-party name in its catalog.
 */
export async function applyCatalogPlan(projectRoot: string, plan: CatalogPlan): Promise<void> {
  if (plan.changes.length === 0) return;
  const wsPath = path.join(projectRoot, 'pnpm-workspace.yaml');
  const doc = await readOrCreateWorkspaceDoc(wsPath);
  const existing = catalogMapOf(wsPath, doc);
  const map = existing ?? new yaml.YAMLMap();
  const keyOf = (pair: yaml.Pair): string => String(yaml.isScalar(pair.key) ? pair.key.value : pair.key);
  for (const { name, range } of plan.changes) {
    const held = map.items.find((pair) => keyOf(pair) === name);
    if (held !== undefined) {
      // In place, so the entry keeps its quoting and its comment.
      if (yaml.isScalar(held.value)) held.value.value = range;
      else held.value = new yaml.Scalar(range);
      continue;
    }
    const key = new yaml.Scalar(name);
    if (name.startsWith('@')) key.type = yaml.Scalar.QUOTE_SINGLE;
    const at = map.items.findIndex((pair) => keyOf(pair) > name);
    map.items.splice(at === -1 ? map.items.length : at, 0, new yaml.Pair(key, new yaml.Scalar(range)));
  }
  if (existing === undefined) doc.set('catalog', map);
  await writeFile(wsPath, doc.toString(), 'utf-8');
  await ensureFirstPartyLicenceEntries(projectRoot, plan.changes.map(({ name }) => name));
}

/**
 * Raise the project's catalog entry for postgres-migrate when it admits a release below the one the templates need
 * (`POSTGRES_MIGRATE_NEEDED`), add it when it is missing, or refuse it, before writing, when it admits no release from
 * 2.0.0 on: `planCatalog`'s rule for that one name, which raises a range admitting only 2.x too. Returns
 * what was written, or undefined when nothing was.
 */
export async function ensurePostgresMigrateCatalog(
  projectRoot: string,
): Promise<PostgresMigrateCatalogChange | undefined> {
  const plan = await planCatalog(projectRoot, [POSTGRES_MIGRATE]);
  assertCatalogSufficient(projectRoot, plan);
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
  if (previous === undefined) return `Added ${name} ${range} to the catalog: run \`pnpm install\`.`;
  return (
    `Raised the catalog's ${name} from ${previous} to ${range}, because this scaffold's templates need ` +
    `${NEEDED_FLOORS[name]!} or later. Run \`pnpm install\`.`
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
