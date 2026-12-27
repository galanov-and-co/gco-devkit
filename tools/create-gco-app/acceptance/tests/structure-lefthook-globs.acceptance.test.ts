/**
 * structure — lefthook glob sanity + create-vs-add `lefthook.yml` equality.
 *
 * The scaffolded `lefthook.yml` declares `glob_matcher: gobwas` and gives each
 * per-component hook command a `glob:`. A glob that matches ZERO files in the
 * scaffold (wrong depth, a single-option brace, a stale path) is a bug — the
 * hook would silently never fire.
 *
 * THIS ASSERTS, per scenario:
 *  - for each glob-bearing hook command, its `glob:` matches ≥1 file actually
 *    present in the scaffold — on the `create`-built AND the `add`-built tree;
 *  - the two trees' `lefthook.yml` documents are DEEP-EQUAL once parsed.
 *
 * This runs against BOTH a `create`-built scaffold
 * and an `add`-built one — the add-vs-create drift class (per-component hooks duplicated
 * between `lefthook.yml.eta` and `lefthook.ts`) is an add-vs-create-only bug,
 * so a `create`-only check would miss it. Two scenarios are exercised: the
 * full-stack one (website + worker + go + d1 — the richest hook set) and the
 * mobile-only one (`buildMobileHooks`, which no other scenario here reaches).
 *
 * WHY THE EQUALITY IS A WHOLE-DOCUMENT COMPARISON, AND WHAT IT PAYS FOR.
 * This test used to compare a derived `${hook}/${command}=${glob}` string set,
 * built by `collectGlobHooks` — which skips any command whose `glob:` is empty.
 * That left four dimensions of the add path uncovered:
 *
 *  - `root:`, emitted on EVERY per-component command
 *    (`src/scaffold/project-files/lefthook.ts`). A wrong `root:` runs the hook
 *    in the wrong directory — silently, and add-path-only.
 *  - `run:` and `stage_fixed:` — the command body, and whether an auto-fixed
 *    file is re-staged.
 *  - the glob-less commands (`secret-scan`, `gco-doctor`, `commitlint`, and
 *    since the language gates `i18n-check` and `i18n-scope`), which the glob
 *    filter dropped, so structure never saw them at all.
 *  - `parallel:` on a hook block, and the top-level `glob_matcher:`.
 *    `ensureCommandsMap` synthesises `parallel: true` for a block it has to
 *    create, so a block built by that fallback rather than by the `.eta`
 *    skeleton was invisible.
 *
 * Comparing the PARSED documents (comments and key order are noise) covers all
 * of those, and covers a key added later without another edit here. It is what
 * pays for the `run-lefthook` add-path trim: see that file's header for the
 * residual this comparison provably cannot reach.
 *
 * GLOB MATCHER CHOICE. lefthook compiles globs with github.com/gobwas/glob via
 * `glob.Compile(pattern)` — NO separator argument. With no separators, gobwas
 * `*` / `?` match ANY character INCLUDING `/`, so `website/main/src/*.{css}`
 * matches `website/main/src/styles/global.css` at any depth. A plain
 * `minimatch`/`picomatch` matcher (whose `*` stops at `/`) would WRONGLY report
 * that css glob as matching zero files. We therefore use a purpose-built
 * gobwas-faithful matcher (`harness/glob.ts`) that translates the gobwas
 * pattern to an anchored RegExp — exact for the `* ** ? {…} […]` + literal
 * subset the scaffolder emits. See `harness/glob.ts` for the token-by-token
 * translation rationale, and `harness/glob.unit.test.ts` for the faithfulness
 * proof, which used to live here and now runs in the default `pnpm test`
 * because it reads no scaffold.
 *
 * SVELTE HOOK — the one exemption from "matches ≥1 file". Each website still
 * gets a `<website>-lint-svelte` pre-commit command, `glob:
 * <website>/src/*.svelte`, but the website template ships no `.svelte` file:
 * its demo island was removed with the sync-based i18n template, and the hook
 * is kept, anticipatory, for the first island a product adds. So that command
 * alone may match zero files, and only while the scaffold tree holds ZERO
 * `.svelte` files: the first `.svelte` file anywhere makes the ordinary rule
 * apply again, and a zero-match on any other command is still red. What pays
 * for the gap: the glob has the `<website>/src/*` form of its sibling
 * commands' globs, which do match here, and `run-website-checks` installs the
 * probe island (`acceptance/fixtures/probe-island`) into a copy and runs the
 * hook's own `pnpm lint:svelte` over it.
 *
 * No-op guards — the glob tests assert they FOUND glob-bearing hooks, and
 * the equality test asserts, BEFORE comparing, that the document it is about to
 * compare actually carries every dimension listed above. Two empty maps are
 * deep-equal; without that guard a `lefthook.yml` that parsed to nothing would
 * pass this file green.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFile } from 'node:child_process';
import { posix } from 'node:path';
import { promisify } from 'node:util';
import {
  DEVKIT_ROOT,
  cleanupDir,
  countGobwasMatches,
  gobwasMatch,
  generateViaAdd,
  generateViaCreate,
  getScenario,
  listScaffoldFiles,
  readJsonFile,
  readYamlFile,
  type GeneratedScaffold,
} from '../harness/index.js';

const execFileAsync = promisify(execFile);

/**
 * The shared branch-guard portion of `check:guards`, READ FROM `gco-devkit/package.json` rather than
 * restated here. `portfolio/rules/devops/security-scanning.md` §7 requires every
 * repository to declare both branch guards AND to run this in its own gate.
 *
 * WHY THIS IS ASSERTED HERE AND NOT ONLY IN run. The `lefthook.yml` drift checks in
 * this file prove the scaffolder EMITS the guards. They cannot prove anything
 * about a project once it exists: `check:guards` is what detects a guard that
 * someone later comments out, from inside the generated repo. Shipping the
 * guards without it reproduces exactly the hole that let gco-iam's pair sit
 * disabled for that repository's whole life — the hole `check:guards` was
 * written to close, re-opened one level down in the scaffolder.
 *
 * WHY IT IS READ AND NOT HARDCODED. A literal here would be one more copy of the
 * script every member repository carries, and the test would only ever compare
 * the template against its own twin: move the canonical in the member repos
 * without touching the template and the assertion stays green, which is the
 * exact failure it exists to catch.
 * That is the shape already tracked in the backlog for the Renovate guard, which
 * hardcodes gco-infra's linter tags and cannot check them because gco-infra has
 * no test runner. devkit CAN check its own, so it does.
 */
