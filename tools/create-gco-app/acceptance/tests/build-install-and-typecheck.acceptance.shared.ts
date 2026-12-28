/**
 * build — install + typecheck tier.
 *
 * THE CHECKS, NOT A TEST FILE. One file per component family registers them
 * (`build-install-and-typecheck-<family>.acceptance.test.ts`, through
 * `registerBuildChecks`), so each family runs, and is timed, on its own. Every
 * file registers the same describe tree, so a test's name does not depend on
 * the file it runs in. The `e2e` file also carries the shared-scaffold smoke
 * check and the check inventory. The suffix keeps vitest from collecting this
 * module and keeps the skip lint on it.
 *
 * The build files reuse the two scaffolds vitest's globalSetup
 * pre-builds (`root-only` + `full-multi-stack`) and runs every build-tagged check
 * against them — paying ZERO `pnpm install` cost per file. Previous design
 * iterated all 12 SCENARIOS with 12 fresh installs (~144 min); the superset
 * `full-multi-stack` scaffold covers every component / database type and
 * exercises the per-instance assertions.
 *
 * THE build CHECKS (the rows tagged build):
 *  - `FE/worker/e2e/d1 lint:tsc` — run each TypeScript workspace's REAL
 *    typecheck script:
 *      · website → `lint:tsc`   (`tsc --noEmit`)
 *      · worker   → `lint:tsc`   (`tsc --noEmit`)
 *      · e2e      → `lint:tsc`   (`tsc --noEmit`)
 *      · d1       → `lint:tsc`   (`tsc --noEmit -p .` — the Drizzle schema,
 *                                exported from source; no build step, no `dist/`)
 *  - `Go build` — `go build ./...` for every Go component.
 *  - `d1 db:check` — `drizzle-kit check` (offline migration-folder integrity).
 *
 * THREE PHASES, per check:
 *  - generate — WITH a lockfile (`generateLockfile: true`) so
 *    `pnpm install --frozen-lockfile` is deterministic.
 *  - positive: run the real script, assert exit 0 AND it did real
 *    work (see "no-op proofs" below).
 *  - negative: on a FRESH COPY (`withMutatedCopy`, never the
 *    canonical scaffold), apply ONE known-violation mutation, run ONLY that
 *    check, assert NON-ZERO exit, discard the copy. A negative that does NOT
 *    see a non-zero exit means the check does not catch what it claims —
 *    `negativeCheck` throws on that.
 *
 * NO-OP / "DID REAL WORK" PROOFS — a typecheck that exits 0 having
 * compiled nothing is a false pass:
 *  - `tsc --noEmit` (website/worker/e2e) emits no artifact, so the proof is
 *    "the workspace genuinely has ≥1 `.ts/.tsx/.astro` source to compile"
 *    (`countTsSources`).
 *  - d1 `lint:tsc` is the same proof, and it leaves no `dist/` behind: the
 *    package exports its schema from source (`countFilesUnder`).
 *  - `go build` — proof is "the package has ≥1 `.go` source" (`countGoSources`).
 *  - d1 `db:check` — `drizzle-kit check` on ZERO migrations is vacuous
 *    ("Everything's fine"), so the positive FIRST generates real migrations
 *    (`db:generate`) and proves ≥1 snapshot exists before checking. Generating
 *    writes, so this positive runs on a COPY — generation AND check together,
 *    or the check reads the shared scaffold's empty `migrations/` and passes
 *    vacuously.
 *
 * NEGATIVE MUTATIONS:
 *  - TS typecheck — append `const x: string = 1;` (exported, so `noUnusedLocals`
 *    does not pre-empt the type error) → `tsc` must fail with that TS2322,
 *    in the mutated file, as its only diagnostic.
 *  - `go build` — append a non-declaration statement to `cmd/main.go` → a Go
 *    syntax error → `go build` must fail.
 *  - d1 `db:check` — generate ≥2 migrations, then set the SECOND snapshot's
 *    `prevId` equal to the FIRST snapshot's `prevId`: two snapshots now point
 *    at the same parent, which `drizzle-kit check`'s collision detector
 *    (`checkHandler`) reports and exits 1 on. A single-field journal-metadata
 *    corruption.
 *
 * CAPABILITY GATING: build needs Node/pnpm + Go. A missing capability ⇒ a
 * VISIBLE skip with reason, never a silent pass. Go-only checks are
 * additionally gated on Go alone so a Node-only host still runs the TS tier.
 *
 * COST: zero per-file install cost — globalSetup pays ONCE for both shared
 * scaffolds. Negatives still copy the scaffold via `withMutatedCopy`
 * and mutate the copy, never the shared canonical scaffold; so does the d1
 * `db:check` positive, which has to write to have anything to check.
 */

