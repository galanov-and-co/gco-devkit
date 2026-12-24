/**
 * The generate phase.
 *
 * Scaffolds a scenario into an ISOLATED per-scenario temp dir and links the
 * CURRENT devkit checkout via `useLocalDeps` so every later phase exercises
 * THIS code, not published packages. Any generation failure is a generation
 * bug — these helpers throw, and the calling test fails.
 *
 * Generation entry points (create and add are both required, since add-only
 * behaviour drifts from create):
 *  - `generateViaCreate`  — programmatic `createProject()` (all scenarios).
 *  - `generateViaAdd`     — start minimal, then `addComponent`/`addDatabase`/
 *                           `addSchema`/`addBinding` incrementally (hook-set drift,
 *                           workflow emission, compose updates are add-only).
 *  - `generateViaCli`     — the REAL CLI as a subprocess, for one scenario, to
 *                           prove end-to-end fidelity of the binary itself.
 *
 * The `install` flag drives the lockfile decision — see `generateLockfile`.
 */

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { createProject } from '../../src/create.js';
import {
  addBinding,
  addComponent,
  addDurableObject,
  addI18n,
  addDatabase,
  addSchema,
  type BindingTarget,
} from '../../src/add.js';
import { useLocalDeps } from '../../src/dev/deps.js';
import { nodeReleaseAgeDeps } from '../../src/release-age/node-deps.js';
import { installWithReleaseAgeRetry, type ReleaseAgeDeps } from '../../src/release-age/retry.js';
import type { I18nBlock } from '../../src/manifest/read.js';
import type { Scenario } from '../scenarios.js';
import { makeScenarioDir, projectDirFor } from './workspace.js';
import { runCommand } from './exec.js';
import type { CommandResult } from './exec.js';
import { DEVKIT_ROOT, PACKAGE_ROOT } from './devkit-root.js';

// Re-exported so the harness barrel and its existing consumers are unchanged.
// The definition lives in `devkit-root.js` because the devkit-only tests that
// need it run under the default `pnpm test` config, where importing this module
// would drag the scaffolder and `exec.ts`'s import-time signal handlers in.
export { DEVKIT_ROOT };

/** The real CLI entrypoint, run by `generateViaCli`. */
const CLI_ENTRYPOINT = path.join(PACKAGE_ROOT, 'src', 'index.ts');
const TSX_BIN = path.join(PACKAGE_ROOT, 'node_modules', '.bin', 'tsx');

/** Stable project name for every generated scaffold. */
const PROJECT_NAME = 'acceptance-app';
const ORG = 'galanov-and-co';
const DOMAIN = 'acceptance.local';

/** How the generate phase was driven — recorded on the result for assertions/diagnostics. */
export type GenerationMode = 'create' | 'add' | 'cli';

/** The product of the generate phase — everything later phases need. */
export interface GeneratedScaffold {
  /** The scenario this scaffold was generated from. */
  readonly scenario: Scenario;
  /** Which entry point produced it. */
  readonly mode: GenerationMode;
  /** Absolute path of the generated project root (contains `.gco.spec.json`). */
  readonly projectDir: string;
  /** Absolute path of the isolated parent temp dir (cleanup unit). */
  readonly scenarioDir: string;
  /** True when a `pnpm-lock.yaml` was generated (frozen-install ready). */
  readonly hasLockfile: boolean;
}

export interface GenerateOptions {
  /**
   * When true, link the current devkit checkout into the `overrides:` block of
   * the scaffold's `pnpm-workspace.yaml` — the only place pnpm reads them —
   * so build/run installs resolve `@galanov-and-co/*` to THIS code. Default true — the whole point of the suite. Disable only for
   * a deliberate published-deps test.
   */
  linkLocalDeps?: boolean;
  /**
   * When true, generate a `pnpm-lock.yaml` after scaffolding so build/run can
   * `pnpm install --frozen-lockfile` deterministically. Default false —
   * the structure tier never installs, so it skips the (slow) lockfile step.
   * build/run generation helpers pass `true`.
   */
  generateLockfile?: boolean;
  /**
   * The spec's `i18n` block for the generated project.
   *
   * OMITTED ⇒ the scaffolder's own default, `{ defaultLocale: 'en', maxTier: 1 }`
   * (`DEFAULT_I18N`): English and every Tier 0 and Tier 1 language. A test that
   * needs a different language set passes another `maxTier` (or a block the
   * scaffolder must refuse).
   */
  i18n?: I18nBlock;
  /**
   * Run `go mod tidy` in each go component, as `create` does. Default true.
   * False only where the tree must not depend on the host's Go toolchain or the
   * module proxy: the parity scaffold list.
   */
  goModTidy?: boolean;
}