async function canonicalCheckGuards(): Promise<string> {
  const pkg = (await readJsonFile(DEVKIT_ROOT, 'package.json')) as {
    scripts?: Record<string, string>;
  };
  const script = pkg.scripts?.['check:guards'];
  // Fail loudly rather than comparing the template against `undefined`, which
  // would pass the moment devkit's own script were renamed or removed.
  if (!script) throw new Error('gco-devkit/package.json declares no check:guards to compare against');
  const repositoryOnly = ' && node check-gh-repo-config-manifest.mjs';
  if (!script.endsWith(repositoryOnly)) {
    throw new Error('gco-devkit check:guards must finish with the repository-only manifest assertion');
  }
  return script.slice(0, -repositoryOnly.length);
}

/** The three hook sections a scaffolded `lefthook.yml` can carry. */
const HOOK_BLOCKS = ['pre-commit', 'pre-push', 'commit-msg'] as const;

/** The hook blocks the `.eta` skeleton ships with an explicit `parallel:`. */
const PARALLEL_BLOCKS = ['pre-commit', 'pre-push'] as const;

/** A single lefthook hook command that declared a `glob:`. */
interface GlobHook {
  /** `pre-commit` / `pre-push` / `commit-msg`. */
  readonly hook: string;
  /** The command key, e.g. `main-lint-css`. */
  readonly command: string;
  /** The declared gobwas glob. */
  readonly glob: string;
}

