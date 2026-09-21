/**
 * Phase 1 — Generate (execution plan §6.1, §6.7).
 *
 * Scaffolds a scenario into an ISOLATED per-scenario temp dir and links the
 * CURRENT devkit checkout via `useLocalDeps` so every later phase exercises
 * THIS code, not published packages. Any generation failure is a generation
 * bug — these helpers throw, and the calling test fails.
 *
 * Two generation entry points, both required by §6.7:
 *  - `generateViaCreate`  — programmatic `createProject()` (all scenarios).
 *  - `generateViaAdd`     — start minimal, then `addComponent`/`addDatabase`/
 *                           `addSchema`/`addBinding` incrementally (D7 drift,
 *                           workflow emission, compose updates are add-only).
 *  - `generateViaCli`     — the REAL CLI as a subprocess, for one scenario, to
 *                           prove end-to-end fidelity of the binary itself.
 *
 * The `install` flag drives the lockfile decision — see `generateLockfile`.
 */

import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createProject } from '../../src/create.js';
import {
  addBinding,
  addComponent,
  addDatabase,
  addSchema,
} from '../../src/add.js';
import { useLocalDeps } from '../../src/dev/deps.js';
import type { Scenario } from '../scenarios.js';
import { makeScenarioDir, projectDirFor } from './workspace.js';
import { runCommand } from './exec.js';
import type { CommandResult } from './exec.js';
import { DEVKIT_ROOT, PACKAGE_ROOT } from './devkit-root.js';
import { acceptanceMinimumReleaseAge } from './maturity-gate.js';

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

/** How Phase 1 was driven — recorded on the result for assertions/diagnostics. */
export type GenerationMode = 'create' | 'add' | 'cli';

/** The product of Phase 1 — everything later phases need. */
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
   * the scaffold's `pnpm-workspace.yaml` — the only place pnpm 11 reads them —
   * so T2/T3 installs resolve `@galanov-and-co/*` to THIS code. Default true — the whole point of the suite (§6.1). Disable only for
   * a deliberate published-deps test.
   */
  linkLocalDeps?: boolean;
  /**
   * When true, generate a `pnpm-lock.yaml` after scaffolding so T2/T3 can
   * `pnpm install --frozen-lockfile` deterministically (§6.8). Default false —
   * T1 (structural) never installs, so it skips the (slow) lockfile step.
   * T2/T3 generation helpers pass `true`.
   */
  generateLockfile?: boolean;
  /**
   * Locale declaration for the generated project.
   *
   * OMITTED ⇒ the scaffolder's own default, which is `['en', 'en-XA']`: one
   * MARKET locale plus the pseudo-locale. Omitting this is therefore NOT how a
   * scenario opts out of the pseudo-locale — passing an explicit
   * `{ defaultLocale: 'en', locales: ['en'] }` is.
   *
   * Every scenario in the matrix is single-MARKET, and at one market locale a
   * DERIVED mobile surface and a hardcoded `['en']` are the same bytes — mobile
   * drops the pseudo-locale, so its user-facing view is exactly `['en']`. (On
   * the frontend the two diverged the day the scaffolder began declaring a
   * pseudo-locale: `LOCALES` renders `['en', 'en-XA']`.) A test that needs to
   * prove the MOBILE derivation passes a second market locale here.
   */
  i18n?: { defaultLocale: string; locales: string[] };
}

// ─── Lockfile (§6.8) ─────────────────────────────────────────────────────────

/**
 * Generate a `pnpm-lock.yaml` for a freshly scaffolded project.
 *
 * DECISION (§6.8 / §7 resolved): Phase 1 GENERATES the lockfile via
 * `pnpm install --lockfile-only`. Rationale:
 *  - `--lockfile-only` resolves the full dependency graph and writes
 *    `pnpm-lock.yaml` WITHOUT materializing `node_modules` — fast, and it
 *    keeps the "generate" and "install" phases cleanly separable.
 *  - With a committed lockfile, T2/T3 can `pnpm install --frozen-lockfile`,
 *    which is deterministic and fails loudly on drift.
 *  - Dev scaffolds intentionally ship none (§8) — this is acceptance-only.
 *
 * `--ignore-scripts` keeps lockfile generation side-effect-free (no postinstall
 * codegen). Throws on failure — a scaffold whose deps cannot resolve is a
 * generation/template bug, exactly what Phase 1 must catch.
 */
async function runLockfileOnly(projectDir: string): Promise<void> {
  const result = await runCommand(
    'pnpm',
    ['install', '--lockfile-only', '--ignore-scripts'],
    { cwd: projectDir, timeout: 10 * 60_000 },
  );
  if (result.exitCode !== 0) {
    throw new Error(
      `pnpm install --lockfile-only failed in ${projectDir} ` +
        `(exit ${result.exitCode}):\n${result.output}`,
    );
  }
}