// ─── Lockfile ───────────────────────────────────────────────────────────────

/**
 * Generate a `pnpm-lock.yaml` for a freshly scaffolded project.
 *
 * The generate phase GENERATES the lockfile via
 * `pnpm install --lockfile-only`. Rationale:
 *  - `--lockfile-only` resolves the full dependency graph and writes
 *    `pnpm-lock.yaml` WITHOUT materializing `node_modules` — fast, and it
 *    keeps the "generate" and "install" phases cleanly separable.
 *  - With a committed lockfile, build/run can `pnpm install --frozen-lockfile`,
 *    which is deterministic and fails loudly on drift.
 *  - Dev scaffolds intentionally ship none — this is acceptance-only.
 *
 * `--ignore-scripts` keeps lockfile generation side-effect-free (no postinstall
 * codegen). Throws on failure — a scaffold whose deps cannot resolve is a
 * generation/template bug, exactly what the generate phase must catch.
 *
 * It resolves under the scaffold's own maturity gate: no `--config.*` flag and
 * no environment of its own, either of which would relax the gate for this one
 * command where no row can see it afterwards. `generate.unit.test.ts` pins the
 * call.
 */
export async function runLockfileOnly(
  projectDir: string,
  releaseAge: ReleaseAgeDeps = nodeReleaseAgeDeps({ cwd: projectDir, log: console.log }),
): Promise<void> {
  // A version still inside the release-age gate is waited out, never exempted (`src/release-age/retry.ts`).
  const result = await installWithReleaseAgeRetry(
    () =>
      runCommand('pnpm', ['install', '--lockfile-only', '--ignore-scripts'], {
        cwd: projectDir,
        timeout: 10 * 60_000,
      }),
    releaseAge,
  );
  if (result.exitCode !== 0) {
    throw new Error(
      `pnpm install --lockfile-only failed in ${projectDir} ` +
        `(exit ${result.exitCode}):\n${result.output}`,
    );
  }
}

/** Link the current devkit checkout into the scaffold (`useLocalDeps`). */
async function linkDevkit(projectDir: string): Promise<void> {
  await useLocalDeps({
    consumerRoot: projectDir,
    devkitRoot: DEVKIT_ROOT,
    force: true,
  });
}

/** Apply post-generation steps (link + lockfile) shared by all three modes. */
async function finalize(
  projectDir: string,
  opts: GenerateOptions,
): Promise<{ hasLockfile: boolean }> {
  const linkLocal = opts.linkLocalDeps ?? true;
  if (linkLocal) {
    // `useLocalDeps` writes the `link:` refs straight into the scaffold's
    // `pnpm-workspace.yaml` `overrides:` — the only place pnpm reads them —
    // so a build/run `pnpm install` resolves `@galanov-and-co/*` to THIS checkout
    // rather than published packages. Until gco-devkit#483 it wrote them to `package.json` instead and
    // this step had to mirror them across; `harness/local-deps.ts` is gone with
    // the defect that forced it.
    await linkDevkit(projectDir);
  }
  let hasLockfile = false;
  if (opts.generateLockfile) {
    // Resolved under the scaffold's own `minimumReleaseAge` and
    // `minimumReleaseAgeExclude`, exactly as emitted: the suite installs the tree a
    // user's project installs, never one the shipped gate would refuse.
    await runLockfileOnly(projectDir);
    hasLockfile = true;
  }
  return { hasLockfile };
}

// ─── Entry point 1: programmatic create ──────────────────────────────────────