/** One scenario's expectations — what its `lefthook.yml` must carry. */
interface LefthookScenarioSpec {
  /** `scenarios.ts` slug. */
  readonly slug: string;
  /** No-op floor for glob-bearing commands (the per-glob loop's no-op guard). */
  readonly minGlobHooks: number;
  /**
   * No-op floor for the facet-root coverage loop: the number of files this
   * scenario is known to place directly in a directory one of its globs names,
   * and to declare as that glob's business. Zero would make `assertFacetRootFilesCovered`
   * vacuous, which is precisely the state gco-devkit#485 lived in.
   */
  readonly minFacetRootFiles: number;
  /**
   * Every command name this scenario emits — INCLUDING the glob-less three.
   * Their presence is what proves the comparison below is not silently running
   * over a glob-filtered subset again.
   */
  readonly expectedCommands: readonly string[];
}

/** Narrow an unknown YAML node to a plain record (`{}` when it is not one). */
function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/** Extract every glob-bearing hook command from a parsed `lefthook.yml`. */
function collectGlobHooks(lefthook: unknown): GlobHook[] {
  const out: GlobHook[] = [];
  for (const [key, mapping] of Object.entries(collectCommands(lefthook))) {
    const glob = mapping['glob'];
    if (typeof glob === 'string' && glob.length > 0) {
      const [hook, command] = splitCommandKey(key);
      out.push({ hook, command, glob });
    }
  }
  return out;
}

/**
 * Every hook command in a parsed `lefthook.yml`, keyed `<hook>/<command>` and
 * carrying its WHOLE mapping. Deliberately NOT glob-filtered — the glob-less
 * commands are the ones the old comparison dropped.
 */
function collectCommands(
  lefthook: unknown,
): Record<string, Record<string, unknown>> {
  const doc = asRecord(lefthook);
  const out: Record<string, Record<string, unknown>> = {};
  for (const hookName of HOOK_BLOCKS) {
    const commands = asRecord(asRecord(doc[hookName])['commands']);
    for (const [command, mapping] of Object.entries(commands)) {
      out[`${hookName}/${command}`] = asRecord(mapping);
    }
  }
  return out;
}

/** Split a `<hook>/<command>` key back into its two halves. */
function splitCommandKey(key: string): [string, string] {
  const slash = key.indexOf('/');
  return [key.slice(0, slash), key.slice(slash + 1)];
}

/** The per-website Svelte lint hook the exemption in the header covers, and nothing else. */
const SVELTE_HOOK_COMMAND = /^[a-z0-9-]+-lint-svelte$/;

/**
 * Assert every glob-bearing hook in a scaffold's `lefthook.yml` matches ≥1
 * scaffold file. Shared by the `create` and `add` cases below.
 */
async function assertLefthookGlobsMatch(
  scaffold: GeneratedScaffold,
  minGlobHooks: number,
  minFacetRootFiles: number,
): Promise<void> {
  const lefthook = await readYamlFile(scaffold.projectDir, 'lefthook.yml');
  const globHooks = collectGlobHooks(lefthook);
  const files = await listScaffoldFiles(scaffold.projectDir);

  // No-op guard — the scaffold MUST have glob hooks; a zero here means we
  // parsed nothing and the per-glob loop below is vacuous.
  expect(
    globHooks.length,
    `${scaffold.mode}: lefthook.yml exposed no glob-bearing hooks`,
  ).toBeGreaterThanOrEqual(minGlobHooks);
  expect(files.length, `${scaffold.mode}: scaffold has no files`).toBeGreaterThan(
    0,
  );

  // The one written exemption (header, SVELTE HOOK): `<website>-lint-svelte`
  // may match zero files, and only while the tree holds zero `.svelte` files.
  const svelteFiles = files.filter((f) => f.endsWith('.svelte'));
  const zeroMatch: string[] = [];
  for (const gh of globHooks) {
    const n = countGobwasMatches(gh.glob, files);
    if (n === 0) {
      if (
        SVELTE_HOOK_COMMAND.test(gh.command) &&
        gh.glob.endsWith('*.svelte') &&
        svelteFiles.length === 0
      ) {
        continue;
      }
      zeroMatch.push(`${gh.hook}/${gh.command} glob="${gh.glob}"`);
    }
  }
  expect(
    zeroMatch,
    `${scaffold.mode}: ${zeroMatch.length} lefthook glob(s) matched ZERO ` +
      `files — a stale/wrong-depth/single-brace glob:\n  ` +
      zeroMatch.join('\n  '),
  ).toEqual([]);

  // Matching ≥1 file is not the same as covering the facet root (#485).
  assertFacetRootFilesCovered(scaffold, globHooks, files, minFacetRootFiles);
}

