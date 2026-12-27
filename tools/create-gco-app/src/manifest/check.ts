import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { WORKER_ROLES, isHost, workerRole, type Component, type WorkerRole } from '../engine/template.js';
import { areaProblem } from '../engine/api-prefix.js';
import { websiteDomainProblem } from '../engine/website-host.js';
import { BINDINGS_BEGIN_MARK, BINDINGS_END_MARK, GENERATED_TS_MARK } from '../generated/marks.js';
import { regionState } from '../generated/region.js';
import { workflowMarkProblem } from '../generated/workflow.js';
import { hasUiLibrary } from '../scaffold/project-files/ui-library.js';
import { plannedWorkflowNames } from '../scaffold/project-files/workflows.js';
import {
  BINDING_KIND_NAMES,
  bindableDbType,
  bindingEnvName,
  boundDatabaseNames,
  findBoundDatabase,
  onePostgresMismatch,
  quotedList,
  typedBindings,
  type Binding,
} from './bindings.js';
import { CLASSES_FILE, classModuleStem, classNameProblem, hostClassName } from './classes.js';
import { SPEC_FILENAME } from './find.js';
import { D1_MIGRATIONS_TABLE, type DatabaseResource, type ProjectManifest } from './read.js';

/** One way a project differs from what this version expects, and what to do about it. */
export interface Mismatch {
  mismatch: string;
  fix: string;
}

type ManifestSpec = Pick<ProjectManifest['spec'], 'components' | 'databases' | 'domain'>;

type ManifestExpectation = (components: Component[], databases: DatabaseResource[], projectDomain: string) => Mismatch[];

/** A retired `frontend` component is never read as an alias; a recorded `path` keeps its directory. */
const noFrontendComponents: ManifestExpectation = (components) => {
  const names = components.filter((c) => (c.type as string) === 'frontend').map((c) => c.name);
  if (names.length === 0) return [];
  const several = names.length > 1;
  return [
    {
      mismatch:
        `${SPEC_FILENAME} lists ${several ? 'components' : 'component'} ${quotedList(names)} as ` +
        `"type": "frontend", a type create-gco-app no longer reads.`,
      fix:
        `In ${SPEC_FILENAME}, write "type": "website" for ${quotedList(names)}; ` +
        `${several ? 'their' : 'its'} "path" stays as it is.`,
    },
  ];
};

const onePostgresDatabase: ManifestExpectation = (_components, databases) => {
  const found = onePostgresMismatch(databases);
  return found ? [found] : [];
};

/** The sentence naming the names a printed fix leaves out, none of which is a `dbType` database in the manifest. */
const leaveOut = (missing: string[], dbType: string): string =>
  ` Leave out ${quotedList(missing)}: the manifest has no ${dbType} database of ${missing.length > 1 ? 'those names' : 'that name'}.`;

/**
 * A non-worker's `databases` is a list of names: the compose renderer indexes it, so a string would read as its first
 * letter. The printed fix keeps only names the component can bind, so applying it is accepted on the next run.
 */
const databasesAreNames: ManifestExpectation = (components, databases) =>
  components
    .filter((c) => c.type !== 'worker' && c.databases !== undefined)
    .filter((c) => {
      const value: unknown = c.databases;
      return !Array.isArray(value) || value.some((n) => typeof n !== 'string');
    })
    .map((c) => {
      const value: unknown = c.databases;
      const listed: unknown[] = Array.isArray(value) ? value : [value];
      const named = [...new Set(listed.filter((n): n is string => typeof n === 'string'))];
      const dbType = bindableDbType(c.type);
      const kept = dbType === null ? [] : named.filter((n) => findBoundDatabase(c.type, databases, n));
      const missing = named.filter((n) => !kept.includes(n));
      const leftOut = missing.length > 0 && dbType !== null ? leaveOut(missing, dbType) : '';
      const why = dbType === null ? `a ${c.type} binds no database` : `it names no ${dbType} database in the manifest`;
      return {
        mismatch: `Component "${c.type}/${c.name}" in ${SPEC_FILENAME} has "databases": ${JSON.stringify(value)}, which is not a list of database names.`,
        fix:
          kept.length > 0
            ? `Replace it with "databases": ${JSON.stringify(kept)}.${leftOut}`
            : `Remove "databases" from "${c.name}" in ${SPEC_FILENAME}: ${why}.`,
      };
    });