/**
 * Generate a scenario via `createProject()` — the primary path, used for all
 * scenarios. Components/databases come straight from the scenario matrix.
 */
export async function generateViaCreate(
  scenario: Scenario,
  opts: GenerateOptions = {},
): Promise<GeneratedScaffold> {
  const scenarioDir = await makeScenarioDir(`${scenario.slug}-create`);
  const projectDir = projectDirFor(scenarioDir, PROJECT_NAME);

  await createProject({
    projectName: PROJECT_NAME,
    org: ORG,
    domain: DOMAIN,
    targetDir: projectDir,
    components: groupComponents(scenario),
    durableObjects: hostNames(scenario),
    databases: groupDatabases(scenario),
    localizedWorkers: localizedWorkers(scenario),
    areas: areas(scenario),
    internal: internalNames(scenario),
    websiteDomains: websiteDomains(scenario),
    ...(opts.i18n ? { i18n: opts.i18n } : {}),
    ...(opts.goModTidy === false ? { goModTidy: false } : {}),
    install: false,
    git: false,
    seedWiki: false,
  });
  await applyBindings(projectDir, scenario);

  const { hasLockfile } = await finalize(projectDir, opts);
  return { scenario, mode: 'create', projectDir, scenarioDir, hasLockfile };
}

// ─── Entry point 2: incremental add ──────────────────────────────────────────

/**
 * Generate a scenario via the INCREMENTAL `add` path: scaffold a
 * root-only project, then `addDatabase` each database and `addComponent` each
 * component one at a time. This is the path that catches add-vs-create drift
 * (the lefthook hook set, workflow emission, compose updates).
 *
 * Databases are added before components so implicit single-DB bindings resolve
 * exactly as `createProject()` orders them.
 */
export async function generateViaAdd(
  scenario: Scenario,
  opts: GenerateOptions = {},
): Promise<GeneratedScaffold> {
  const scenarioDir = await makeScenarioDir(`${scenario.slug}-add`);
  const projectDir = projectDirFor(scenarioDir, PROJECT_NAME);

  // Step 1: a root-only scaffold (no components, no databases).
  await createProject({
    projectName: PROJECT_NAME,
    org: ORG,
    domain: DOMAIN,
    targetDir: projectDir,
    components: {},
    databases: {},
    // The locale block is written once, by the ROOT scaffold; `addComponent`
    // reads it back off the manifest. Declaring it here is what proves the
    // add-path components derive from the manifest rather than re-defaulting.
    ...(opts.i18n ? { i18n: opts.i18n } : {}),
    install: false,
    git: false,
    seedWiki: false,
  });

  // Step 2: add databases incrementally.
  for (const db of scenario.databases) {
    await addDatabase(db.type, db.name, { projectRoot: projectDir });
  }

  // Step 3: add components incrementally. `skipWorkflowRender` is left false so
  // the add-path workflow emission is exercised (an add-only concern).
  for (const comp of scenario.components) {
    if (comp.role === 'durable-object') {
      await addDurableObject(comp.name, { projectRoot: projectDir });
      if (comp.localized === true) await addI18n(comp.name, { projectRoot: projectDir });
      continue;
    }
    await addComponent(comp.type, comp.name, {
      projectRoot: projectDir,
      skipInstall: true,
      ...(comp.localized === true ? { i18n: true } : {}),
      ...(comp.area === undefined ? {} : { area: comp.area }),
      ...(comp.internal === true ? { internal: true } : {}),
      ...(comp.domain === undefined ? {} : { domain: comp.domain }),
    });
  }
  await applyBindings(projectDir, scenario);

  const { hasLockfile } = await finalize(projectDir, opts);
  return { scenario, mode: 'add', projectDir, scenarioDir, hasLockfile };
}

/**
 * Bind each scenario component's `bindings`, in order, once every component exists: a caller's binding names a host
 * the scenario may list after it.
 */
async function applyBindings(projectDir: string, scenario: Scenario): Promise<void> {
  for (const comp of scenario.components) {
    for (const target of comp.bindings ?? []) await addBinding(comp.name, target, { projectRoot: projectDir });
  }
}