/**
 * Concrete paths at `dir` that a glob's final segment claims, one per extension
 * it names: `*.{ts,tsx}` yields `<dir>/t1-facet-root-probe.ts` and `.tsx`,
 * `*.go` yields `<dir>/t1-facet-root-probe.go`. Only the `*` + single brace
 * group form the scaffolder emits is expanded; anything else yields no probe
 * and is left to the real-file loop.
 */
function facetRootProbes(dir: string, basenamePattern: string): string[] {
  const match = /^\*\.(?:\{([^{}]+)\}|([A-Za-z0-9]+))$/.exec(basenamePattern);
  if (!match) return [];
  const extensions = match[1] !== undefined ? match[1].split(',') : [match[2] ?? ''];
  return extensions
    .map((ext) => ext.trim())
    .filter((ext) => ext.length > 0)
    .map((ext) => `${dir}/t1-facet-root-probe.${ext}`);
}

/**
 * Assert every glob-bearing hook covers the files sitting DIRECTLY in the
 * directory the glob itself names — the facet root (gco-devkit#485).
 *
 * WHY THE "≥1 MATCH" CHECK ABOVE COULD NOT SEE THIS. The old mobile glob
 * (a doublestar segment before the final one) matched every NESTED `.tsx`
 * under `mobile/app/`, so the zero-match check was green for the whole life of
 * the defect while `mobile/app/app.config.ts`, `env.d.ts` and `expo-env.d.ts`
 * were never handed to prettier, eslint, tsc or the unit tests. A glob can be
 * wrong without matching nothing: the failure is PARTIAL coverage, and only an
 * assertion about a specific file class can find it.
 *
 * WHAT COUNTS AS "SHOULD BE COVERED", AND WHY IT IS DERIVED FROM THE GLOB.
 * The candidate directory is the glob's own literal directory prefix, with any
 * doublestar segment removed: `<facet>` + doublestar + `/*.go` names
 * `<facet>`, and `website/main/src/*.{ts,tsx}` names `website/main/src`. The
 * hook's `root:` is deliberately NOT used — several hooks legitimately scope a
 * glob BELOW their root (`root: website/main`, glob under `src/`), and a
 * root-derived candidate set would demand they cover `website/main/vite.config.ts`,
 * which they are not meant to. Derived from the glob, the claim is exactly the
 * one #485 violated: whatever directory a glob names, it must reach the files
 * lying in it, not only the ones nested underneath.
 *
 * A file is a candidate when it lies directly in that directory and its
 * BASENAME matches the glob's final segment — i.e. the hook already declares
 * that file kind is its business.
 *
 * REAL FILES ARE NOT ENOUGH. A scaffolded Go component has no `.go` file at its
 * root (only `cmd/`, `modules/`, `pkg/`), so the real-file loop below is empty
 * for the Go hook and cannot fail: restoring the doublestar in
 * `buildGoPrePushHooks` left this whole file green. Every hook is therefore ALSO
 * checked against a SYNTHETIC path at its own directory root, one per extension
 * its glob names — a file the scaffold does not ship today but that a developer
 * adding `server/<name>/doc.go` creates tomorrow, and the exact shape the defect
 * dropped.
 */