/** A worker binds through `bindings`; its old `databases` key is refused, never read as `d1` bindings. */
const noWorkerDatabases: ManifestExpectation = (components, databases) =>
  components
    .filter((c) => c.type === 'worker' && c.databases !== undefined)
    .map((c) => {
      const listed: unknown[] = Array.isArray(c.databases) ? c.databases : [c.databases];
      const named = listed.filter((n): n is string => typeof n === 'string');
      const names = [...new Set([...boundDatabaseNames(c), ...named])];
      const kept = names.filter((n) => findBoundDatabase('worker', databases, n));
      const missing = names.filter((n) => !kept.includes(n));
      const others = typedBindings(c).filter((b) => b.kind !== 'd1');
      const bindings = JSON.stringify([...kept.map((to) => ({ kind: 'd1', to })), ...others]);
      const leftOut = missing.length > 0 ? leaveOut(missing, 'd1') : '';
      return {
        mismatch: `Worker "${c.name}" in ${SPEC_FILENAME} binds through "databases", which create-gco-app no longer reads.`,
        fix: `Replace its "databases" with "bindings": ${bindings}.${leftOut}`,
      };
    });

/** Whether `entry` is a binding this version reads: a known kind and a target, and a class for a Durable Object. */
function isReadableBinding(entry: unknown): boolean {
  if (typeof entry !== 'object' || entry === null) return false;
  const { kind, to, class: className } = entry as { kind?: unknown; to?: unknown; class?: unknown };
  if (!(BINDING_KIND_NAMES as readonly unknown[]).includes(kind) || typeof to !== 'string' || to.length === 0) {
    return false;
  }
  if (kind === 'durable-object') return typeof className === 'string' && classNameProblem(className) === undefined;
  return className === undefined;
}

const workerBindingsReadable: ManifestExpectation = (components) =>
  components
    .filter((c) => c.type === 'worker' && c.bindings !== undefined)
    .filter((c) => !Array.isArray(c.bindings) || !c.bindings.every(isReadableBinding))
    .map((c) => ({
      mismatch: `Worker "${c.name}" in ${SPEC_FILENAME} has "bindings" this version cannot read: ${JSON.stringify(c.bindings)}.`,
      fix:
        'Write them as a list of {"kind":"d1","to":"<database>"}, {"kind":"durable-object","to":"<host>","class":"<Class>"} ' +
        'and {"kind":"worker","to":"<worker>"}; those are the kinds this version knows.',
    }));

const onlyWorkersHoldBindings: ManifestExpectation = (components) =>
  components
    .filter((c) => c.type !== 'worker' && c.bindings !== undefined)
    .map((c) => ({
      mismatch: `Component "${c.type}/${c.name}" has "bindings", which only a worker holds.`,
      fix:
        c.type === 'go'
          ? `In ${SPEC_FILENAME}, name its Postgres databases in "databases" and remove "bindings".`
          : `Remove "bindings" from "${c.name}" in ${SPEC_FILENAME}.`,
    }));

const uniqueComponentNames: ManifestExpectation = (components) =>
  [...new Set(components.map((c) => c.name))].flatMap((name) => {
    const named = components.filter((c) => c.name === name);
    if (named.length < 2) return [];
    return [
      {
        mismatch:
          `Component name "${name}" appears ${named.length} times in ${SPEC_FILENAME} ` +
          `(${named.map((c) => c.type).join(', ')}): a name is unique across types.`,
        fix: `Rename all but one, in ${SPEC_FILENAME} and on disk.`,
      },
    ];
  });

