// noinspection ES6PreferShortImport

/**
 * The Durable Object hosts this worker binds, run as auxiliary workers in its integration tests. Each host's script
 * is built by `wrangler deploy --dry-run` in the tests' global setup (`host-workers-setup.ts`) into this worker's own
 * `.wrangler/hosts/<host>/`, so two callers of one host never write the same files, and the pool runs it beside the
 * worker under test with the classes its `wrangler.toml` exports. A unit test reaches no host: it passes a fake
 * (`fake-objects.ts`). Every other script this worker's `wrangler.toml` binds, a host in a unit test or a called worker
 * in any test, runs as a stand-in (`standInWorkers`), so the runtime starts with every binding defined.
 *
 * A host runs here with its vars and its own classes only. Its D1 databases, the other scripts it binds and its
 * `ASSETS` are not given to it, so a host method that reads one finds it undefined and fails inside the host's
 * code. Test that behaviour in the host's own suite, and fake the method in the caller (`fake-objects.ts`). The same
 * holds for a class whose `setup` or `deleteExternal` reaches past its own storage: name it in `OUT_OF_REACH` in
 * `bound-objects.integration.test.ts`, whose lifecycle run would fail on it.
 */
import { execFileSync } from 'node:child_process';
import { readdirSync, realpathSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import { experimental_readRawConfig } from 'wrangler';

import { bindings } from '../../src/worker.generated.js';

/** A bound host: its script name, its package directory, its config and where its built script goes. */
export interface HostWorker {
  readonly name: string;
  readonly dir: string;
  readonly outdir: string;
  readonly config: HostConfig;
}

interface HostConfig {
  readonly name: string;
  readonly compatibility_date: string;
  readonly compatibility_flags?: string[];
  readonly vars?: Record<string, string>;
  readonly exports?: Record<string, { readonly type?: string; readonly storage?: string }>;
}

/** The generated list, read through its common shape: an empty list's element type is `never`. */
const listed: readonly { readonly kind: string; readonly package?: string }[] = bindings;

/** The host package's directory, through this worker's `node_modules`; a host not installed there is named. */
function installedHost(projectRoot: string, packageName: string): string {
  try {
    return realpathSync(path.join(projectRoot, 'node_modules', ...packageName.split('/')));
  } catch {
    throw new Error(
      `The host "${packageName}" this worker binds is not installed in its node_modules: run pnpm install.`,
    );
  }
}

/** Each host package a `durable-object` binding names, once, resolved through this worker's `node_modules`. */
export function hostWorkers(projectRoot: string): HostWorker[] {
  const packages = [
    ...new Set(
      listed.flatMap((binding) =>
        binding.kind === 'durable-object' && binding.package !== undefined ? [binding.package] : [],
      ),
    ),
  ];
  return packages.map((packageName) => {
    const dir = installedHost(projectRoot, packageName);
    const { rawConfig } = experimental_readRawConfig({ config: path.join(dir, 'wrangler.toml') });
    const config = rawConfig as unknown as HostConfig;
    return {
      name: config.name,
      dir,
      outdir: path.join(projectRoot, '.wrangler', 'hosts', config.name),
      config,
    };
  });
}

interface HostModule {
  readonly type: 'ESModule' | 'Text';
  readonly path: string;
}

/**
 * Each host's module list, by its script name, on `globalThis`: the pool's options are read in the same process
 * before the global setup has built the script, and a module the dry run leaves beside the script (a migration's
 * `.sql`) only exists then, so the options hold this list and the setup fills it. Miniflare refuses `modulesRules`
 * here, so the list names each module's type.
 */
const MODULES = Symbol.for('gco.host-workers.modules');

function modulesOf(name: string): HostModule[] {
  const shared = globalThis as { [MODULES]?: Map<string, HostModule[]> };
  const registry = (shared[MODULES] ??= new Map<string, HostModule[]>());
  let modules = registry.get(name);
  if (modules === undefined) {
    modules = [];
    registry.set(name, modules);
  }
  return modules;
}

/** The note `wrangler deploy --outdir` writes beside the build, which no module imports. */
const WRANGLER_README = 'README.md';

/**
 * A file the host's build left that is neither a module type the pool is given nor a source map: loading the host
 * without it could pass a test the deployed host fails, so the setup stops instead.
 */
export class UnknownHostModuleError extends Error {
  constructor(
    readonly host: string,
    readonly file: string,
  ) {
    super(
      `${host}'s build left ${file}, of a type the auxiliary worker is not given: ` +
        'add its module type in tests/helpers/host-workers.ts.',
    );
    this.name = 'UnknownHostModuleError';
  }
}

/** Builds the host's top-level (local) script as a deploy would, without deploying it, and lists its modules. */
export function buildHostWorker(projectRoot: string, host: HostWorker): void {
  // The dry run adds to its out dir; a module an earlier build left must not load.
  rmSync(host.outdir, { recursive: true, force: true });
  execFileSync(
    path.join(projectRoot, 'node_modules', '.bin', 'wrangler'),
    ['deploy', '--dry-run', '--env', '', '--outdir', host.outdir],
    { cwd: host.dir, stdio: 'inherit' },
  );
  const files = readdirSync(host.outdir, { recursive: true, encoding: 'utf8' }).sort();
  const modules = modulesOf(host.name);
  modules.length = 0;
  // The entry first: Miniflare takes the list's first module as the main one.
  modules.push({ type: 'ESModule', path: path.join(host.outdir, 'index.js') });
  for (const file of files) {
    const full = path.join(host.outdir, file);
    if (file === 'index.js' || file.endsWith('.map') || file === WRANGLER_README) continue;
    if (statSync(full).isDirectory()) continue;
    if (file.endsWith('.js') || file.endsWith('.mjs')) {
      modules.push({ type: 'ESModule', path: full });
    } else if (file.endsWith('.sql')) {
      modules.push({ type: 'Text', path: full });
    } else {
      throw new UnknownHostModuleError(host.name, file);
    }
  }
}

/**
 * The pool's options for one host: its built modules, each migration the dry run leaves as a `.sql` module typed
 * `Text` (Miniflare's default rules cover only JavaScript), its vars, and each class it exports bound by its
 * upper-case name, which is what makes Miniflare export the class to a caller's `script_name` binding. Nothing
 * else of the host's `wrangler.toml` is given (see the file's comment).
 */
export function hostWorkerOptions(host: HostWorker) {
  const durableObjects = Object.fromEntries(
    Object.entries(host.config.exports ?? {})
      .filter(([, entry]) => entry.type === 'durable-object')
      .map(([className, entry]) => [
        className.toUpperCase(),
        { className, useSQLite: entry.storage === 'sqlite' },
      ]),
  );
  return {
    name: host.name,
    modules: modulesOf(host.name),
    modulesRoot: host.outdir,
    compatibilityDate: host.config.compatibility_date,
    compatibilityFlags: host.config.compatibility_flags ?? [],
    bindings: host.config.vars ?? {},
    durableObjects,
  };
}

/** This worker's own `wrangler.toml`: its cross-script bindings at its top level (the local env). */
interface CallerConfig {
  readonly compatibility_date: string;
  readonly durable_objects?: {
    readonly bindings?: readonly { readonly class_name: string; readonly script_name?: string }[];
  };
  readonly services?: readonly { readonly service: string }[];
}

/** A stand-in script: each bound class, empty, and a `fetch` that answers 404. */
function standInScript(classes: readonly string[]): string {
  return [
    "import { DurableObject } from 'cloudflare:workers';",
    ...classes.map((className) => `export class ${className} extends DurableObject {}`),
    'export default { fetch: () => new Response(null, { status: 404 }) };',
  ].join('\n');
}

/**
 * A stand-in for each script this worker binds that `running` does not run: each class a `durable-object` binding
 * names on it, empty, and a `fetch` answering 404 for a service binding. Nothing reaches through one; the runtime
 * refuses to start while a binding names a script it does not have.
 */
export function standInWorkers(wranglerConfigPath: string, running: readonly string[]) {
  const { rawConfig } = experimental_readRawConfig({ config: wranglerConfigPath });
  const config = rawConfig as unknown as CallerConfig;
  const classesByScript = new Map<string, Set<string>>();
  const scriptOf = (name: string): Set<string> => {
    let classes = classesByScript.get(name);
    if (classes === undefined) {
      classes = new Set<string>();
      classesByScript.set(name, classes);
    }
    return classes;
  };
  for (const binding of config.durable_objects?.bindings ?? []) {
    if (binding.script_name !== undefined && !running.includes(binding.script_name)) {
      scriptOf(binding.script_name).add(binding.class_name);
    }
  }
  for (const service of config.services ?? []) {
    if (!running.includes(service.service)) scriptOf(service.service);
  }
  return [...classesByScript].map(([name, classes]) => ({
    name,
    modules: true,
    script: standInScript([...classes]),
    compatibilityDate: config.compatibility_date,
    durableObjects: Object.fromEntries(
      [...classes].map((className) => [className.toUpperCase(), { className, useSQLite: true }]),
    ),
  }));
}