function assertFacetRootFilesCovered(
  scaffold: GeneratedScaffold,
  globHooks: readonly GlobHook[],
  files: readonly string[],
  minFacetRootFiles: number,
): void {
  const uncovered: string[] = [];
  const synthetic: string[] = [];
  let candidates = 0;
  let probes = 0;

  for (const gh of globHooks) {
    const lastSlash = gh.glob.lastIndexOf('/');
    if (lastSlash < 0) continue;
    const basenamePattern = gh.glob.slice(lastSlash + 1);
    // The directory the glob names, at depth zero: drop the doublestar
    // segments whose trailing separator is what forces a nested directory.
    const dir = gh.glob
      .slice(0, lastSlash)
      .split('/')
      .filter((segment) => segment !== '**')
      .join('/');
    if (dir.length === 0) continue;

    for (const file of files) {
      if (posix.dirname(file) !== dir) continue;
      if (!gobwasMatch(basenamePattern, posix.basename(file))) continue;
      candidates += 1;
      if (!gobwasMatch(gh.glob, file)) {
        uncovered.push(
          `${gh.hook}/${gh.command} glob="${gh.glob}" misses ${file}`,
        );
      }
    }

    // The synthetic probes — one per extension the glob's final segment names.
    for (const probe of facetRootProbes(dir, basenamePattern)) {
      probes += 1;
      if (!gobwasMatch(gh.glob, probe)) {
        synthetic.push(
          `${gh.hook}/${gh.command} glob="${gh.glob}" would miss ${probe}`,
        );
      }
    }
  }

  // No-op guard for the synthetic half — a glob whose final segment names
  // no extension contributes no probe, and a scenario where that were true of
  // every hook would pass the check below having compared nothing.
  expect(
    probes,
    `${scaffold.mode}: no facet-root probe could be derived from any glob`,
  ).toBeGreaterThanOrEqual(globHooks.length);

  expect(
    synthetic,
    `${scaffold.mode}: ${synthetic.length} lefthook glob(s) would skip a file ` +
      `created directly in the directory they name (gco-devkit#485):\n  ` +
      synthetic.join('\n  '),
  ).toEqual([]);

  // No-op guard — a scaffold with no root-level source of any hook's own
  // file kinds would pass the loop above having compared nothing.
  expect(
    candidates,
    `${scaffold.mode}: found no facet-root files to check coverage against — ` +
      `the assertion below is vacuous`,
  ).toBeGreaterThanOrEqual(minFacetRootFiles);

  expect(
    uncovered,
    `${scaffold.mode}: ${uncovered.length} lefthook glob(s) skip a file lying ` +
      `directly in the directory they name (gco-devkit#485 — a doublestar ` +
      `segment before the final one requires at least one directory):\n  ` +
      uncovered.join('\n  '),
  ).toEqual([]);
}

/**
 * NO-OP GUARD for the deep equality — run BEFORE the comparison.
 *
 * `toEqual` is satisfied by two empty maps, by two documents whose hook blocks
 * all parsed away, and by two documents that lost the same key. Each assertion
 * here names one dimension the comparison is supposed to be carrying, so a
 * comparison that has quietly stopped carrying it fails HERE, with a message
 * saying which, rather than passing green on nothing.
 */
function assertComparisonHasTeeth(
  lefthook: unknown,
  spec: LefthookScenarioSpec,
): void {
  const doc = asRecord(lefthook);

  // The semantics the whole matcher — and every glob assertion above — assumes.
  expect(
    doc['glob_matcher'],
    `${spec.slug}: lefthook.yml must declare \`glob_matcher: gobwas\``,
  ).toBe('gobwas');

  // All three hook blocks are present and carry a commands map.
  for (const hookName of HOOK_BLOCKS) {
    expect(
      Object.keys(asRecord(asRecord(doc[hookName])['commands'])).length,
      `${spec.slug}: hook block "${hookName}" has no commands — the ` +
        `comparison would be running over a missing block`,
    ).toBeGreaterThan(0);
  }

  // Block-level keys are inside the comparison. `ensureCommandsMap` synthesises
  // `parallel: true` for a block it has to create, so a block built by that
  // fallback rather than by the `.eta` skeleton must not be invisible.
  for (const hookName of PARALLEL_BLOCKS) {
    expect(
      asRecord(doc[hookName])['parallel'],
      `${spec.slug}: hook block "${hookName}" lost its \`parallel:\` key`,
    ).toBe(true);
  }

  // Every expected command — INCLUDING the glob-less three, whose absence is
  // exactly what the old glob-filtered comparison could not see.
  const commands = collectCommands(lefthook);
  const present = new Set(
    Object.keys(commands).map((key) => splitCommandKey(key)[1]),
  );
  const missing = spec.expectedCommands.filter((name) => !present.has(name));
  expect(
    missing,
    `${spec.slug}: lefthook.yml is missing ${missing.length} expected ` +
      `command(s) — the comparison cannot cover a command that is not there:\n` +
      `  ${missing.join('\n  ')}`,
  ).toEqual([]);

  // The whole command MAPPING is in the comparison, not just its name. `root:`
  // is the key nothing compared before this test was strengthened: a wrong one
  // runs the hook in the wrong directory, silently.
  const withRoot = Object.entries(commands).filter(
    ([, mapping]) => typeof mapping['root'] === 'string',
  );
  expect(
    withRoot.length,
    `${spec.slug}: no command carries a \`root:\` — the mappings being ` +
      `compared have been flattened away`,
  ).toBeGreaterThan(0);
}