const uniqueDatabaseNames: ManifestExpectation = (_components, databases) =>
  [...new Set(databases.map((d) => `${d.type}/${d.name}`))].flatMap((key) => {
    const named = databases.filter((d) => `${d.type}/${d.name}` === key);
    if (named.length < 2) return [];
    const { type, name } = named[0]!;
    return [
      {
        mismatch: `${type} database name "${name}" appears ${named.length} times in ${SPEC_FILENAME}: a name is unique within its type.`,
        fix: `Remove or rename all but one in ${SPEC_FILENAME}.`,
      },
    ];
  });

/**
 * A D1 database journals in `D1_MIGRATIONS_TABLE`, or in wrangler's default when it records none; a Postgres
 * database records none. Any other value differs from what its `wrangler.toml` files set, and renaming a journal makes
 * wrangler apply every migration again.
 */
const journalTableKnown: ManifestExpectation = (_components, databases) =>
  databases
    .filter((d) => d.migrationsTable !== undefined && (d.type !== 'd1' || d.migrationsTable !== D1_MIGRATIONS_TABLE))
    .map((d) => ({
      mismatch:
        `${d.type} database "${d.name}" in ${SPEC_FILENAME} has "migrationsTable": ${JSON.stringify(d.migrationsTable)}; ` +
        (d.type === 'd1'
          ? `a D1 database records "${D1_MIGRATIONS_TABLE}", or nothing for wrangler's default.`
          : `a ${d.type} database records none.`),
      fix:
        d.type === 'd1'
          ? `Write "migrationsTable": "${D1_MIGRATIONS_TABLE}" only for a database whose wrangler.toml files set ` +
            `migrations_table = "${D1_MIGRATIONS_TABLE}"; otherwise remove the key.`
          : `Remove "migrationsTable" from "${d.name}".`,
    }));

/** Two bindings with one env name render it twice in `wrangler.toml` and the generated file, which wrangler rejects. */
const uniqueWorkerBindings: ManifestExpectation = (components) =>
  components
    .filter((c) => c.type === 'worker')
    .flatMap((c) => {
      const names = typedBindings(c).map(bindingEnvName);
      const repeated = [...new Set(names.filter((n, i) => names.indexOf(n) !== i))];
      if (repeated.length === 0) return [];
      const targets = typedBindings(c)
        .filter((b) => repeated.includes(bindingEnvName(b)))
        .map((b) => (b.class === undefined ? b.to : `${b.to} ${b.class}`));
      return [
        {
          mismatch:
            `Worker "${c.name}" in ${SPEC_FILENAME} binds ${quotedList([...new Set(targets)])} more than once` +
            (new Set(targets).size > 1 ? `, under one env name (${repeated.join(', ')}).` : '.'),
          fix: 'Keep one entry for each in its "bindings".',
        },
      ];
    });

/** Why a cross-script binding names no worker it can bind, or undefined when it does; `add binding` refuses on it too. */
export function crossScriptProblem(component: Component, binding: Binding, components: Component[]): string | undefined {
  if (binding.to === component.name) return 'binds itself: a worker reaches its own classes and code directly';
  const target = components.find((c) => c.type === 'worker' && c.name === binding.to);
  if (binding.kind === 'durable-object') {
    if (isHost(component)) {
      return (
        'is on a host: hosts deploy side by side, so a host could go out before the class it binds; ' +
        'bind the class from an HTTP worker instead'
      );
    }
    if (target === undefined) return `names host "${binding.to}", which the manifest does not have`;
    if (!isHost(target)) return `names "${binding.to}", which is not a host of Durable Object classes`;
    if (!(target.classes ?? []).includes(binding.class ?? '')) {
      return `names class "${binding.class ?? ''}", which host "${binding.to}" does not hold`;
    }
    return undefined;
  }
  if (target === undefined) return `names worker "${binding.to}", which the manifest does not have`;
  if (isHost(target)) return `names "${binding.to}", a host: bind its class with kind "durable-object" instead`;
  return undefined;
}