/**
 * Add a schema to an already-generated scaffold's database (exposes
 * `addSchema` to schema-coverage tests, which add each schema type).
 * Mutates the scaffold in place; pair with `withMutatedCopy` if isolation is
 * needed.
 */
export async function addSchemaTo(
  scaffold: GeneratedScaffold,
  dbName: string,
  schemaName: string,
): Promise<void> {
  await addSchema(dbName, schemaName, { projectRoot: scaffold.projectDir });
}

/**
 * Add a component↔database binding to an already-generated scaffold (exposes
 * `addBinding` for binding-coverage tests). Mutates in place.
 */
export async function addBindingTo(
  scaffold: GeneratedScaffold,
  componentName: string,
  target: BindingTarget,
): Promise<void> {
  await addBinding(componentName, target, { projectRoot: scaffold.projectDir });
}

// ─── Entry point 3: real CLI subprocess ──────────────────────────────────────

/**
 * Generate a scenario by invoking the REAL `create-gco-app` binary as a
 * subprocess (exactly one scenario uses this, for end-to-end fidelity:
 * argv parsing, the commander layer, the entrypoint, none of which the
 * programmatic API exercises).
 *
 * Mirrors `src/cli.e2e.test.ts`'s spawn style: runs `tsx src/index.ts create
 * …` with the scenario's components mapped onto repeatable CLI flags.
 * Throws on a non-zero CLI exit — that is a generation bug.
 */
export async function generateViaCli(
  scenario: Scenario,
  opts: GenerateOptions = {},
): Promise<GeneratedScaffold> {
  // No suite file generates through the CLI today, so its flags cover what `create` alone takes.
  if (scenario.components.some((comp) => comp.role !== undefined || (comp.bindings ?? []).length > 0)) {
    throw new Error(`generateViaCli makes no Durable Object host and no binding: "${scenario.slug}" needs one`);
  }
  const scenarioDir = await makeScenarioDir(`${scenario.slug}-cli`);
  const projectDir = projectDirFor(scenarioDir, PROJECT_NAME);

  const args = [
    CLI_ENTRYPOINT,
    'create',
    PROJECT_NAME,
    '--org',
    ORG,
    '--domain',
    DOMAIN,
    ...componentFlags(scenario),
    '--no-install',
    '--no-git',
    // The CLI equivalent of the programmatic `seedWiki: false` the other two
    // entry points pass. It is what actually closes the hole: blanking
    // `GCO_WIKI_PATH` alone means "unset", and an unset env var is exactly the
    // case `findWikiCheckout` (`src/scaffold/wiki-seed.ts`) answers with a
    // workspace WALK-UP — so under a `$TMPDIR` with a `gco-wiki` ancestor the
    // suite would seed a real corpus. The flag refuses the write outright
    // (gco-devkit#485's sibling, gco-devkit#227).
    '--no-seed-wiki',
  ];

  const result: CommandResult = await runCommand(TSX_BIN, args, {
    cwd: scenarioDir,
    timeout: 3 * 60_000,
    // Blanked as well, so the run cannot depend on the developer's environment
    // either way — `--no-seed-wiki` is the guard, this is belt and braces.
    env: { GCO_WIKI_PATH: '' },
  });
  if (result.exitCode !== 0) {
    throw new Error(
      `Real-CLI generation of "${scenario.slug}" failed (exit ` +
        `${result.exitCode}):\n${result.output}`,
    );
  }
  const { hasLockfile } = await finalize(projectDir, opts);
  return { scenario, mode: 'cli', projectDir, scenarioDir, hasLockfile };
}

// ─── Scenario → input mappers ────────────────────────────────────────────────

/** Group a scenario's components into the `createProject()` `components` shape. */
function groupComponents(scenario: Scenario): {
  website?: string[];
  worker?: string[];
  go?: string[];
  mobile?: string[];
} {
  const grouped: { website: string[]; worker: string[]; go: string[]; mobile: string[] } = {
    website: [],
    worker: [],
    go: [],
    mobile: [],
  };
  for (const comp of scenario.components) {
    if (comp.role === undefined) grouped[comp.type].push(comp.name);
  }
  return {
    ...(grouped.website.length > 0 ? { website: grouped.website } : {}),
    ...(grouped.worker.length > 0 ? { worker: grouped.worker } : {}),
    ...(grouped.go.length > 0 ? { go: grouped.go } : {}),
    ...(grouped.mobile.length > 0 ? { mobile: grouped.mobile } : {}),
  };
}