/**
 * Register the glob-sanity + create-vs-add equality suite for one scenario.
 * Both entry points are generated install-free (`generateLockfile: false`), so
 * a scenario costs two scaffolds and no `pnpm install`.
 */
function registerLefthookScenario(spec: LefthookScenarioSpec): void {
  describe(`${spec.slug} — lefthook glob sanity + create/add equality`, () => {
    let created: GeneratedScaffold;
    let added: GeneratedScaffold;

    beforeAll(async () => {
      const scenario = getScenario(spec.slug);
      // Exercise BOTH entry points to catch add-vs-create drift.
      created = await generateViaCreate(scenario, { generateLockfile: false });
      added = await generateViaAdd(scenario, { generateLockfile: false });
    });

    afterAll(async () => {
      if (created) await cleanupDir(created.scenarioDir);
      if (added) await cleanupDir(added.scenarioDir);
    });

    it('create-built — every lefthook glob matches ≥1 scaffold file', async () => {
      expect(created.mode).toBe('create');
      await assertLefthookGlobsMatch(
        created,
        spec.minGlobHooks,
        spec.minFacetRootFiles,
      );
    });

    it('add-built — every lefthook glob matches ≥1 scaffold file (add-vs-create drift)', async () => {
      expect(added.mode).toBe('add');
      await assertLefthookGlobsMatch(
        added,
        spec.minGlobHooks,
        spec.minFacetRootFiles,
      );
    });

    it('emits `check:guards`, and `quality:local` runs it', async () => {
      // The guards being DECLARED is not the same as anything checking they stay
      // declared. Both legs are asserted, because either alone is vacuous: a
      // `check:guards` nothing invokes never runs, and a `quality:local` that
      // references a missing script fails for the wrong reason.
      const pkg = (await readJsonFile(created.projectDir, 'package.json')) as {
        scripts?: Record<string, string>;
      };
      const scripts = pkg.scripts ?? {};

      // Compared against devkit's own script, so the template cannot silently
      // drift away from the canonical the member repos share.
      expect(scripts['check:guards']).toBe(await canonicalCheckGuards());
      expect(scripts['quality:local']).toContain('pnpm check:guards');
    });

    it('the emitted `check:guards` actually passes against the emitted lefthook.yml', async () => {
      // Emission and composition are different claims. The two assertions above
      // prove the script is present and wired; neither proves it AGREES with the
      // document it greps. A consistent rename of both hooks would leave a
      // perfectly valid lefthook.yml on which this hardcoded grep fails — red in
      // every scaffolded project, on a correct file. The rule this enforces calls
      // a gate that fails on legitimate input as disqualifying as one that cannot
      // fail, so the composition is asserted rather than assumed.
      //
      // No install, no Docker, no network: `sh -c` over two files on disk.
      const script = (await canonicalCheckGuards());
      const run = execFileAsync('sh', ['-c', script], { cwd: created.projectDir });
      // `execFile` leaves stdin an open pipe; end it so a reader sees EOF (gco-devkit#1272).
      run.child.stdin?.end();
      await expect(run).resolves.toBeDefined();
    });

    it('create and add produce an IDENTICAL lefthook.yml (add-vs-create drift)', async () => {
      // The hooks must be identical whether built by `create` or by `add` —
      // `updateLefthook` is the single source of truth. A divergent document is
      // the exact drift the add path is checked for. Assert the
      // modes first: a variable swap here would compare `create` against
      // `create` and pass having tested nothing.
      expect(created.mode).toBe('create');
      expect(added.mode).toBe('add');

      const createdDoc = await readYamlFile(created.projectDir, 'lefthook.yml');
      const addedDoc = await readYamlFile(added.projectDir, 'lefthook.yml');

      // No-op guard — in FRONT of the comparison, so two empty documents cannot pass.
      assertComparisonHasTeeth(createdDoc, spec);

      // The parsed documents, whole: every hook block, every command, every key
      // of every command mapping, and every top-level key. Comments and key
      // order are noise and are not compared.
      expect(addedDoc).toEqual(createdDoc);
    });
  });
}