/** Every Durable Object and service binding names another worker that holds what it binds. */
const crossScriptBindingsResolve: ManifestExpectation = (components) =>
  components
    .filter((c) => c.type === 'worker')
    .flatMap((component) =>
      typedBindings(component)
        .filter((b) => b.kind !== 'd1')
        .flatMap((binding) => {
          const problem = crossScriptProblem(component, binding, components);
          if (problem === undefined) return [];
          return [
            {
              mismatch: `Worker "${component.name}"'s ${binding.kind} binding ${problem}.`,
              fix: `Remove it from "${component.name}"'s "bindings" in ${SPEC_FILENAME}: every command refuses this project until then.`,
            },
          ];
        }),
    );

/** Every bound name resolves to a database of the type the component binds; `add` never writes one that does not. */
const bindingsResolve: ManifestExpectation = (components, databases) =>
  components.flatMap((component) => {
    const dbType = bindableDbType(component.type);
    const key = component.type === 'worker' ? 'bindings' : 'databases';
    return [...new Set(boundDatabaseNames(component))].flatMap((name) => {
      if (dbType !== null && findBoundDatabase(component.type, databases, name)) return [];
      const others = databases.filter((d) => d.name === name).map((d) => d.type);
      const is = others.length === 0 ? '' : ` ("${name}" is ${others.map((t) => `a ${t}`).join(' and ')} database)`;
      const what =
        dbType === null ? `a ${component.type} binds no database` : `the manifest has no ${dbType} database "${name}"`;
      return [
        {
          mismatch: `Component "${component.type}/${component.name}" binds "${name}", and ${what}${is}.`,
          fix: `Remove "${name}" from "${component.name}"'s "${key}" in ${SPEC_FILENAME}: every command refuses this project until then.`,
        },
      ];
    });
  });

/** A worker's `i18n` is `true`, the i18n part, or absent: `gco-i18n sync` reads nothing else on a worker. */
const workerI18nIsTrue: ManifestExpectation = (components) =>
  components
    .filter((c) => c.type === 'worker' && c.i18n !== undefined && (c.i18n as unknown) !== true)
    .map((c) => ({
      mismatch: `Worker "${c.name}" in ${SPEC_FILENAME} has "i18n": ${JSON.stringify(c.i18n)}; a worker records "i18n": true, or nothing.`,
      fix:
        `Remove the key; then \`create-gco-app add i18n ${c.name}\` gives it the i18n part, for a worker that shows ` +
        'people text.',
    }));

/** Only a worker has a role, and only a worker of role `durable-object` lists classes. */
const roleAndClassesOnWorkers: ManifestExpectation = (components) =>
  components
    .filter((c) => c.type !== 'worker' && (c.role !== undefined || c.classes !== undefined))
    .map((c) => {
      const keys = [c.role !== undefined ? '"role"' : '', c.classes !== undefined ? '"classes"' : ''].filter(Boolean);
      return {
        mismatch: `Component "${c.type}/${c.name}" in ${SPEC_FILENAME} has ${keys.join(' and ')}, which only a worker holds.`,
        fix: `Remove ${keys.join(' and ')} from "${c.name}" in ${SPEC_FILENAME}.`,
      };
    });

/** A worker's `role` is one this version knows, or absent for `http`. */
const workerRoleKnown: ManifestExpectation = (components) =>
  components
    .filter((c) => c.type === 'worker' && c.role !== undefined && !(WORKER_ROLES as readonly unknown[]).includes(c.role))
    .map((c) => ({
      mismatch: `Worker "${c.name}" in ${SPEC_FILENAME} has "role": ${JSON.stringify(c.role)}, a role this version does not know.`,
      fix: `Write "role": "durable-object" for a host of Durable Object classes, or remove the key for an HTTP worker.`,
    }));