import { appendFile, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  countFilesUnder,
  countGoSources,
  countTsSources,
  has,
  isFile,
  loadSharedScaffolds,
  mobileNeedsClients,
  negativeCheck,
  positiveCheck,
  primeGeneratedClients,
  requireCapabilities,
  requireTier,
  runCheck,
  runCommand,
  withMutatedCopy,
  Tier,
  getScenario,
  type CheckSpec,
  type GeneratedScaffold,
  type Scenario,
} from '../harness/index.js';
import { bindingEnvName } from '../../src/manifest/bindings.js';
import { servesE2e } from '../../src/scaffold/project-files/e2e-package.js';

// ─── Per-scenario workspace discovery ────────────────────────────────────────

/**
 * The component families the build checks split by, one test file each. `e2e`
 * also holds the shared-scaffold smoke check and the check inventory.
 */
export type BuildFamily = 'e2e' | 'website' | 'worker' | 'mobile' | 'go' | 'd1';

/** One TypeScript workspace whose tsc-based check build runs. */
interface TsWorkspace {
  /** The family whose file registers its checks. */
  readonly family: BuildFamily;
  /** Stable id, e.g. `worker:api`, `e2e`, `d1:main`. */
  readonly id: string;
  /** Project-relative directory. */
  readonly relDir: string;
  /** The real `package.json` script name to run. */
  readonly script: string;
  /**
   * Path, RELATIVE to `relDir`, of a source file the workspace's `tsconfig.json`
   * GENUINELY compiles — the negative mutation target. This must be exact: each
   * workspace's tsconfig has a narrow `include` (worker compiles only `src` and
   * `tests`; d1 compiles only schema files), so a violation appended to an
   * excluded file (a root `*.config.ts`) would not be typechecked and the
   * negative would vacuously "pass". The chosen files are always-emitted
   * scaffold sources.
   */
  readonly mutationTarget: string;
  /**
   * True when the workspace's own source imports generated API clients
   * (`src/generated/clients/**`), which no template ships: `create` writes them
   * with the root `openapi:codegen` after its install, and the shared scaffolds
   * are built without that step. Such a workspace is typechecked after
   * `primeGeneratedClients`, as a real project is.
   */
  readonly needsClients: boolean;
}

/** One Go component whose `go build ./...` build runs. */
interface GoComponent {
  readonly id: string;
  readonly relDir: string;
}

/** One d1 database whose `lint:tsc` + `db:check` build runs. */
interface D1Database {
  readonly id: string;
  readonly relDir: string;
}

/**
 * Derive the build work items for a scenario. Pure function of the scenario
 * shape — mirrors the scaffolder's path conventions (website `website/<n>`,
 * worker `edge/workers/<n>`, d1 `edge/d1/<n>`, go `server/<n>`, the suite
 * `e2e` where `servesE2e` holds). With `family`, only that family's items.
 */
function workItemsFor(
  scenario: Scenario,
  family?: BuildFamily,
): {
  tsWorkspaces: TsWorkspace[];
  goComponents: GoComponent[];
  d1Databases: D1Database[];
} {
  const tsWorkspaces: TsWorkspace[] = [];
  const goComponents: GoComponent[] = [];
  const d1Databases: D1Database[] = [];

  // e2e — emitted where a component serves something it can test. Its tsconfig includes
  // `**/*.ts`; `helpers/e2e-helpers.ts` is an always-present source.
  if (servesE2e(scenario.components)) {
    tsWorkspaces.push({
      family: 'e2e',
      id: 'e2e',
      relDir: 'e2e',
      script: 'lint:tsc',
      mutationTarget: 'helpers/e2e-helpers.ts',
      needsClients: false,
    });
  }

  for (const comp of scenario.components) {
    if (comp.type === 'website') {
      // website tsconfig includes `**/*`; `src/utils/seo.ts` is always emitted.
      tsWorkspaces.push({
        family: 'website',
        id: `website:${comp.name}`,
        relDir: `website/${comp.name}`,
        script: 'lint:tsc',
        mutationTarget: 'src/utils/seo.ts',
        needsClients: false,
      });
    } else if (comp.type === 'worker') {
      // worker tsconfig includes only `src/**` + `tests/**`; `src/index.ts` is
      // the always-present entry: an HTTP worker's Hono app, a host's class exports.
      tsWorkspaces.push({
        family: 'worker',
        id: `worker:${comp.name}`,
        relDir: `edge/workers/${comp.name}`,
        script: 'lint:tsc',
        mutationTarget: 'src/index.ts',
        needsClients: false,
      });
    } else if (comp.type === 'go') {
      goComponents.push({
        id: `go:${comp.name}`,
        relDir: `server/${comp.name}`,
      });
    } else if (comp.type === 'mobile') {
      // mobile `lint:tsc` (`tsc --noEmit`) is the empirical backstop for the
      // tsconfig composition (`@galanov-and-co/config-typescript/base` +
      // `expo/tsconfig.base`). Its tsconfig `include` is `**/*.{ts,tsx}`, so any
      // hand-written source is genuinely compiled; `src/utils/env.ts` is an
      // always-present source and the negative mutation target. This is the ONLY
      // tier that typechecks mobile — `lint:tsc` is deliberately NOT duplicated
      // in the run tier (run-mobile-checks covers format/lint/test only).
      // `src/utils/api-clients.ts` imports the generated client of every API
      // in `packages/openapi/config.yaml`, so the clients must exist first.
      tsWorkspaces.push({
        family: 'mobile',
        id: `mobile:${comp.name}`,
        relDir: `mobile/${comp.name}`,
        script: 'lint:tsc',
        mutationTarget: 'src/utils/env.ts',
        needsClients: mobileNeedsClients(scenario),
      });
    }
  }

  for (const db of scenario.databases) {
    if (db.type === 'd1') {
      const relDir = `edge/d1/${db.name}`;
      d1Databases.push({ id: `d1:${db.name}`, relDir });
      // d1 `lint:tsc` (`tsc --noEmit -p .`) is the d1 TypeScript typecheck. Its
      // tsconfig includes ONLY `**/schema.ts`, so the mutation MUST land in a
      // schema file — `public/schema.ts` is the scaffolded default schema.
      tsWorkspaces.push({
        family: 'd1',
        id: `d1:${db.name}`,
        relDir,
        script: 'lint:tsc',
        mutationTarget: 'public/schema.ts',
        needsClients: false,
      });
    }
  }

  if (family === undefined) return { tsWorkspaces, goComponents, d1Databases };
  return {
    tsWorkspaces: tsWorkspaces.filter((ws) => ws.family === family),
    goComponents: family === 'go' ? goComponents : [],
    d1Databases: family === 'd1' ? d1Databases : [],
  };
}