/**
 * Neutralize the template's dependency-maturity gate in a THROWAWAY scaffold
 * ONLY — never in the template.
 *
 * The generated `pnpm-workspace.yaml` pins `minimumReleaseAge: 10080` (7 days)
 * so a freshly-published transitive dependency cannot silently enter a real
 * project (a genuine supply-chain guardrail worth keeping in the emitted
 * template). But a throwaway acceptance install is meant to prove the scaffold's
 * CHECKS work, not to police dependency freshness — and the Expo toolchain
 * publishes very frequently, so a fresh pin routinely trips
 * `ERR_PNPM_NO_MATURE_MATCHING_VERSION` during lockfile resolution / frozen
 * install, aborting the whole run (globalSetup) before a single test executes.
 *
 * So: in the throwaway ONLY, default the gate to zero before install. A frozen
 * run may set `GCO_ACCEPTANCE_MINIMUM_RELEASE_AGE` to a small nonzero number
 * of minutes when a just-published registry release is itself broken. The
 * template's value is unchanged; unit/snapshot tests assert the template
 * directly and never route through this generation path.
 *
 * WHAT THIS COSTS — read before citing an acceptance run as evidence. A gate
 * trip here is NOT necessarily "a transient environment failure, not a scaffold
 * defect": that error is exactly what a real scaffold defect looks like when the
 * emitted `minimumReleaseAgeExclude` fails to cover a package the template
 * drags in. Such a defect IS intermittent — the gate only bites inside a
 * version's 7-day window, so it fires for about a week after an upstream release
 * and self-heals in between — and intermittence is what makes it read as
 * environmental. Both diagnoses fit the same symptom; only the exclude list
 * tells them apart.
 *
 * Because this runs before EVERY acceptance install, `globalSetup`'s shared
 * scaffolds included, no T2 or T3 row can observe the gate at all. A green tier
 * is therefore not evidence that a freshly scaffolded project installs. The only
 * instrument that sees it is a real `scaffold:dev` plus a hand-run `pnpm install`
 * with the emitted `minimumReleaseAge: 10080` left intact.
 */
async function relaxMaturityGate(projectDir: string): Promise<void> {
  const wsPath = path.join(projectDir, 'pnpm-workspace.yaml');
  let content: string;
  try {
    content = await readFile(wsPath, 'utf-8');
  } catch {
    return; // no workspace file (shouldn't happen) — nothing to relax.
  }
  const age = acceptanceMinimumReleaseAge();
  const relaxed = content.replace(
    /^(\s*)minimumReleaseAge:\s*\d+\s*$/m,
    `$1minimumReleaseAge: ${age}`,
  );
  if (relaxed !== content) await writeFile(wsPath, relaxed, 'utf-8');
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
    // `pnpm-workspace.yaml` `overrides:` — the only place pnpm 11 reads them —
    // so a T2/T3 `pnpm install` resolves `@galanov-and-co/*` to THIS checkout
    // (§6.1). Until gco-devkit#483 it wrote them to `package.json` instead and
    // this step had to mirror them across; `harness/local-deps.ts` is gone with
    // the defect that forced it.
    await linkDevkit(projectDir);
  }
  let hasLockfile = false;
  if (opts.generateLockfile) {
    // Throwaway-only: keep the maturity gate from aborting the install on a
    // freshly-published (Expo) transitive pin — see `relaxMaturityGate`.
    await relaxMaturityGate(projectDir);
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
    databases: groupDatabases(scenario),
    ...(opts.i18n ? { i18n: opts.i18n } : {}),
    install: false,
    git: false,
    seedWiki: false,
  });

  const { hasLockfile } = await finalize(projectDir, opts);
  return { scenario, mode: 'create', projectDir, scenarioDir, hasLockfile };
}

// ─── Entry point 2: incremental add ──────────────────────────────────────────

/**
 * Generate a scenario via the INCREMENTAL `add` path (§6.7): scaffold a
 * root-only project, then `addDatabase` each database and `addComponent` each
 * component one at a time. This is the path that catches add-vs-create drift
 * (lefthook D7, workflow emission, compose updates).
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
  // the add-path workflow emission is exercised (a §6.7 add-only concern).
  for (const comp of scenario.components) {
    await addComponent(comp.type, comp.name, {
      projectRoot: projectDir,
      skipInstall: true,
    });
  }

  const { hasLockfile } = await finalize(projectDir, opts);
  return { scenario, mode: 'add', projectDir, scenarioDir, hasLockfile };
}

/**
 * Add a schema to an already-generated scaffold's database (exposes
 * `addSchema` to schema-coverage tests — §6.7 "add each schema type").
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
 * `addBinding` for binding-coverage tests — §6.7). Mutates in place.
 */
export async function addBindingTo(
  scaffold: GeneratedScaffold,
  componentName: string,
  dbName: string,
): Promise<void> {
  await addBinding(componentName, dbName, { projectRoot: scaffold.projectDir });
}

// ─── Entry point 3: real CLI subprocess ──────────────────────────────────────

/**
 * Generate a scenario by invoking the REAL `create-gco-app` binary as a
 * subprocess (§6.7 — exactly one scenario uses this, for end-to-end fidelity:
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
  frontend?: string[];
  worker?: string[];
  go?: string[];
  mobile?: string[];
} {
  const grouped: { frontend: string[]; worker: string[]; go: string[]; mobile: string[] } = {
    frontend: [],
    worker: [],
    go: [],
    mobile: [],
  };
  for (const comp of scenario.components) {
    grouped[comp.type].push(comp.name);
  }
  return {
    ...(grouped.frontend.length > 0 ? { frontend: grouped.frontend } : {}),
    ...(grouped.worker.length > 0 ? { worker: grouped.worker } : {}),
    ...(grouped.go.length > 0 ? { go: grouped.go } : {}),
    ...(grouped.mobile.length > 0 ? { mobile: grouped.mobile } : {}),
  };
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
    flags.push(`--${comp.type}`, comp.name);
  }
  for (const db of scenario.databases) {
    flags.push(`--${db.type}`, db.name);
  }
  return flags;
}