/** An HTTP worker lists no classes: a class lives in a host. */
const noClassesOnHttpWorkers: ManifestExpectation = (components) =>
  components
    .filter((c) => c.type === 'worker' && (c.role ?? 'http') === 'http' && c.classes !== undefined)
    .map((c) => ({
      mismatch: `Worker "${c.name}" in ${SPEC_FILENAME} lists "classes" and is not a host: only a worker of "role": "durable-object" holds classes.`,
      fix:
        `Remove "classes" from "${c.name}" in ${SPEC_FILENAME}; ` +
        '`create-gco-app add durable-object <host> --class <Class>` puts a class in a host.',
    }));

/** Why a host's `classes` cannot be read, or undefined when it is a list of unique class names. */
function hostClassesProblem(classes: unknown): string | undefined {
  if (classes === undefined) return 'records no "classes"';
  if (!Array.isArray(classes) || classes.some((n) => typeof n !== 'string')) {
    return `has "classes": ${JSON.stringify(classes)}, which is not a list of class names`;
  }
  const names = classes as string[];
  const bad = names.map(classNameProblem).filter((p): p is string => p !== undefined);
  if (bad.length > 0) return `lists a class it cannot hold: ${bad.join('; ')}`;
  const stems = names.map(classModuleStem);
  const repeated = names.filter((_, i) => stems.indexOf(stems[i]!) !== i);
  if (repeated.length > 0) return `lists ${quotedList([...new Set(repeated)])} twice, or two classes sharing a module name`;
  return undefined;
}

/** A host lists its classes, each a class name, once; an empty list is a host whose classes the product removed. */
const hostClassesReadable: ManifestExpectation = (components) =>
  components
    .filter((c) => isHost(c))
    .flatMap((c) => {
      const problem = hostClassesProblem(c.classes);
      if (problem === undefined) return [];
      const fallback = c.classes === undefined ? [hostClassName(c.name)] : [];
      return [
        {
          mismatch: `Host "${c.name}" in ${SPEC_FILENAME} ${problem}.`,
          fix:
            c.classes === undefined
              ? `Write "classes": ${JSON.stringify(fallback)} on "${c.name}", or the names its classes have.`
              : `Write "classes" on "${c.name}" as a list of unique PascalCase class names.`,
        },
      ];
    });

/**
 * Only a website records a `domain`: its own production host, at whose root it serves (`websiteHost`). Each is a host
 * name, and shares no host with another website or the project (`websiteDomainProblem`). One equal to the project's
 * `domain` is read as none (`websiteHost`).
 */
const websiteDomainsReadable: ManifestExpectation = (components, _databases, projectDomain) =>
  components
    .filter((c) => c.domain !== undefined && !(c.type === 'website' && c.domain === projectDomain))
    .flatMap((c) => {
      if (c.type !== 'website') {
        return [
          {
            mismatch: `Component "${c.type}/${c.name}" in ${SPEC_FILENAME} has "domain", which only a website holds.`,
            fix: `Remove "domain" from "${c.name}" in ${SPEC_FILENAME}.`,
          },
        ];
      }
      const value: unknown = c.domain;
      const problem =
        typeof value === 'string'
          ? websiteDomainProblem(c.name, value, projectDomain, components)
          : `${JSON.stringify(value)} is not a host name`;
      if (problem === undefined) return [];
      return [
        {
          mismatch: `Website "${c.name}" in ${SPEC_FILENAME} has "domain": ${problem}.`,
          fix:
            `Write "domain" as the website's own host, such as app.example.com, or remove it for a website on the ` +
            'project\'s "domain".',
        },
      ];
    });

/**
 * A backend records `area`, its place under `/api`, or `"internal": true`, and no other component does (`areaProblem`).
 * One with neither is from before areas and keeps its address. Whether a nested area's parent serves a path it would
 * take is for `add` and gco-doctor to say, which read the specs.
 */
