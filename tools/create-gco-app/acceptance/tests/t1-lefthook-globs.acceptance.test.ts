/**
 * T1 structural — lefthook glob sanity (execution plan §6.2, §6.5, §6.4).
 *
 * The scaffolded `lefthook.yml` declares `glob_matcher: gobwas` and gives each
 * per-component hook command a `glob:`. A glob that matches ZERO files in the
 * scaffold (wrong depth, a single-option brace, a stale path) is a bug — the
 * hook would silently never fire.
 *
 * THIS ASSERTS, for each glob-bearing hook command in `lefthook.yml`:
 *  - its `glob:` matches ≥1 file actually present in the scaffold.
 *
 * §6.5 explicitly requires running this against BOTH a `create`-built scaffold
 * and an `add`-built one — the D7 drift class (per-component hooks duplicated
 * between `lefthook.yml.eta` and `lefthook.ts`) is an add-vs-create-only bug,
 * so a `create`-only check would miss it. We exercise the full-stack scenario
 * (frontend + worker + go + d1 — the richest hook set) through both entry
 * points.
 *
 * GLOB MATCHER CHOICE. lefthook compiles globs with github.com/gobwas/glob via
 * `glob.Compile(pattern)` — NO separator argument. With no separators, gobwas
 * `*` / `?` match ANY character INCLUDING `/`, so `frontend/main/src/*.{css}`
 * matches `frontend/main/src/styles/global.css` at any depth. A plain
 * `minimatch`/`picomatch` matcher (whose `*` stops at `/`) would WRONGLY report
 * that css glob as matching zero files. We therefore use a purpose-built
 * gobwas-faithful matcher (`harness/glob.ts`) that translates the gobwas
 * pattern to an anchored RegExp — exact for the `* ** ? {…} […]` + literal
 * subset the scaffolder emits. See `harness/glob.ts` for the token-by-token
 * translation rationale.
 *
 * §6.4 no-op guard — the test asserts it FOUND glob-bearing hooks (a
 * full-stack scaffold has many); a "all globs match" assertion over zero hooks
 * would be a false pass.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  cleanupDir,
  countGobwasMatches,
  generateViaAdd,
  generateViaCreate,
  getScenario,
  gobwasMatch,
  listScaffoldFiles,
  readYamlFile,
  type GeneratedScaffold,
} from '../harness/index.js';

/** A single lefthook hook command that declared a `glob:`. */
interface GlobHook {
  /** `pre-commit` / `pre-push` / `commit-msg`. */
  readonly hook: string;
  /** The command key, e.g. `main-lint-css`. */
  readonly command: string;
  /** The declared gobwas glob. */
  readonly glob: string;
}

/** Extract every glob-bearing hook command from a parsed `lefthook.yml`. */
function collectGlobHooks(lefthook: unknown): GlobHook[] {
  const out: GlobHook[] = [];
  if (!lefthook || typeof lefthook !== 'object') return out;
  for (const hookName of ['pre-commit', 'pre-push', 'commit-msg']) {
    const hookBlock = (lefthook as Record<string, unknown>)[hookName];
    if (!hookBlock || typeof hookBlock !== 'object') continue;
    const commands = (hookBlock as { commands?: unknown }).commands;
    if (!commands || typeof commands !== 'object') continue;
    for (const [command, raw] of Object.entries(commands)) {
      if (!raw || typeof raw !== 'object') continue;
      const glob = (raw as { glob?: unknown }).glob;
      if (typeof glob === 'string' && glob.length > 0) {
        out.push({ hook: hookName, command, glob });
      }
    }
  }
  return out;
}

/**
 * Assert every glob-bearing hook in a scaffold's `lefthook.yml` matches ≥1
 * scaffold file. Shared by the `create` and `add` cases below.
 */