// ─── Mutations (negative) ─────────────────────────────────────────────────────

/** A TS type error that survives `noUnusedLocals` (the symbol is exported). */
const TS_VIOLATION =
  '\n// T2 negative — known type violation.\n' +
  'export const __t2NegativeProbe: string = 1;\n';

/** A Go syntax error — a non-declaration statement at file scope. */
const GO_VIOLATION =
  '\n// T2 negative — known syntax violation.\n' +
  'this is not valid go\n';

/**
 * Negative mutation: inject a type error into the workspace's designated
 * `mutationTarget` — a file the workspace's tsconfig genuinely compiles, so
 * `tsc` is guaranteed to see (and reject) the violation. Throws if the target
 * is missing, so a renamed scaffold file surfaces as a loud failure rather than
 * a silently vacuous negative.
 */
async function injectTsViolation(
  workspaceDir: string,
  mutationTarget: string,
): Promise<void> {
  const target = path.join(workspaceDir, mutationTarget);
  if (!(await isFile(target))) {
    throw new Error(
      `negative mutation target missing: ${target} — the scaffold no longer ` +
        `emits this file; pick a new mutationTarget.`,
    );
  }
  await appendFile(target, TS_VIOLATION, 'utf-8');
}

/** negative mutation: inject a syntax error into a Go component's `cmd/main.go`. */
async function injectGoViolation(componentDir: string): Promise<void> {
  await appendFile(path.join(componentDir, 'cmd', 'main.go'), GO_VIOLATION, 'utf-8');
}

/** Absolute `meta/` path for a d1 package's default (`public`) schema. */
function d1MetaDir(d1Dir: string): string {
  return path.join(d1Dir, 'public', 'migrations', 'meta');
}

/** Count the `*_snapshot.json` files in a d1 schema's `meta/` folder. */
async function countD1Snapshots(metaDir: string): Promise<number> {
  let files: string[];
  try {
    files = await readdir(metaDir);
  } catch {
    return 0;
  }
  return files.filter((f) => f.endsWith('_snapshot.json')).length;
}

/** Run a d1 package's `db:generate`, throwing with context on failure. */
async function runD1Generate(d1Dir: string, attempt: number): Promise<void> {
  const result = await runCommand('pnpm', ['run', 'db:generate'], {
    cwd: d1Dir,
    timeout: 3 * 60_000,
  });
  if (result.exitCode !== 0) {
    throw new Error(
      `d1 db:generate (attempt ${attempt}) failed in ${d1Dir} ` +
        `(exit ${result.exitCode}):\n${result.output}`,
    );
  }
}

/**
 * Ensure a d1 package has AT LEAST `target` migration snapshots, generating
 * more if needed, and return the schema's `meta/` directory.
 *
 * WRITES — a column into `public/schema.ts`, plus a migration, a snapshot and a
 * journal. Every caller therefore points it at a THROWAWAY COPY (the positive
 * positive and the negative each make their own); pointing it at a
 * shared scaffold breaks the read-only contract `global-setup.ts` enforces.
 *
 * Idempotent and order-independent — safe whether the d1 package already has
 * migrations or none. Each extra migration is produced by appending a
 * column with a UNIQUE name to the scaffolded `example` table, so:
 *  - drizzle-kit always sees a real schema delta (a no-change `db:generate`
 *    writes no snapshot), and
 *  - the per-snapshot loop never stalls.
 * `drizzle-kit`'s migration filename prefix has second granularity, so a tiny
 * wait between generations avoids a same-second filename collision.
 */