describe('structure — lefthook glob sanity (create + add) [structure]', () => {
  // Full-stack: website `main` (7 hooks) + the shared UI library (4) + worker `api` (4) + go `server`
  // pre-push (1) + the project-wide `openapi-codegen-check` (1) +
  // `main-page-weight` (1) = 18 glob-bearing, plus the glob-less three.
  registerLefthookScenario({
    slug: 'full-stack',
    minGlobHooks: 10,
    minFacetRootFiles: 1,
    expectedCommands: [
      'main-format',
      'main-lint-code',
      'main-lint-css',
      'main-lint-tsc',
      'main-lint-astro',
      'main-lint-svelte',
      'main-test-unit',
      'ui-library-format',
      'ui-library-lint-code',
      'ui-library-lint-css',
      'ui-library-lint-types',
      'api-format',
      'api-lint-code',
      'api-lint-tsc',
      'api-test-unit',
      'openapi-codegen-check',
      'server-quality',
      'main-page-weight',
      'secret-scan',
      'gco-doctor',
      'commitlint',
      // The branch guards (`4161db8`). Added by hand because this list is a
      // hand-written literal and `assertComparisonHasTeeth` is ONE-DIRECTIONAL
      // — it reports commands that are absent, never ones that are extra — so
      // two new skeleton hooks could not have reddened it. The create-vs-add
      // `toEqual` stayed green through the merge too, correctly: a symmetric
      // addition to both modes is not drift. Nothing here would have caught
      // this; only `run-scenario-matrix`'s comparison against the emitted file
      // did, which is why that one is the guard to watch for skeleton changes.
      'prevent-commit-to-main',
      'prevent-push-to-main',
      // The product's language gates: `gco-i18n check` at pre-commit, its
      // scope-shrink class at commit-msg. Glob-less, so only this list names them.
      'i18n-check',
      'i18n-scope',
    ],
  });

  // Mobile-only: `buildMobileHooks`'s 4 pre-commit hooks, which the full-stack
  // scenario does not reach at all — without this scenario the mobile add path
  // has no create-vs-add cover anywhere once `run-lefthook`'s mobile add block
  // is trimmed.
  registerLefthookScenario({
    slug: 'mobile-only',
    minGlobHooks: 4,
    minFacetRootFiles: 1,
    expectedCommands: [
      'app-format',
      'app-lint-code',
      'app-lint-tsc',
      'app-test-unit',
      'secret-scan',
      'gco-doctor',
      'commitlint',
      // The branch guards (`4161db8`). Added by hand because this list is a
      // hand-written literal and `assertComparisonHasTeeth` is ONE-DIRECTIONAL
      // — it reports commands that are absent, never ones that are extra — so
      // two new skeleton hooks could not have reddened it. The create-vs-add
      // `toEqual` stayed green through the merge too, correctly: a symmetric
      // addition to both modes is not drift. Nothing here would have caught
      // this; only `run-scenario-matrix`'s comparison against the emitted file
      // did, which is why that one is the guard to watch for skeleton changes.
      'prevent-commit-to-main',
      'prevent-push-to-main',
      // The product's language gates: `gco-i18n check` at pre-commit, its
      // scope-shrink class at commit-msg. Glob-less, so only this list names them.
      'i18n-check',
      'i18n-scope',
    ],
  });
});