const areasReadable: ManifestExpectation = (components) =>
  components
    .filter((c) => (c.area as unknown) !== undefined || (c.internal as unknown) !== undefined)
    .flatMap((c) => {
      const label = `Component "${c.type}/${c.name}" in ${SPEC_FILENAME}`;
      if (c.area !== undefined && typeof (c.area as unknown) !== 'string') {
        return [{ mismatch: `${label} has "area": ${JSON.stringify(c.area)}.`, fix: 'Write "area" as a string, such as "user".' }];
      }
      if (c.internal !== undefined && (c.internal as unknown) !== true) {
        return [{ mismatch: `${label} has "internal": ${JSON.stringify(c.internal)}.`, fix: 'Write "internal": true, or remove the key.' }];
      }
      const problem = areaProblem(c, components, () => []);
      return problem === undefined ? [] : [{ mismatch: `${label}: ${problem}.`, fix: 'Correct its "area" or "internal".' }];
    });

const MANIFEST_EXPECTATIONS: ManifestExpectation[] = [
  noFrontendComponents,
  onePostgresDatabase,
  noWorkerDatabases,
  databasesAreNames,
  workerBindingsReadable,
  onlyWorkersHoldBindings,
  uniqueComponentNames,
  uniqueDatabaseNames,
  journalTableKnown,
  uniqueWorkerBindings,
  bindingsResolve,
  crossScriptBindingsResolve,
  workerI18nIsTrue,
  roleAndClassesOnWorkers,
  workerRoleKnown,
  noClassesOnHttpWorkers,
  hostClassesReadable,
  websiteDomainsReadable,
  areasReadable,
];

function manifestMismatches({ components, databases, domain }: ManifestSpec): Mismatch[] {
  return MANIFEST_EXPECTATIONS.flatMap((expectation) => expectation(components, databases, domain));
}

function refusal(found: Mismatch[]): Error {
  const lines = found.map(({ mismatch, fix }) => `${mismatch} ${fix}`);
  if (lines.length === 1) return new Error(lines[0]);
  return new Error(
    `This project is not what this version of create-gco-app expects:\n${lines.map((l) => `  - ${l}`).join('\n')}`,
  );
}

/** Refuse a manifest that breaks an expectation, naming every one it breaks. Runs on every read. */
export function assertManifestExpected(spec: ManifestSpec): void {
  const found = manifestMismatches(spec);
  if (found.length > 0) throw refusal(found);
}

async function isDirectory(root: string, recordedPath: unknown): Promise<boolean> {
  if (typeof recordedPath !== 'string') return false;
  try {
    return (await stat(path.join(root, recordedPath))).isDirectory();
  } catch {
    return false;
  }
}

/** Each component and database the manifest records has its directory. */
async function recordedPathsExist(root: string, manifest: Pick<ProjectManifest, 'spec'>): Promise<Mismatch[]> {
  const recorded = [
    ...manifest.spec.components.map((c) => ({ what: `Component "${c.type}/${c.name}"`, at: c.path })),
    ...manifest.spec.databases.map((d) => ({ what: `Database "${d.type}/${d.name}"`, at: d.path })),
  ];
  const present = await Promise.all(recorded.map(({ at }) => isDirectory(root, at)));
  return recorded
    .filter((_, i) => !present[i])
    .map(({ what, at }) => ({
      mismatch: `${what} records path "${String(at)}", which is not a directory.`,
      fix: `Restore the directory, or correct its "path" in ${SPEC_FILENAME}.`,
    }));
}