async function ensureD1Migrations(
  d1Dir: string,
  target: number,
): Promise<string> {
  const metaDir = d1MetaDir(d1Dir);
  const schemaFile = path.join(d1Dir, 'public', 'schema.ts');
  let have = await countD1Snapshots(metaDir);
  let guard = 0;
  while (have < target) {
    if (guard++ > target + 4) {
      throw new Error(
        `ensureD1Migrations: stalled at ${have}/${target} snapshots in ` +
          `${metaDir} — db:generate produced no new snapshot`,
      );
    }
    // A uniquely-named column ⇒ a guaranteed schema delta for db:generate.
    const col = `probe_${Date.now()}_${guard}`;
    const schema = await readFile(schemaFile, 'utf-8');
    if (!schema.includes("name: text('name').notNull(),")) {
      throw new Error(
        `ensureD1Migrations: scaffolded schema shape changed in ${schemaFile} ` +
          `— cannot inject a column delta`,
      );
    }
    await writeFile(
      schemaFile,
      schema.replace(
        "name: text('name').notNull(),",
        `name: text('name').notNull(),\n  ${col}: text('${col}'),`,
      ),
      'utf-8',
    );
    // Second-granularity filename prefix — space generations out.
    await new Promise((r) => setTimeout(r, 1100));
    await runD1Generate(d1Dir, guard);
    have = await countD1Snapshots(metaDir);
  }
  return metaDir;
}

/**
 * Negative mutation for d1 `db:check`: corrupt the migration journal by forcing
 * a snapshot collision. Ensures ≥2 migration snapshots exist, then sets the
 * SECOND snapshot's `prevId` equal to the FIRST snapshot's `prevId` — both
 * snapshots now point at the same parent. `drizzle-kit check` (`checkHandler`)
 * detects that as a collision and `process.exit(1)`s.
 */
async function corruptD1Journal(d1Dir: string): Promise<void> {
  const metaDir = await ensureD1Migrations(d1Dir, 2);
  const snapshots = (await readdir(metaDir))
    .filter((f) => f.endsWith('_snapshot.json'))
    .sort();
  if (snapshots.length < 2) {
    throw new Error(
      `d1 journal corruption needs ≥2 snapshots, found ${snapshots.length} ` +
        `in ${metaDir}`,
    );
  }
  const first = path.join(metaDir, snapshots[0]!);
  const second = path.join(metaDir, snapshots[1]!);
  const firstSnap: unknown = JSON.parse(await readFile(first, 'utf-8'));
  const secondSnap: unknown = JSON.parse(await readFile(second, 'utf-8'));
  if (
    !firstSnap ||
    typeof firstSnap !== 'object' ||
    !secondSnap ||
    typeof secondSnap !== 'object'
  ) {
    throw new Error('d1 snapshot files are not JSON objects');
  }
  // Point snapshot[1] at snapshot[0]'s parent → both share a parent → collision.
  (secondSnap as Record<string, unknown>)['prevId'] = (
    firstSnap as Record<string, unknown>
  )['prevId'];
  await writeFile(second, JSON.stringify(secondSnap, null, 2), 'utf-8');
}

// ─── A caller's typecheck of a bound host ─────────────────────────────────────

/** A worker that binds a host's class, and the class: `api` → `tenant`'s `Tenant` in full-multi-stack. */
interface HostCaller {
  readonly caller: string;
  readonly host: string;
  readonly className: string;
  /** The caller's binding to the class, by its env name: a key the caller's `Env` has and the host's lacks. */
  readonly envName: string;
}

/** Every caller-to-host binding `scenario` declares; `family` `worker` registers their rows. */
function hostCallersFor(scenario: Scenario, family?: BuildFamily): HostCaller[] {
  if (family !== undefined && family !== 'worker') return [];
  return scenario.components.flatMap((comp) =>
    (comp.bindings ?? [])
      .filter((b) => b.kind === 'durable-object' && b.class !== undefined)
      .map((b) => ({
        caller: comp.name,
        host: b.to,
        className: b.class!,
        envName: bindingEnvName({ kind: 'durable-object', to: b.to, class: b.class! }),
      })),
  );
}

/**
 * A probe in the caller: it calls the host's class typed by the host, imported as a type only. The host's class
 * reaches its `example` module through `#/`; the caller holds a module of the same name, whose `Item` carries a
 * field the host's lacks, so `@ts-expect-error` fails the probe if the host's `#/` resolved to the caller's module.
 * The same holds for the host's `Env`: the caller's has its binding to the host, which the host's own lacks.
 */