/**
 * Throw unless the scaffold's manifest records `"i18n": true` for worker `name`: a file that reads what only the
 * i18n part renders fails here, naming the worker, when its scaffold lost the flag.
 */
export async function requireLocalizedWorker(projectDir: string, name: string): Promise<void> {
  const spec = JSON.parse(await readFile(path.join(projectDir, '.gco.spec.json'), 'utf-8')) as {
    components: { type: string; name: string; i18n?: unknown }[];
  };
  const worker = spec.components.find((c) => c.type === 'worker' && c.name === name);
  if (worker?.i18n !== true) {
    throw new Error(
      `worker "${name}" records no "i18n": true in .gco.spec.json: this file reads the i18n part, so its ` +
        'scaffold must give the worker the part (`--i18n`, a scenario component\'s `localized`).',
    );
  }
}

/** The scenario's hosts of Durable Object classes: `createProject()`'s `durableObjects`, the CLI's `--durable-object`. */
function hostNames(scenario: Scenario): string[] {
  return scenario.components.filter((c) => c.type === 'worker' && c.role === 'durable-object').map((c) => c.name);
}

/** The scenario's workers that take the i18n part: `createProject()`'s `localizedWorkers`, the CLI's `--i18n`. */
function localizedWorkers(scenario: Scenario): string[] {
  return scenario.components.filter((c) => c.type === 'worker' && c.localized === true).map((c) => c.name);
}

/** The API area of each backend that has one: `createProject()`'s `areas`, the CLI's `--area`. */
function areas(scenario: Scenario): Record<string, string> {
  return Object.fromEntries(scenario.components.flatMap((c) => (c.area === undefined ? [] : [[c.name, c.area]])));
}

/** The backends with no public address: `createProject()`'s `internal`, the CLI's `--internal`. */
function internalNames(scenario: Scenario): string[] {
  return scenario.components.filter((c) => c.internal === true).map((c) => c.name);
}

/** The scenario's websites with a host of their own: `createProject()`'s `websiteDomains`, the CLI's `--website-domain`. */
function websiteDomains(scenario: Scenario): Record<string, string> {
  return Object.fromEntries(
    scenario.components.flatMap((c) => (c.type === 'website' && c.domain !== undefined ? [[c.name, c.domain]] : [])),
  );
}

/** Group a scenario's databases into the `createProject()` `databases` shape. */
function groupDatabases(scenario: Scenario): {
  d1?: string[];
  postgres?: string[];
} {
  const grouped: { d1: string[]; postgres: string[] } = { d1: [], postgres: [] };
  for (const db of scenario.databases) {
    grouped[db.type].push(db.name);
  }
  return {
    ...(grouped.d1.length > 0 ? { d1: grouped.d1 } : {}),
    ...(grouped.postgres.length > 0 ? { postgres: grouped.postgres } : {}),
  };
}

/** Map a scenario to repeatable `--<type> <name>` CLI flags. */
function componentFlags(scenario: Scenario): string[] {
  const flags: string[] = [];
  for (const comp of scenario.components) {
    flags.push(comp.role === 'durable-object' ? '--durable-object' : `--${comp.type}`, comp.name);
  }
  for (const db of scenario.databases) {
    flags.push(`--${db.type}`, db.name);
  }
  for (const name of localizedWorkers(scenario)) {
    flags.push('--i18n', name);
  }
  for (const [name, area] of Object.entries(areas(scenario))) {
    flags.push('--area', `${name}=${area}`);
  }
  for (const name of internalNames(scenario)) {
    flags.push('--internal', name);
  }
  for (const [name, domain] of Object.entries(websiteDomains(scenario))) {
    flags.push('--website-domain', `${name}=${domain}`);
  }
  return flags;
}