async function readIfExists(file: string): Promise<string | undefined> {
  try {
    return await readFile(file, 'utf-8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

/**
 * Each worker holds its generated file, opened by its mark, and a closed bindings region in its `wrangler.toml`; a
 * host holds its classes module too.
 */
async function workerGeneratedParts(root: string, components: Component[], renderingHost?: string): Promise<Mismatch[]> {
  const found: Mismatch[] = [];
  for (const worker of components.filter((c) => c.type === 'worker')) {
    if (!(await isDirectory(root, worker.path))) continue;
    const generated = path.posix.join(worker.path, 'src/worker.generated.ts');
    const text = await readIfExists(path.join(root, generated));
    if (text === undefined || (text.split('\n')[0] ?? '').trimEnd() !== GENERATED_TS_MARK) {
      found.push({
        mismatch: `Worker "${worker.name}" has no generated bindings file: ${generated} is ${text === undefined ? 'missing' : `not opened by "${GENERATED_TS_MARK}"`}.`,
        fix:
          `Write ${generated} as this version renders it for the worker (a fresh scaffold of the same manifest ` +
          'holds it), and read the env schema, the lint config and the test env from it.',
      });
    }
    if (isHost(worker) && worker.name !== renderingHost) {
      const classes = path.posix.join(worker.path, CLASSES_FILE);
      const reexports = await readIfExists(path.join(root, classes));
      if (reexports === undefined || (reexports.split('\n')[0] ?? '').trimEnd() !== GENERATED_TS_MARK) {
        found.push({
          mismatch: `Host "${worker.name}" has no generated classes module: ${classes} is ${reexports === undefined ? 'missing' : `not opened by "${GENERATED_TS_MARK}"`}.`,
          fix: `Run \`create-gco-app add durable-object ${worker.name}\`, which writes it from the host's "classes".`,
        });
      }
    }
    const wrangler = path.posix.join(worker.path, 'wrangler.toml');
    const config = await readIfExists(path.join(root, wrangler));
    const state = config === undefined ? 'missing' : regionState(config);
    if (state === 'doubled') {
      found.push({
        mismatch: `Worker "${worker.name}"'s ${wrangler} holds more than one "${BINDINGS_BEGIN_MARK}" line.`,
        fix: `Keep one region in ${wrangler}, from its "${BINDINGS_BEGIN_MARK}" line through "${BINDINGS_END_MARK}", and delete the other.`,
      });
    } else if (state !== 'closed') {
      found.push({
        mismatch: `Worker "${worker.name}"'s ${wrangler} ${state === 'missing' ? 'holds no generated bindings region' : 'never closes its generated bindings region'}.`,
        fix:
          `Move every environment's bindings in ${wrangler} into one region at the end of the file, as this ` +
          `version renders it: from the line "${BINDINGS_BEGIN_MARK}" through the line "${BINDINGS_END_MARK}".`,
      });
    }
  }
  return found;
}

/**
 * Each workflow file create-gco-app writes for the manifest, where it exists, holds its marks. A product's own
 * workflow file, under a name no template renders for the manifest, is never read.
 */
async function workflowMarks(root: string, components: Component[], databases: DatabaseResource[]): Promise<Mismatch[]> {
  const found: Mismatch[] = [];
  for (const name of await plannedWorkflowNames(components, databases, hasUiLibrary(root))) {
    const rel = path.posix.join('.github', 'workflows', name);
    const text = await readIfExists(path.join(root, rel));
    if (text === undefined) continue;
    const problem = workflowMarkProblem(rel, text);
    if (problem === undefined) continue;
    found.push({
      mismatch: `${rel} is a file create-gco-app writes, and it is not marked as generated: ${problem}.`,
      fix:
        "Rename it to a name of the product's own, such as product-<name>.yml, or restore its marks; " +
        '`add` writes the generated file again where it is missing.',
    });
  }
  return found;
}

/**
 * The i18n part's pieces `checkProject` reads in a worker, relative to its directory, by role: an HTTP worker's locale
 * negotiation, a host's renderer.
 */
const I18N_PART_FILES: Record<WorkerRole, readonly string[]> = {
  http: ['src/i18n/request.ts', 'src/i18n/negotiate.ts'],
  'durable-object': ['src/i18n/render.ts'],
};
const I18N_SYNC_SCRIPT = 'i18n:sync';

/** `a`, `a and b`, `a, b and c`. */
function inProse(items: string[]): string {
  return items.length < 2 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)!}`;
}

/** Each piece of the i18n part `checkProject` reads in `worker`, by its name in a message, and whether it is there. */
export async function i18nPartPieces(root: string, worker: Component): Promise<{ name: string; present: boolean }[]> {
  const pieces: { name: string; present: boolean }[] = [];
  for (const rel of I18N_PART_FILES[workerRole(worker)]) {
    const file = path.posix.join(worker.path, rel);
    pieces.push({ name: file, present: (await readIfExists(path.join(root, file))) !== undefined });
  }
  const pkgFile = path.posix.join(worker.path, 'package.json');
  const pkg = await readIfExists(path.join(root, pkgFile));
  const scripts = pkg === undefined ? {} : ((JSON.parse(pkg) as { scripts?: Record<string, unknown> }).scripts ?? {});
  pieces.push({ name: `"${I18N_SYNC_SCRIPT}" script in ${pkgFile}`, present: I18N_SYNC_SCRIPT in scripts });
  return pieces;
}

/** A worker with `"i18n": true` holds every piece of the i18n part; one without holds none. */
async function workerI18nParts(root: string, components: Component[]): Promise<Mismatch[]> {
  const found: Mismatch[] = [];
  for (const worker of components.filter((c) => c.type === 'worker')) {
    if (!(await isDirectory(root, worker.path))) continue;
    const pieces = await i18nPartPieces(root, worker);
    if (worker.i18n === true) {
      const missing = pieces.filter((p) => !p.present).map((p) => p.name);
      if (missing.length === 0) continue;
      found.push({
        mismatch: `Worker "${worker.name}" records "i18n": true and lacks the i18n part's ${inProse(missing)}.`,
        fix: `Run \`create-gco-app add i18n ${worker.name}\`, which writes the missing pieces.`,
      });
    } else {
      const held = pieces.filter((p) => p.present).map((p) => p.name);
      if (held.length === 0) continue;
      found.push({
        mismatch:
          `Worker "${worker.name}" holds the i18n part (${inProse(held)}), and ${SPEC_FILENAME} does not record ` +
          '"i18n": true for it.',
        fix: `Write "i18n": true on "${worker.name}" in ${SPEC_FILENAME}.`,
      });
    }
  }
  return found;
}