async function assertLefthookGlobsMatch(
  scaffold: GeneratedScaffold,
): Promise<void> {
  const lefthook = await readYamlFile(scaffold.projectDir, 'lefthook.yml');
  const globHooks = collectGlobHooks(lefthook);
  const files = await listScaffoldFiles(scaffold.projectDir);

  // §6.4 no-op guard — a full-stack scaffold MUST have many glob hooks; a zero
  // here means we parsed nothing and the per-glob loop below is vacuous.
  expect(
    globHooks.length,
    `${scaffold.mode}: lefthook.yml exposed no glob-bearing hooks`,
  ).toBeGreaterThanOrEqual(10);
  expect(files.length, `${scaffold.mode}: scaffold has no files`).toBeGreaterThan(
    0,
  );

  const zeroMatch: string[] = [];
  for (const gh of globHooks) {
    const n = countGobwasMatches(gh.glob, files);
    if (n === 0) {
      zeroMatch.push(`${gh.hook}/${gh.command} glob="${gh.glob}"`);
    }
  }
  expect(
    zeroMatch,
    `${scaffold.mode}: ${zeroMatch.length} lefthook glob(s) matched ZERO ` +
      `files — a stale/wrong-depth/single-brace glob:\n  ` +
      zeroMatch.join('\n  '),
  ).toEqual([]);
}

describe('T1 — lefthook glob sanity (create + add, full-stack) [T1]', () => {
  let created: GeneratedScaffold;
  let added: GeneratedScaffold;

  beforeAll(async () => {
    const scenario = getScenario('full-stack');
    // §6.5 — exercise BOTH entry points to catch D7 add-vs-create drift.
    created = await generateViaCreate(scenario, { generateLockfile: false });
    added = await generateViaAdd(scenario, { generateLockfile: false });
  });

  afterAll(async () => {
    if (created) await cleanupDir(created.scenarioDir);
    if (added) await cleanupDir(added.scenarioDir);
  });

  it('create-built — every lefthook glob matches ≥1 scaffold file', async () => {
    expect(created.mode).toBe('create');
    await assertLefthookGlobsMatch(created);
  });

  it('add-built — every lefthook glob matches ≥1 scaffold file (D7 drift)', async () => {
    expect(added.mode).toBe('add');
    await assertLefthookGlobsMatch(added);
  });

  // Faithfulness proof for the matcher this whole test depends on. If the
  // matcher were a plain single-level globber, the css-glob assertion above
  // would falsely pass on zero matches — so we prove the gobwas no-separator
  // semantics directly: `*` crosses `/`, braces alternate.
  describe('gobwas matcher faithfulness (matcher choice proof)', () => {
    it('`*` crosses `/` (no-separator gobwas semantics)', () => {
      // The exact lefthook css glob shape against a nested file.
      expect(
        gobwasMatch(
          'frontend/main/src/*.{css,astro,html,mdx}',
          'frontend/main/src/styles/global.css',
        ),
      ).toBe(true);
      // …and against a direct child.
      expect(
        gobwasMatch(
          'frontend/main/src/*.{ts,tsx}',
          'frontend/main/src/env.d.ts',
        ),
      ).toBe(true);
    });

    it('does not match outside the glob prefix / extension set', () => {
      expect(
        gobwasMatch('frontend/main/src/*.{ts,tsx}', 'frontend/main/src/x.css'),
      ).toBe(false);
      expect(
        gobwasMatch('edge/workers/api/src/*.ts', 'edge/workers/edge/src/x.ts'),
      ).toBe(false);
    });

    it('counts only matching paths', () => {
      const files = [
        'server/api/cmd/main.go',
        'server/api/modules/health/facade.go',
        'server/api/Makefile',
      ];
      expect(countGobwasMatches('server/api/**/*.go', files)).toBe(2);
    });
  });

  it('create and add produce the SAME lefthook hook set (D7 drift)', async () => {
    // D7: per-component hooks must be identical whether built by `create` or
    // `add` — `updateLefthook` is the single source of truth. A divergent hook
    // set is the exact drift §6.5 demands the add-path be checked for.
    const createdHooks = collectGlobHooks(
      await readYamlFile(created.projectDir, 'lefthook.yml'),
    )
      .map((h) => `${h.hook}/${h.command}=${h.glob}`)
      .sort();
    const addedHooks = collectGlobHooks(
      await readYamlFile(added.projectDir, 'lefthook.yml'),
    )
      .map((h) => `${h.hook}/${h.command}=${h.glob}`)
      .sort();
    expect(addedHooks).toEqual(createdHooks);
  });
});