function callerProbe({ host, className, envName }: HostCaller, imported = className): string {
  return `import type { ${imported} } from '@worker/${host}';

import type { Item } from '@/example/index.js';

type HostEnv = ConstructorParameters<typeof ${imported}>[1];
type HostItem = Awaited<ReturnType<${imported}['listItems']>>[number];

export async function probe(object: DurableObjectStub<${imported}>, hostEnv: HostEnv, mine: Item): Promise<string> {
  const added = await object.addItem('first');
  const items: HostItem[] = await object.listItems();
  // @ts-expect-error -- the host's Item has no field the caller's Item of the same module name has
  void items[0]?.callerOnly;
  // @ts-expect-error -- the host's Env has no ${envName}, the caller's binding to it: it is the host's own Env
  void hostEnv.${envName};
  return String(added) + mine.callerOnly;
}
`;
}

/** The caller's own `example` module, the name the host's class reaches through `#/`. */
const CALLER_EXAMPLE = `export interface Item {
  readonly callerOnly: string;
}
`;

/** Write the caller's `example` module and its probe into the caller in `projectDir`. */
async function writeCallerProbe(projectDir: string, pair: HostCaller, imported?: string): Promise<void> {
  const src = path.join(projectDir, 'edge', 'workers', pair.caller, 'src');
  await mkdir(path.join(src, 'example'), { recursive: true });
  await writeFile(path.join(src, 'example', 'index.ts'), CALLER_EXAMPLE, 'utf-8');
  await writeFile(path.join(src, 'host-probe.ts'), callerProbe(pair, imported), 'utf-8');
}

/** The host's module that declares its class, relative to the host's directory. */
async function hostClassModule(projectDir: string, { host, className }: HostCaller): Promise<string> {
  const src = path.join(projectDir, 'edge', 'workers', host, 'src');
  for (const file of await readdir(src)) {
    if (!file.endsWith('.ts')) continue;
    if ((await readFile(path.join(src, file), 'utf-8')).includes(`export class ${className} `)) return `src/${file}`;
  }
  throw new Error(`host ${host} declares no class ${className} in ${src}`);
}

/** tsc's diagnostics in `output` as `<file> <code>`, the file as tsc printed it. */
function tscDiagnostics(output: string): string[] {
  return output
    .split('\n')
    .filter((line) => /\berror TS\d+/.test(line))
    .map((line) => line.replace(/^(\S+?)\(\d+,\d+\): error (TS\d+):.*$/, '$1 $2'));
}

// ─── Suite ───────────────────────────────────────────────────────────────────

const buildGate = requireTier(Tier.Build);
/** Go-only gate — lets a Node-only host still run the TS half of the build tier. */
const goGate = requireCapabilities('go');

/**
 * The two scenarios build actually executes. `root-only` proves install +
 * structural checks on a bare scaffold (absence sentinel); `full-multi-stack`
 * carries every workspace shape — 2×website / 2×worker / 2×go / 2×d1 — so a
 * single shared install covers every build work item with per-instance
 * assertions. Built once by `acceptance/global-setup.ts` and read here.
 */
const BUILD_SCENARIO_SLUGS = ['root-only', 'full-multi-stack'] as const;