/** What a command about to act tells `checkProject`. */
export interface CheckOptions {
  /**
   * `add i18n` is about to fill in a worker's i18n part: no worker's part is read. Another worker's mismatch is that
   * worker's own `add i18n` to fix.
   */
  fillingI18n?: true;
  /**
   * `add durable-object` is about to rewrite this host's generated parts from its "classes": its classes module is not
   * read, which the command writes.
   */
  renderingHost?: string;
}

/** Every way the manifest and the project structure differ from what this version expects. */
export async function checkProject(
  root: string,
  manifest: Pick<ProjectManifest, 'spec'>,
  options: CheckOptions = {},
): Promise<Mismatch[]> {
  const { components, databases } = manifest.spec;
  const unread = manifestMismatches(manifest.spec);
  const structure = [...(await recordedPathsExist(root, manifest))];
  // The structure the manifest implies is read only from a manifest this version reads.
  if (unread.length === 0) {
    structure.push(...(await workerGeneratedParts(root, components, options.renderingHost)));
    if (options.fillingI18n !== true) structure.push(...(await workerI18nParts(root, components)));
    structure.push(...(await workflowMarks(root, components, databases)));
  }
  return [...unread, ...structure];
}

/** Run `checkProject` and refuse, naming each mismatch. Every command that acts on a project calls this first. */
export async function refuseUnexpectedProject(
  root: string,
  manifest: Pick<ProjectManifest, 'spec'>,
  options: CheckOptions = {},
): Promise<void> {
  const found = await checkProject(root, manifest, options);
  if (found.length > 0) throw refusal(found);
}
