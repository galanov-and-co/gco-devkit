import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { existsSync } from 'node:fs';
import * as yaml from 'yaml';
import semver from 'semver';
import type { Component } from '../../engine/template.js';
import type { DatabaseResource } from '../../manifest/read.js';
import {
  approvalsFor,
  BUILD_APPROVALS,
  DEPENDENCY_OVERRIDES,
  type FlooredComponent,
  getDependencySources,
  overridesFor,
  PEER_ALLOWANCES,
  peerAllowancesFor,
} from '../../dependencies/sources.js';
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

async function appendWorkspacePackage(wsPath: string, packagePath: string, first = false): Promise<void> {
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
    // An empty project's list is written `[]`, which would keep its one-line form as it grows.
    packageSeq.flow = false;
    if (first) packageSeq.items.unshift(new yaml.Scalar(packagePath));
    else packageSeq.add(new yaml.Scalar(packagePath));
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
  { first = false }: { first?: boolean } = {},
): Promise<void> {
  await appendWorkspacePackage(
    path.join(projectRoot, 'pnpm-workspace.yaml'),
    packagePath,
    first,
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

/** The string a mapping's entry is keyed by. */
const keyOf = (pair: yaml.Pair): string => String(yaml.isScalar(pair.key) ? pair.key.value : pair.key);

/** `value` as a scalar in single quotes. */
function quoted(value: string): yaml.Scalar<string> {
  const scalar = new yaml.Scalar(value);
  scalar.type = yaml.Scalar.QUOTE_SINGLE;
  return scalar;
}

/** A catalog entry's key, a scoped name single-quoted. */
const catalogKeyNode = (name: string): yaml.Scalar<string> =>
  name.startsWith('@') ? quoted(name) : new yaml.Scalar(name);

/**
 * Set the top-level `key`: in place when the workspace has it, else below `after` with a blank line above it, or at
 * the end when `after` is missing too.
 */
function setBelow(doc: yaml.Document, key: string, value: yaml.YAMLMap, after: string): void {
  const root = doc.contents;
  const at = yaml.isMap(root) && !root.has(key) ? root.items.findIndex((pair) => keyOf(pair) === after) : -1;
  if (!yaml.isMap(root) || at === -1) {
    doc.set(key, value);
    return;
  }
  const node = new yaml.Scalar(key);
  node.spaceBefore = true;
  root.items.splice(at + 1, 0, new yaml.Pair(node, value));
}

/** Insert `pair` above the first entry `order` lists after it, or at the end, so the order of the adds never shows. */
function insertInOrder(map: yaml.YAMLMap, pair: yaml.Pair, order: readonly string[]): void {
  const later = new Set(order.slice(order.indexOf(keyOf(pair)) + 1));
  const at = map.items.findIndex((item) => later.has(keyOf(item)));
  const first = map.items[0]?.key;
  // The parser holds the comment above the first entry on the map: give it back to its entry before one goes above.
  if (at === 0 && map.commentBefore && yaml.isScalar(first)) {
    first.commentBefore = map.commentBefore;
    map.commentBefore = null;
  }
  map.items.splice(at === -1 ? map.items.length : at, 0, pair);
}

/**
 * Add the named catalogs a component brings (`expo` and `mobile`, with a mobile component) to the workspace, below
 * its default catalog.
 *
 * This is their only writer: `create` renders a workspace without them and adds each component the way `add` does.
 * The notifier's caller is re-rendered from the updated component list on the same `add`, so `gco-doctor`'s
 * `expo-notifier` rule, which reads the two together, stays satisfied (`dependencies/named-catalogs.ts`).
 * Idempotent: an existing catalog of either name is left exactly as the project has it, so a project that has edited
 * a pin keeps its edit.
 */
export async function ensureNamedCatalogs(
  projectRoot: string,
  names: readonly string[],
): Promise<void> {
  if (names.length === 0) return;

  const wsPath = path.join(projectRoot, 'pnpm-workspace.yaml');
  const doc = await readOrCreateWorkspaceDoc(wsPath);
  const { catalogs } = await getDependencySources();
  const current = doc.get('catalogs', true);
  const map = mapOf(wsPath, 'catalogs', current);

  let changed = false;
  for (const name of names) {
    const entries = Object.entries(catalogs[name] ?? {});
    if (entries.length === 0 || map.has(name)) continue;
    const catalog = new yaml.YAMLMap();
    for (const [entry, spec] of entries) catalog.items.push(new yaml.Pair(catalogKeyNode(entry), quoted(spec)));
    map.items.push(new yaml.Pair(new yaml.Scalar(name), catalog));
    changed = true;
  }

  if (!changed) return;
  if (map !== current) setBelow(doc, 'catalogs', map, 'catalog');
  await writeFile(wsPath, doc.toString(), 'utf-8');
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
  const key = quoted(selector);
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
  components: readonly FlooredComponent[],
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
 * above it (gco-devkit#593), in the order of `DEPENDENCY_OVERRIDES`.
 *
 * This is their only writer: `create` renders none and adds each component and
 * database the way `add` does. Keyed on the selector alone: an entry already
 * present is left exactly as the project has it — its floor, its comments, its
 * position — so a project that raised a floor keeps the raise, and a second call
 * writes nothing. Other entries (`scaffold:dev`'s `link:` overrides) are kept.
 */
export async function ensureDependencyOverrides(
  projectRoot: string,
  components: readonly FlooredComponent[],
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
    insertInOrder(
      map,
      commentedEntry(override.selector, new yaml.Scalar(override.floor), override.reason, override.expiry),
      DEPENDENCY_OVERRIDES.map(({ selector }) => selector),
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

/**
 * Refuse, before anything is written, an `add` whose later `ensurePeerAllowances` or `ensureBuildApprovals` would
 * throw.
 */
export async function assertComponentRulesWritable(projectRoot: string, component: Component): Promise<void> {
  const wsPath = path.join(projectRoot, 'pnpm-workspace.yaml');
  const doc = await readOrCreateWorkspaceDoc(wsPath);
  if (peerAllowancesFor([component]).length > 0) peerAllowancesOf(wsPath, doc);
  if (approvalsFor([component]).length > 0) mapOf(wsPath, 'allowBuilds', doc.get('allowBuilds', true));
}

/**
 * Insert the `PEER_ALLOWANCES` `component` needs and the workspace lacks, in their order there. This is their only
 * writer, for `create` as for `add`. The weekly `check-overrides.yml` job removes one that suppresses nothing. An
 * entry the project has is left as it is.
 */
export async function ensurePeerAllowances(projectRoot: string, component: Component): Promise<void> {
  const allowances = peerAllowancesFor([component]);
  if (allowances.length === 0) return;
  const wsPath = path.join(projectRoot, 'pnpm-workspace.yaml');
  const doc = await readOrCreateWorkspaceDoc(wsPath);
  const map = peerAllowancesOf(wsPath, doc);
  const missing = allowances.filter(({ selector }) => !map.has(selector));
  if (missing.length === 0) return;
  for (const { selector, allowed, reason, expiry } of missing) {
    insertInOrder(
      map,
      commentedEntry(selector, quoted(allowed), reason, expiry),
      PEER_ALLOWANCES.map((allowance) => allowance.selector),
    );
  }
  map.flow = false;
  const [rules, allowed] = PEER_ALLOWANCES_PATH;
  if (!yaml.isMap(doc.get(rules, true))) setBelow(doc, rules, new yaml.YAMLMap(), 'overrides');
  doc.setIn([rules, allowed], map);
  await writeFile(wsPath, doc.toString(), 'utf-8');
}

/**
 * Insert the `BUILD_APPROVALS` `component` needs and the workspace's `allowBuilds` lacks. This is their only writer,
 * for `create` as for `add`. A ruling the project has, either way, is left as it is.
 */
export async function ensureBuildApprovals(projectRoot: string, component: Component): Promise<void> {
  const approvals = approvalsFor([component]);
  if (approvals.length === 0) return;
  const wsPath = path.join(projectRoot, 'pnpm-workspace.yaml');
  const doc = await readOrCreateWorkspaceDoc(wsPath);
  const current = doc.get('allowBuilds', true);
  const map = mapOf(wsPath, 'allowBuilds', current);
  const missing = approvals.filter(({ name }) => !map.has(name));
  if (missing.length === 0) return;
  for (const { name, allowed, reason } of missing) {
    const key = catalogKeyNode(name);
    key.commentBefore = ` ${reason}`;
    insertInOrder(map, new yaml.Pair(key, new yaml.Scalar(allowed)), BUILD_APPROVALS.map((approval) => approval.name));
  }
  map.flow = false;
  if (map !== current) setBelow(doc, 'allowBuilds', map, 'packages');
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
 * Plan the project's default catalog for the `catalog:` names in the files an `add` writes, and for the root `tools`
 * that read those files, reading nothing but `pnpm-workspace.yaml` and the scaffold's catalog, so it runs before
 * anything is written:
 * - a name the catalog lacks is written at the scaffold's value, but a tool it lacks is left out;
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
export async function planCatalog(
  projectRoot: string,
  names: Iterable<string>,
  tools: Iterable<string> = [],
): Promise<CatalogPlan> {
  const wsPath = path.join(projectRoot, 'pnpm-workspace.yaml');
  const doc = await readOrCreateWorkspaceDoc(wsPath);
  const { catalog: scaffold } = await getDependencySources();
  const plan: CatalogPlan = { changes: [], refusals: [] };
  const written = new Set(names);
  for (const name of new Set([...written, ...tools])) {
    const scaffolded = scaffold[name];
    if (scaffolded === undefined) continue;
    const held: unknown = doc.getIn(['catalog', name]);
    if (held === undefined || held === null) {
      if (!written.has(name)) continue;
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
 * (`ensureFirstPartyLicenceEntries`), as `create` renders one for every first-party name in the scaffold's catalog.
 */
export async function applyCatalogPlan(projectRoot: string, plan: CatalogPlan): Promise<void> {
  if (plan.changes.length === 0) return;
  const wsPath = path.join(projectRoot, 'pnpm-workspace.yaml');
  const doc = await readOrCreateWorkspaceDoc(wsPath);
  const existing = catalogMapOf(wsPath, doc);
  const map = existing ?? new yaml.YAMLMap();
  for (const { name, range } of plan.changes) {
    const held = map.items.find((pair) => keyOf(pair) === name);
    if (held !== undefined) {
      // In place, so the entry keeps its quoting and its comment.
      if (yaml.isScalar(held.value)) held.value.value = range;
      else held.value = new yaml.Scalar(range);
      continue;
    }
    const at = map.items.findIndex((pair) => keyOf(pair) > name);
    map.items.splice(
      at === -1 ? map.items.length : at,
      0,
      new yaml.Pair(catalogKeyNode(name), new yaml.Scalar(range)),
    );
  }
  if (existing === undefined) doc.set('catalog', map);
  await writeFile(wsPath, doc.toString(), 'utf-8');
  await ensureFirstPartyLicenceEntries(projectRoot, plan.changes.map(({ name }) => name));
}

/** postgres-migrate's change among `changes`, in the shape `describePostgresMigrateCatalogChange` reads. */
export function postgresMigrateChange(changes: readonly CatalogChange[]): PostgresMigrateCatalogChange | undefined {
  const change = changes.find(({ name }) => name === POSTGRES_MIGRATE);
  if (change === undefined) return undefined;
  return change.previous === undefined ? { range: change.range } : { range: change.range, previous: change.previous };
}

/**
 * The lines `add` prints for the catalog lines it wrote: every new entry on one line, and each raise on its own.
 * postgres-migrate's raise from 2.x says what it costs (`describePostgresMigrateCatalogChange`).
 */
export function describeCatalogChanges(changes: readonly CatalogChange[]): string[] {
  const added = changes.filter(({ previous }) => previous === undefined).map(({ name, range }) => `${name} ${range}`);
  return [
    ...(added.length === 0 ? [] : [`Added to the catalog: ${added.join(', ')}. Run \`pnpm install\`.`]),
    ...changes.flatMap(({ name, range, previous }) => {
      if (previous === undefined) return [];
      if (name === POSTGRES_MIGRATE) return [describePostgresMigrateCatalogChange({ range, previous })];
      return [
        `Raised the catalog's ${name} from ${previous} to ${range}, because this scaffold's templates need ` +
          `${NEEDED_FLOORS[name]!} or later. Run \`pnpm install\`.`,
      ];
    }),
  ];
}

/**
 * The line `add` prints for a raise of postgres-migrate. A raise from a range admitting 2.x is a major upgrade for every
 * `@postgres/*` package; a raise within 3.x names the value written apart from the release the templates need.
 */
export function describePostgresMigrateCatalogChange(change: Required<PostgresMigrateCatalogChange>): string {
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