/** Register one family's build checks, under the describe tree every build file shares. */
export function registerBuildChecks(family: BuildFamily): void {
  describe('build — install + typecheck (shared scaffolds) [build]', () => {
    // Shared scaffolds populated from globalSetup's fixture (no install here).
    const scaffolds = new Map<string, GeneratedScaffold>();

    beforeAll(async () => {
      if (buildGate.skip) return;
      const shared = await loadSharedScaffolds();
      scaffolds.set('root-only', shared.rootOnly);
      scaffolds.set('full-multi-stack', shared.fullMultiStack);
    });

    // No afterAll — globalSetup owns the shared scaffolds' lifecycle.

    const buildScenarios: Scenario[] = BUILD_SCENARIO_SLUGS.map((slug) =>
      getScenario(slug),
    );

    for (const scenario of buildScenarios) {
      const { tsWorkspaces, goComponents, d1Databases } = workItemsFor(scenario, family);
      const hostCallers = hostCallersFor(scenario, family);
      // `root-only` has no component: only the `e2e` file registers anything under it, its install check.
      const items = tsWorkspaces.length + goComponents.length + d1Databases.length + hostCallers.length;
      if (family !== 'e2e' && items === 0) continue;

      describe(scenario.slug, () => {
        // ── generate — shared scaffold smoke check ─────────────────────────
        // globalSetup performed the actual `pnpm install --frozen-lockfile`
        // before any test ran; here we just assert the fixture round-trip
        // produced a usable scaffold for the suite that follows.
        if (family === 'e2e') it.skipIf(buildGate.skip)(
          `generate — shared scaffold ready (${buildGate.reason})`,
          () => {
            const scaffold = scaffolds.get(scenario.slug);
            expect(scaffold, `scaffold for ${scenario.slug}`).toBeDefined();
            expect(
              scaffold!.hasLockfile,
              `${scenario.slug}: the generate phase must write a pnpm-lock.yaml`,
            ).toBe(true);
          },
        );

        // ── positive/negative — TypeScript typecheck / build, per workspace ─────────
        for (const ws of tsWorkspaces) {
          const spec: CheckSpec = {
            id: `${scenario.slug}:${ws.id}:${ws.script}`,
            name: ws.script,
            kind: 'script',
            relDir: ws.relDir,
            timeout: 6 * 60_000,
          };

          it.skipIf(buildGate.skip)(
            `${ws.id} — ${ws.script} (tsc) passes + did real work [positive]`,
            async () => {
              const scaffold = scaffolds.get(scenario.slug)!;
              const workspaceDir = path.join(scaffold.projectDir, ws.relDir);

              // No-op proof — the workspace must actually HAVE TS source to
              // compile; a `tsc` over an empty workspace is a false pass.
              const tsCount = await countTsSources(workspaceDir);
              expect(
                tsCount,
                `${scenario.slug}/${ws.id}: workspace has no .ts source — a ` +
                  `typecheck here would be a no-op`,
              ).toBeGreaterThan(0);

              if (ws.needsClients) await primeGeneratedClients(scaffold);

              // Run the real script; assert exit 0 (the no-op proof above is
              // already enforced, so `positiveCheck`'s proof is `true`).
              const result = await positiveCheck(scaffold, spec, () => true);
              expect(result.exitCode).toBe(0);

              // The d1 package exports its schema from source: its typecheck writes
              // no `dist/`, and nothing else in the scaffold built one.
              if (ws.family === 'd1') {
                expect(
                  await countFilesUnder(path.join(workspaceDir, 'dist')),
                  `${scenario.slug}/${ws.id}: d1 lint:tsc left a dist/ behind`,
                ).toBe(0);
              }
            },
          );

          it.skipIf(buildGate.skip)(
            `${ws.id} — ${ws.script} (tsc) catches a type error [negative]`,
            async () => {
              const scaffold = scaffolds.get(scenario.slug)!;
              if (ws.needsClients) await primeGeneratedClients(scaffold);
              // `negativeCheck` copies the scaffold, applies the mutation to the
              // COPY, runs ONLY this check, asserts non-zero, discards the copy —
              // and THROWS if the mutated check exits 0 (a check that does not
              // catch what it claims). The canonical scaffold is never touched.
              const result = await negativeCheck(scaffold, spec, async (copy) => {
                await injectTsViolation(
                  path.join(copy, ws.relDir),
                  ws.mutationTarget,
                );
              });
              expect(result.exitCode).not.toBe(0);
              // The injected TS2322 must be the ONLY diagnostic. tsc reports every
              // error, so a tree that already failed (a missing generated client
              // fails TS2307 with or without the mutation) prints the TS2322 too;
              // only an exact list tells the two apart.
              const diagnostics = result.output
                .split('\n')
                .filter((line) => /\berror TS\d+/.test(line))
                .map((line) =>
                  line.replace(/^(\S+?)\(\d+,\d+\): error (TS\d+):.*$/, '$1 $2'),
                );
              expect(
                diagnostics,
                `${scenario.slug}/${ws.id}: expected the injected TS2322 alone, got:\n` +
                  result.output.slice(-1500),
              ).toEqual([`${ws.mutationTarget} TS2322`]);
            },
          );
        }

        // ── positive/negative — a caller's typecheck of the host it binds ──────────
        // The caller's `tsc` compiles the host's source under the caller's settings: the host's class reaches its
        // own modules through `#/` and reads its own `Env`, beside a caller module of the same name. A broken host
        // type, or a caller importing a class the host does not export, fails the caller's typecheck.
        for (const pair of hostCallers) {
          const id = `worker:${pair.caller}→${pair.host}`;
          const spec: CheckSpec = {
            id: `${scenario.slug}:${id}:lint:tsc`,
            name: 'lint:tsc',
            kind: 'script',
            relDir: `edge/workers/${pair.caller}`,
            timeout: 6 * 60_000,
          };

          it.skipIf(buildGate.skip)(
            `${id} — the caller's lint:tsc type-checks the host's class [positive]`,
            async () => {
              const scaffold = scaffolds.get(scenario.slug)!;
              await withMutatedCopy(
                scaffold.projectDir,
                async (copy) => {
                  await writeCallerProbe(copy, pair);
                  // The probe's two `@ts-expect-error` lines fail it if the host's types are the caller's, and its
                  // call fails it if the class is untyped: a pass here type-checked the host's class.
                  const result = await positiveCheck({ ...scaffold, projectDir: copy }, spec);
                  expect(result.exitCode, result.output.slice(-2000)).toBe(0);
                },
                { label: `${spec.id}-pos` },
              );
            },
          );

          it.skipIf(buildGate.skip)(
            `${id} — the caller's lint:tsc catches a broken host type [negative]`,
            async () => {
              const scaffold = scaffolds.get(scenario.slug)!;
              const classModule = await hostClassModule(scaffold.projectDir, pair);
              const result = await negativeCheck(scaffold, spec, async (copy) => {
                await writeCallerProbe(copy, pair);
                await injectTsViolation(path.join(copy, 'edge', 'workers', pair.host), classModule);
              });
              console.log(`[build] ${id} with a broken host type:\n${result.output.slice(-1500)}`);
              expect(
                tscDiagnostics(result.output),
                `${id}: expected the host's TS2322 alone, got:\n${result.output.slice(-1500)}`,
              ).toEqual([`../${pair.host}/${classModule} TS2322`]);
            },
          );

          it.skipIf(buildGate.skip)(
            `${id} — the caller's lint:tsc catches an import of a class the host does not export [negative]`,
            async () => {
              const scaffold = scaffolds.get(scenario.slug)!;
              const missing = `${pair.className}Missing`;
              const result = await negativeCheck(scaffold, spec, async (copy) => {
                await writeCallerProbe(copy, pair, missing);
              });
              console.log(`[build] ${id} importing ${missing}:\n${result.output.slice(-1500)}`);
              expect(result.output).toMatch(new RegExp(`has no exported member (named )?'${missing}'`));
              expect(tscDiagnostics(result.output).every((d) => d.startsWith('src/host-probe.ts '))).toBe(true);
            },
          );
        }

        // ── positive/negative — Go build, per Go component ─────────────────────────
        for (const go of goComponents) {
          const spec: CheckSpec = {
            id: `${scenario.slug}:${go.id}:go-build`,
            name: 'go build ./...',
            kind: 'exec',
            relDir: go.relDir,
            timeout: 6 * 60_000,
          };
          const goSkip = buildGate.skip || goGate.skip;
          const goReason = buildGate.skip ? buildGate.reason : goGate.reason;

          it.skipIf(goSkip)(
            `${go.id} — go build ./... passes + did real work [positive] (${goReason})`,
            async () => {
              const scaffold = scaffolds.get(scenario.slug)!;
              const componentDir = path.join(scaffold.projectDir, go.relDir);

              // No-op proof — the component must have ≥1 `.go` source.
              const goCount = await countGoSources(componentDir);
              expect(
                goCount,
                `${scenario.slug}/${go.id}: component has no .go source — a ` +
                  `go build here would be a no-op`,
              ).toBeGreaterThan(0);

              const result = await runCheck(componentDir, spec.name, 'exec', {
                timeout: spec.timeout,
              });
              expect(
                result.exitCode,
                `${scenario.slug}/${go.id}: go build ./... failed:\n` +
                  result.output.slice(-2000),
              ).toBe(0);
            },
          );

          it.skipIf(goSkip)(
            `${go.id} — go build ./... catches a syntax error [negative]`,
            async () => {
              const scaffold = scaffolds.get(scenario.slug)!;
              const result = await negativeCheck(scaffold, spec, async (copy) => {
                await injectGoViolation(path.join(copy, go.relDir));
              });
              expect(result.exitCode).not.toBe(0);
              expect(
                /syntax error/i.test(result.output),
                `${scenario.slug}/${go.id}: expected a Go syntax error, got:\n` +
                  result.output.slice(-1500),
              ).toBe(true);
            },
          );
        }

        // ── positive/negative — d1 db:check, per d1 database ───────────────────────
        for (const d1 of d1Databases) {
          const spec: CheckSpec = {
            id: `${scenario.slug}:${d1.id}:db-check`,
            name: 'db:check',
            kind: 'script',
            relDir: d1.relDir,
            timeout: 4 * 60_000,
          };

          it.skipIf(buildGate.skip)(
            `${d1.id} — db:check passes over REAL migrations [positive]`,
            async () => {
              const scaffold = scaffolds.get(scenario.slug)!;

              // `drizzle-kit check` on ZERO migrations is vacuous ("Everything's
              // fine"). The no-op rule wants REAL migrations checked — but generating them
              // WRITES: a column into `public/schema.ts`, a migration, a snapshot
              // and a journal. So the whole positive runs on a COPY; the shared
              // scaffold is read-only and every later test reads it.
              //
              // BOTH halves move together. Generating in the copy while checking
              // the shared scaffold would be worse than the pollution it
              // replaces: `positiveCheck` resolves its cwd from
              // `scaffold.projectDir` (`harness/phases.ts`), so the check would
              // inspect the shared scaffold's still-EMPTY `migrations/`, print
              // "Everything's fine", exit 0 — a vacuous pass wearing the snapshot
              // assertion's evidence.
              await withMutatedCopy(
                scaffold.projectDir,
                async (copyProjectDir) => {
                  // Same scaffold, re-pointed at the copy — `positiveCheck`
                  // resolves `spec.relDir` against `projectDir`, so this is what
                  // moves the check into the directory the migrations live in.
                  const copied: GeneratedScaffold = {
                    ...scaffold,
                    projectDir: copyProjectDir,
                  };
                  const d1Dir = path.join(copyProjectDir, d1.relDir);

                  const metaDir = await ensureD1Migrations(d1Dir, 1);
                  const snapshots = (await readdir(metaDir)).filter((f) =>
                    f.endsWith('_snapshot.json'),
                  );
                  expect(
                    snapshots.length,
                    `${scenario.slug}/${d1.id}: db:generate produced no ` +
                      `snapshots — db:check would be a no-op`,
                  ).toBeGreaterThan(0);

                  // `did real work` = the wrapper discovered ≥1 schema. It exits 1
                  // with "No schema directories found" otherwise, and prints this
                  // line per schema BEFORE invoking drizzle-kit
                  // (`tools/d1-migrate/src/cli.ts`) — so it proves discovery, NOT
                  // that anything was validated. The cwd assertion below is what
                  // proves that.
                  const result = await positiveCheck(copied, spec, (r) =>
                    /drizzle-kit check/i.test(r.output),
                  );
                  expect(result.exitCode).toBe(0);

                  // THE load-bearing assertion. `drizzle-kit check` over an empty
                  // `migrations/` prints "Everything's fine" and exits 0, so every
                  // other assertion here is satisfiable with the check running in
                  // the WRONG tree: the snapshots exist (in the copy), the
                  // wrapper announced itself, the exit code is 0 — and nothing was
                  // validated. Comparing against `d1Dir` rather than
                  // `copyProjectDir` is deliberate: `d1Dir` is where the snapshots
                  // were counted, so this ties the count and the check to one
                  // directory. Reverting `positiveCheck(copied, …)` to
                  // `positiveCheck(scaffold, …)` — a regression that once shipped —
                  // fails HERE and nowhere else.
                  expect(
                    result.cwd,
                    `${scenario.slug}/${d1.id}: db:check ran in ${result.cwd}, ` +
                      `but the ${snapshots.length} snapshot(s) it claims to ` +
                      `validate are in ${d1Dir}. A check over an empty ` +
                      `migrations/ exits 0 — this positive would be vacuous.`,
                  ).toBe(d1Dir);
                },
                { label: `${spec.id}-pos` },
              );
            },
          );

          it.skipIf(buildGate.skip)(
            `${d1.id} — db:check catches a corrupted journal [negative]`,
            async () => {
              const scaffold = scaffolds.get(scenario.slug)!;
              // The mutation generates ≥2 migrations then collides two snapshots'
              // `prevId` — `drizzle-kit check` must exit non-zero.
              const result = await negativeCheck(scaffold, spec, async (copy) => {
                await corruptD1Journal(path.join(copy, d1.relDir));
              });
              expect(result.exitCode).not.toBe(0);
              expect(
                /collision/i.test(result.output),
                `${scenario.slug}/${d1.id}: expected a drizzle-kit collision ` +
                  `error, got:\n` + result.output.slice(-1500),
              ).toBe(true);
            },
          );
        }
      });
    }

    // A single explicit no-op disproof for the suite: report the build check
    // inventory so the run output proves build did real work, not vacuous skips.
    if (family === 'e2e') it.skipIf(buildGate.skip)('build — reports a non-trivial check inventory', () => {
      let tsCount = 0;
      let goCount = 0;
      let d1Count = 0;
      for (const scenario of buildScenarios) {
        const { tsWorkspaces, goComponents, d1Databases } =
          workItemsFor(scenario);
        tsCount += tsWorkspaces.length;
        goCount += goComponents.length;
        d1Count += d1Databases.length;
      }
      // Thresholds set to the OBSERVED counts on the 2-scenario shared set:
      //  - root-only: 0 ts ws, 0 go, 0 d1
      //  - full-multi-stack: 1 e2e + 2 website + 3 worker (2 HTTP, 1 host) +
      //    2 mobile + 2 d1 ts ws = 10 ts, 2 go, 2 d1
      // Total: 10 ts / 2 go / 2 d1.
      expect(tsCount).toBeGreaterThanOrEqual(10);
      expect(goCount).toBeGreaterThanOrEqual(2);
      expect(d1Count).toBeGreaterThanOrEqual(2);
      console.log(
        `[build] check inventory across ${buildScenarios.length} shared scenarios — ` +
          `ts-typecheck/build=${tsCount} go-build=${goCount} ` +
          `d1-db-check=${d1Count} | scaffolds-loaded=${scaffolds.size} ` +
          `go-capability=${has('go') ? 'present' : 'MISSING'}`,
      );
    });
  });
}
