/**
 * Unit coverage for `copyScaffold`'s copy contract — the symlink half, and the
 * tier ladder that produces the copy.
 *
 * A Phase-3 copy is only isolated if its `node_modules` still resolves inside
 * ITSELF. `fs.cp` does not do that by default: it resolves every relative
 * symlink against the source directory and writes an ABSOLUTE path into the
 * copy, so a copied pnpm store points back at the scaffold it came from. The
 * observable damage arrives much later and looks like nothing to do with
 * copying — the first `pnpm <script>` in the copy re-links the workspace
 * packages but not the virtual store, leaving two resolutions of the same
 * dependency and, for React, an "Invalid hook call … more than one copy of
 * React" at SSR prerender.
 *
 * `copyScaffold` now picks between three mechanisms (directory `clonefile(2)`,
 * a per-file reflink `cp`, `fs.cp`), so every invariant below is proven PER
 * TIER: a tier that quietly followed a symlink, dropped an exec bit or reset an
 * mtime would otherwise only surface on the subset of hosts that select it.
 * The tier set is PROBED rather than assumed — a host without APFS has no
 * tier 1 to prove, and asserting one would red the suite on a tier it
 * structurally lacks.
 *
 * These tests are deliberately not acceptance tests: the invariants are a
 * handful of flags on a handful of calls, and they must be guarded by something
 * that runs in seconds on every `pnpm test`, not by a 20-minute T3 row.
 */

import { execFile } from 'node:child_process';
import {
  chmod,
  lstat,
  mkdir,
  readdir,
  readFile,
  readlink,
  realpath,
  rm,
  stat,
  symlink,
  utimes,
  writeFile,
} from 'node:fs/promises';
import { createServer } from 'node:net';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  cleanupAll,
  cleanupDir,
  collectCopySamples,
  copyScaffold,
  copyStats,
  COPY_TIER_ENV,
  COPY_TIER_FAIL_ENV,
  COPY_TIER_PROBED_ENV,
  makeScenarioDir,
  probeCopyTiers,
  projectDirFor,
  resolveCopyTier,
  trackForCleanup,
  verifyCopy,
  withMutatedCopy,
  type CopySamples,
  type CopyTier,
} from './workspace.js';

const run = promisify(execFile);

/**
 * The two link shapes, verbatim from a real pnpm workspace, that diverged in
 * the wild: the one a WORKSPACE PACKAGE resolves through, and the one a
 * dependency inside the VIRTUAL STORE resolves through. Keyed by their
 * location relative to the project root.
 */
const PNPM_LINKS = {
  'pkg/node_modules/dep': '../../node_modules/.pnpm/dep@1.0.0/node_modules/dep',
  'node_modules/.pnpm/consumer@1.0.0/node_modules/dep':
    '../../dep@1.0.0/node_modules/dep',
} as const;

/** Where both links above must land. */
const STORE_DEP = 'node_modules/.pnpm/dep@1.0.0/node_modules/dep';

/**
 * The real pnpm `.bin` shape: `.bin/<name>` is a SYMLINK into the virtual
 * store, never a regular file. That is the whole reason `sampleExecutable` and
 * `verifyCopy` must `stat` (follow) rather than `lstat` — a symlink's own mode
 * is always 0777, so `lstat` reports exec bits for every entry regardless of
 * what it points at.
 *
 * `BIN_PLAIN` is the other half: a `.bin` link whose TARGET carries no exec
 * bits — an ordinary packaging bug — which `stat` must skip and `lstat` would
 * happily sample. Named to sort first, so it is the entry a broken sampler
 * reaches first.
 */
const STORE_DEP_FROM_BIN = STORE_DEP.replace('node_modules/', '../');
const BIN_EXEC = 'node_modules/.bin/dep';
const BIN_EXEC_TARGET = `${STORE_DEP_FROM_BIN}/cli.js`;
/** Project-relative path of the file the exec bit actually lives on. */
const BIN_EXEC_FILE = `${STORE_DEP}/cli.js`;
const BIN_PLAIN = 'node_modules/.bin/a-not-exec';
const BIN_PLAIN_TARGET = `${STORE_DEP_FROM_BIN}/not-exec.js`;

/**
 * A link that ESCAPES the project, standing in for what `useLocalDeps`
 * materializes for each `link:`ed devkit package: relative text with enough
 * `..` to climb out of the project and back down to an external target. This is
 * the shape the depth invariant exists for — the store links above are
 * project-internal and survive any depth.
 */
const ESCAPING_LINK = 'node_modules/@galanov-and-co/external-dep';

/** Build a miniature pnpm-shaped project carrying `PNPM_LINKS`. */
async function makeStoreShapedScaffold(slug: string): Promise<string> {
  const scenarioDir = await makeScenarioDir(slug);
  const projectDir = path.join(scenarioDir, 'acceptance-app');
  await mkdir(path.join(projectDir, STORE_DEP), { recursive: true });
  await writeFile(
    path.join(projectDir, STORE_DEP, 'index.js'),
    'module.exports = 1;\n',
  );
  for (const [link, target] of Object.entries(PNPM_LINKS)) {
    const abs = path.join(projectDir, link);
    await mkdir(path.dirname(abs), { recursive: true });
    await symlink(target, abs);
  }
  return projectDir;
}

/**
 * Add `ESCAPING_LINK` to a scaffold, pointing at `externalTarget` by a RELATIVE
 * path — the same way `useLocalDeps` writes its `link:` overrides. Returns the
 * external target so the caller can assert the copy still reaches it.
 */
async function addEscapingLink(
  projectDir: string,
  externalTarget: string,
): Promise<string> {
  await mkdir(externalTarget, { recursive: true });
  await writeFile(path.join(externalTarget, 'index.js'), 'module.exports = 2;\n');
  const linkPath = path.join(projectDir, ESCAPING_LINK);
  await mkdir(path.dirname(linkPath), { recursive: true });
  await symlink(path.relative(path.dirname(linkPath), externalTarget), linkPath);
  return realpath(externalTarget);
}

/**
 * The tiers this host can actually run, probed once at collection time. Every
 * tier's rows are registered, and a tier this host lacks is a visible skip, so
 * a Docker-less/HFS+/linux host proves the tiers it has instead of failing on
 * one it cannot reach, and lists the same tests as any other host.
 */
const SUPPORTED_TIERS: CopyTier[] = await probeCopyTiers();

/** Every copy tier, whatever this host supports. */
const ALL_TIERS: readonly CopyTier[] = [1, 2, 3];

/** The tier the ladder picks here — the head of `SUPPORTED_TIERS`. */
const BEST_TIER: CopyTier = SUPPORTED_TIERS[0] ?? 3;

/** An mtime far enough in the past that "preserved" and "now" cannot be confused. */
const OLD_MTIME = new Date('2021-03-04T05:06:07.000Z');

/** Run `fn` with `env` applied to `process.env`, restoring it afterwards. */
async function withCopyEnv<T>(
  env: Record<string, string | undefined>,
  fn: () => Promise<T>,
): Promise<T> {
  const saved = new Map<string, string | undefined>();
  for (const [key, value] of Object.entries(env)) {
    saved.set(key, process.env[key]);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    return await fn();
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

/** Pin one tier, with fault injection explicitly off (they never combine). */
function pin(tier: CopyTier): Record<string, string | undefined> {
  return { [COPY_TIER_ENV]: String(tier), [COPY_TIER_FAIL_ENV]: undefined };
}

interface InvariantScaffold {
  readonly projectDir: string;
  /** Where the project-escaping `link:` points, realpath-resolved. */
  readonly external: string;
}

/**
 * The store-shaped scaffold plus the three things the remaining invariants need
 * and `PNPM_LINKS` alone cannot show: a project-escaping `link:`, an executable
 * `node_modules/.bin` entry, and a file with an OLD mtime.
 */
async function makeInvariantScaffold(slug: string): Promise<InvariantScaffold> {
  const projectDir = await makeStoreShapedScaffold(slug);
  const external = await addEscapingLink(
    projectDir,
    path.join(path.dirname(path.dirname(projectDir)), `${slug}-external`, 'pkg'),
  );
  // SYMLINKS into the virtual store, because that is what pnpm writes — see
  // BIN_EXEC. A regular file here is the one shape where `stat` and `lstat`
  // cannot differ, which would make every exec-bit assertion below unable to
  // see the distinction it exists to guard.
  await mkdir(path.join(projectDir, 'node_modules', '.bin'), { recursive: true });
  await writeFile(path.join(projectDir, BIN_EXEC_FILE), '#!/bin/sh\nexit 0\n');
  await chmod(path.join(projectDir, BIN_EXEC_FILE), 0o755);
  await symlink(BIN_EXEC_TARGET, path.join(projectDir, BIN_EXEC));
  await writeFile(
    path.join(projectDir, `${STORE_DEP}/not-exec.js`),
    'module.exports = 3;\n',
  );
  await chmod(path.join(projectDir, `${STORE_DEP}/not-exec.js`), 0o644);
  await symlink(BIN_PLAIN_TARGET, path.join(projectDir, BIN_PLAIN));

  await mkdir(path.join(projectDir, 'src'), { recursive: true });
  await writeFile(path.join(projectDir, 'src', 'dated.txt'), 'v1\n');
  await utimes(path.join(projectDir, 'src', 'dated.txt'), OLD_MTIME, OLD_MTIME);
  await writeFile(path.join(projectDir, 'src', 'mutable.txt'), 'source\n');
  return { projectDir, external };
}

/** How many files make a reap outlast the copy that queued it — see its use. */
const BULKY_FILE_COUNT = 4000;

/**
 * A scaffold big enough that DELETING a copy of it takes measurably longer than
 * MAKING one (measured on this host: ~124 ms reap against a ~56 ms clone). The
 * drain proof needs reaps that are still in flight when `cleanupAll` is called;
 * against a ten-file fixture they finish in the gap between copies and the row
 * measures nothing. No `node_modules`, so it stays cheap to sample.
 */
async function makeBulkyScaffold(slug: string): Promise<string> {
  const scenarioDir = await makeScenarioDir(slug);
  const projectDir = path.join(scenarioDir, 'acceptance-app');
  const dirs = 40;
  for (let d = 0; d < dirs; d++) {
    await mkdir(path.join(projectDir, `d${d}`), { recursive: true });
  }
  await Promise.all(
    Array.from({ length: BULKY_FILE_COUNT }, (_, i) =>
      writeFile(path.join(projectDir, `d${i % dirs}`, `f${i}.txt`), 'x'),
    ),
  );
  return projectDir;
}

describe('ensureSuiteRoot', () => {
  it('builds exactly ONE suite root when two callers race the first use', async () => {
    // Own the process's first suite-root use: `cleanupAll` resets the memo.
    await cleanupAll();

    const [first, second] = await Promise.all([
      makeScenarioDir('race-a'),
      makeScenarioDir('race-b'),
    ]);

    // Against a VALUE-memoized `ensureSuiteRoot` both callers pass the
    // `undefined` check before either `mkdtemp` resolves, so each builds its
    // own root and the loser is orphaned in `$TMPDIR` for the life of the
    // machine — which also falsifies "no scaffold directory outside the single
    // suite root". `global-setup.ts` hits this on every run: it builds both
    // shared scaffolds under one `Promise.all`.
    expect(path.dirname(first)).toBe(path.dirname(second));
    await expect(readdir(path.dirname(first))).resolves.toEqual(
      expect.arrayContaining([path.basename(first), path.basename(second)]),
    );
  });
});

describe('copyScaffold', () => {
  afterAll(async () => {
    await cleanupAll();
  });

  it('copies relative symlinks verbatim instead of absolutising them', async () => {
    const source = await makeStoreShapedScaffold('workspace-unit-verbatim');
    const copy = await copyScaffold(source, { label: 'verbatim' });

    for (const [link, target] of Object.entries(PNPM_LINKS)) {
      await expect(readlink(path.join(copy, link))).resolves.toBe(target);
    }
  });

  it('resolves every copied link inside the copy, never back into the source', async () => {
    const source = await makeStoreShapedScaffold('workspace-unit-isolation');
    const copy = await copyScaffold(source, { label: 'isolation' });

    // The discriminating assertion: with `fs.cp`'s default symlink handling
    // both of these realpath into `source`, and the copy silently executes the
    // shared scaffold's packages. Asserting only the link TEXT is not enough —
    // a link can be verbatim and still dangle.
    const expected = await realpath(path.join(copy, STORE_DEP));
    for (const link of Object.keys(PNPM_LINKS)) {
      await expect(
        realpath(path.join(copy, link)),
        `${link} must resolve inside the copy`,
      ).resolves.toBe(expected);
    }
  });

  it('keeps a project-ESCAPING relative link pointing at the same external target', async () => {
    // The property the depth invariant exists to preserve, and the one the
    // store-internal links above cannot show: a link whose target lies outside
    // the copied tree must still reach that target from the copy.
    const source = await makeStoreShapedScaffold('workspace-unit-escaping');
    const external = await addEscapingLink(
      source,
      path.join(path.dirname(path.dirname(source)), 'external-devkit', 'pkg'),
    );
    const copy = await copyScaffold(source, { label: 'escaping' });

    await expect(
      realpath(path.join(copy, ESCAPING_LINK)),
      'the escaping link must still resolve to the external target',
    ).resolves.toBe(external);
  });

  it('rejects a copy that would sit DEEPER than its source', async () => {
    // The damaging direction, and the realistic regression: `copyScaffold`
    // gaining one more path segment under `destParent`. The escaping links
    // then carry too few `..` to reach `/`, land mid-path, and dangle.
    // A source one level ABOVE the usual `<suiteRoot>/<mkdtemp>/<name>` makes
    // the copy relatively deeper by exactly that one segment.
    const shallowSource = await makeScenarioDir('workspace-unit-deeper');

    await expect(
      copyScaffold(shallowSource, { label: 'deeper' }),
    ).rejects.toThrow(/must equal the copy's depth/);
  });

  it('rejects a copy that would sit SHALLOWER than its source', async () => {
    // Harmless in practice (`..` clamps at `/`, so the links still resolve),
    // but equality is the invariant the construction guarantees, so a source
    // below the expected depth is a caller error too.
    const scenarioDir = await makeScenarioDir('workspace-unit-shallower');
    const nested = path.join(scenarioDir, 'acceptance-app', 'nested');
    await mkdir(nested, { recursive: true });

    await expect(copyScaffold(nested, { label: 'shallower' })).rejects.toThrow(
      /must equal the copy's depth/,
    );
  });

  it('leaves no orphan directory behind when the depth guard rejects', async () => {
    // The guard runs BEFORE `mkdtemp`, so a rejected copy must not have
    // created a temp dir — `withMutatedCopy`'s `finally` cannot reach one,
    // since the throw happens outside its `try`. It also runs before the tier
    // probe and before `.trash` is ever created, so nothing else may appear in
    // the suite root either.
    const shallowSource = await makeScenarioDir('workspace-unit-orphan');
    const before = await readdir(path.dirname(shallowSource));

    await expect(copyScaffold(shallowSource, { label: 'orphan' })).rejects.toThrow();

    await expect(readdir(path.dirname(shallowSource))).resolves.toEqual(before);
  });
});

describe('copy tier probe', () => {
  afterAll(async () => {
    await cleanupAll();
  });

  it('finds at least the tier-3 floor and agrees with the ladder head', async () => {
    // Tier 3 is `fs.cp` — always available, and the fallback every other tier
    // demotes to. A probe that cannot confirm it means the probe is broken, not
    // the host.
    expect(SUPPORTED_TIERS).toContain(3);
    // `resolveCopyTier` short-circuits at the first working tier while
    // `probeCopyTiers` checks all three; they share `attemptTier`, so a
    // disagreement means the ladder would run a tier the proof rows never see.
    await expect(resolveCopyTier()).resolves.toBe(BEST_TIER);
  });

  it('takes the tier globalSetup handed over instead of probing again', async () => {
    // `pool: 'forks'` starts one process per test FILE, so this handoff is the
    // whole reason the probe stays once per RUN. Handing over a tier this host
    // would NOT have chosen is what makes the row discriminating.
    const handedOver: CopyTier = BEST_TIER === 3 ? 1 : 3;
    await expect(
      withCopyEnv({ [COPY_TIER_PROBED_ENV]: String(handedOver) }, () =>
        resolveCopyTier(),
      ),
    ).resolves.toBe(handedOver);
    // …and the handover is not sticky: unset, the host's own probe is back.
    await expect(resolveCopyTier()).resolves.toBe(BEST_TIER);
  });
});

for (const tier of ALL_TIERS) describe.skipIf(!SUPPORTED_TIERS.includes(tier))(`copyScaffold — invariants under tier ${String(tier)}`, () => {
  let source: string;
  let copy: string;
  let external: string;
  let tierDelta = 0;
  let demotionDelta = 0;

  beforeAll(async () => {
    const built = await makeInvariantScaffold(`tier-${tier}`);
    source = built.projectDir;
    external = built.external;
    const before = copyStats();
    copy = await withCopyEnv(pin(tier), () =>
      copyScaffold(source, { label: `tier-${tier}` }),
    );
    const after = copyStats();
    tierDelta = after.byTier[tier] - before.byTier[tier];
    demotionDelta = after.demotions - before.demotions;
  });

  afterAll(async () => {
    await cleanupAll();
  });

  it('is produced by the pinned tier, with no demotion', () => {
    // Without this row every assertion below would pass on whatever tier the
    // ladder happened to select, and "proven per tier" would be a claim rather
    // than a fact.
    expect(tierDelta).toBe(1);
    expect(demotionDelta).toBe(0);
  });

  it('rejects a mis-depthed source before the tier runs (invariant 1)', async () => {
    const shallow = await makeScenarioDir(`tier-${tier}-depth`);
    await expect(
      withCopyEnv(pin(tier), () => copyScaffold(shallow, { label: 'depth' })),
    ).rejects.toThrow(/must equal the copy's depth/);
  });

  it('copies symlinks verbatim and resolves them inside the copy (invariant 2)', async () => {
    for (const [link, target] of Object.entries(PNPM_LINKS)) {
      await expect(readlink(path.join(copy, link))).resolves.toBe(target);
    }
    const expected = await realpath(path.join(copy, STORE_DEP));
    for (const link of Object.keys(PNPM_LINKS)) {
      await expect(
        realpath(path.join(copy, link)),
        `${link} must resolve inside the copy`,
      ).resolves.toBe(expected);
    }
  });

  it('keeps a project-ESCAPING relative link on target (invariant 2)', async () => {
    await expect(realpath(path.join(copy, ESCAPING_LINK))).resolves.toBe(external);
  });

  it('preserves exec bits on node_modules/.bin (invariant 3)', async () => {
    // `stat`, so this follows the link into the store and reads the SCRIPT's
    // mode. `lstat` here would read the link's own 0777 and assert nothing.
    const mode = (await stat(path.join(copy, BIN_EXEC))).mode;
    expect(mode & 0o111).not.toBe(0);
  });

  it('isolates writes in BOTH directions (invariant 4)', async () => {
    // Reflinked files are copy-on-write, not shared identity. `writeFile`
    // truncates in place, so a hard link — GNU `cp -a` implies
    // `--preserve=links` — would show up here as the source changing too.
    await writeFile(path.join(copy, 'src/mutable.txt'), 'copy\n');
    await expect(
      readFile(path.join(source, 'src/mutable.txt'), 'utf-8'),
    ).resolves.toBe('source\n');

    await writeFile(path.join(source, 'src/mutable.txt'), 'source-again\n');
    await expect(
      readFile(path.join(copy, 'src/mutable.txt'), 'utf-8'),
    ).resolves.toBe('copy\n');
  });

  it('preserves file mtime (invariant 5)', async () => {
    // Tiers 1 and 2 preserve it; tier 3 only does because `copyScaffold` passes
    // `preserveTimestamps: true`. Without agreement, eslint's `metadata` cache
    // strategy, `make`, and `readNewestPageWeightReport` — which SELECTS BY
    // mtime — run under two different semantics depending on the host.
    const copied = await stat(path.join(copy, 'src/dated.txt'));
    expect(Math.abs(copied.mtimeMs - OLD_MTIME.getTime())).toBeLessThan(2000);
  });

  it('creates nothing outside the single suite root (invariant 6)', () => {
    // `<suiteRoot>/<mkdtemp>/<projectName>` for both, so one `rm` prunes a
    // crashed run completely.
    const suiteRoot = path.dirname(path.dirname(source));
    expect(path.dirname(path.dirname(copy))).toBe(suiteRoot);
  });
});

describe('copyScaffold — tier ladder', () => {
  afterAll(async () => {
    await cleanupAll();
  });

  it('demotes onto a POPULATED destination without nesting into it', async () => {
    const built = await makeInvariantScaffold('demote');
    const before = copyStats();

    if (SUPPORTED_TIERS.length < 2) {
      // Only the floor is available here, so an injected failure at it has
      // nowhere to demote to — the ladder must say so rather than return a
      // half-copy. Asserted rather than skipped: a silent hole is the vacuous
      // pass this suite exists to catch.
      await expect(
        withCopyEnv({ [COPY_TIER_FAIL_ENV]: '3', [COPY_TIER_ENV]: undefined }, () =>
          copyScaffold(built.projectDir, { label: 'demote' }),
        ),
      ).rejects.toThrow(/every tier in the ladder \[3\] failed/);
      return;
    }

    const copy = await withCopyEnv(
      { [COPY_TIER_FAIL_ENV]: String(BEST_TIER), [COPY_TIER_ENV]: undefined },
      () => copyScaffold(built.projectDir, { label: 'demote' }),
    );
    const after = copyStats();

    expect(after.demotions - before.demotions).toBe(1);
    expect(after.lastDemotion?.from).toBe(BEST_TIER);
    expect(after.lastDemotion?.to).toBe(SUPPORTED_TIERS[1]);
    // The injected failure is raised AFTER the mechanism ran, so the abandoned
    // destination was populated. That is what makes this a NESTING proof: `cp`
    // into an existing destination creates `DEST/basename(SRC)` and exits 0,
    // and `fs.cp` merges — neither errors, and `assertCopyableDepth` cannot
    // catch it because it validates the SOURCE depth.
    expect(after.lastDemotion?.destEntriesAtFailure).toBeGreaterThan(0);
    await expect(
      lstat(path.join(copy, path.basename(built.projectDir))),
      'the copy must not contain a nested copy of itself',
    ).rejects.toThrow();
    // …and it is a real copy, not the debris of the failed tier.
    await expect(readlink(path.join(copy, ESCAPING_LINK))).resolves.toContain('..');
    await expect(readdir(copy)).resolves.toEqual(
      (await readdir(built.projectDir)).sort(),
    );
  });

  it('documents the hazard: `cp` NESTS into an existing destination and exits 0', async () => {
    // A characterization test of the platform, not of our code: the whole
    // destination-deletion rule rests on this being true. If a future `cp`
    // stopped nesting, this row is what says the comment has gone stale.
    const scratch = await makeScenarioDir('nesting-hazard');
    const src = path.join(scratch, 'src');
    const dest = path.join(scratch, 'dest');
    await mkdir(src, { recursive: true });
    await writeFile(path.join(src, 'file.txt'), 'x\n');

    await run('cp', ['-R', src, dest]);
    await expect(readdir(dest)).resolves.toEqual(['file.txt']);

    await run('cp', ['-R', src, dest]);
    await expect(
      lstat(path.join(dest, 'src')).then((s) => s.isDirectory()),
      '`cp` into a populated destination nests instead of failing',
    ).resolves.toBe(true);
  });

  it('treats a pinned tier as STRICT: it fails hard instead of demoting', async () => {
    // `fs.cp` REFUSES a tree containing a FIFO while `clonefile(2)` and `cp`
    // copy it — a property of the TREE, not of the tier. Pinned to the floor
    // that is a hard error; it must not read as "tier 3 is broken", and it must
    // not quietly demote, or a pinned run would go green having exercised a
    // different mechanism.
    const scenarioDir = await makeScenarioDir('strict-pin');
    const projectDir = projectDirFor(scenarioDir, 'app');
    await mkdir(path.join(projectDir, 'nested'), { recursive: true });
    await writeFile(path.join(projectDir, 'keep.txt'), 'x\n');
    await run('mkfifo', [path.join(projectDir, 'nested', 'pipe')]);

    const before = copyStats();
    const failure = await withCopyEnv(pin(3), () =>
      copyScaffold(projectDir, { label: 'strict' }).then(
        () => undefined,
        (err: unknown) => err as Error,
      ),
    );
    expect(failure?.message).toBeDefined();
    // The message names the PIN and the tier that RAN — step 2.8 reads this
    // line to tell a flake from a regression.
    expect(failure?.message).toMatch(/GCO_COPY_TIER=3 pinned; tier 3 ran and failed/);
    // …and it carries the tree-not-tier note, so a FIFO in the source is not
    // filed as "tier 3 is broken".
    expect(failure?.message).toMatch(/property of the SOURCE TREE, not of tier 3/);
    expect(copyStats().demotions - before.demotions).toBe(0);

    if (BEST_TIER !== 3) {
      // The same tree copies cleanly with the ladder active, which is what
      // makes the failure above a property of tier 3's mechanism rather than of
      // the source.
      const copy = await copyScaffold(projectDir, { label: 'strict-ladder' });
      await expect(readdir(copy)).resolves.toEqual(['keep.txt', 'nested']);
    }
  });

  it('never accepts a tier-2 copy `cp` warned about — the NESTED socket', async () => {
    // The hole verification structurally cannot see: `cp -ac` skips a unix
    // socket at any depth, says so on stderr and exits 0, and `verifyCopy`
    // compares TOP-LEVEL names only. Tier 2 therefore has to refuse on stderr.
    // Short names keep the socket path under the 104-byte `sun_path` limit.
    const scenarioDir = await makeScenarioDir('sk');
    const projectDir = projectDirFor(scenarioDir, 'a');
    await mkdir(path.join(projectDir, 'n'), { recursive: true });
    await writeFile(path.join(projectDir, 'keep.txt'), 'x\n');
    const server = createServer();
    await new Promise<void>((resolve) => {
      server.listen(path.join(projectDir, 'n', 'd.sock'), () => {
        resolve();
      });
    });

    try {
      const before = copyStats();
      const outcome = await withCopyEnv(pin(2), () =>
        copyScaffold(projectDir, { label: 'sk' }).then(
          (copy) => ({ copy }),
          (err: unknown) => ({ err: err as Error }),
        ),
      );

      if (!SUPPORTED_TIERS.includes(2)) {
        // No tier 2 on this host, so the pin fails for the ordinary reason —
        // still a hard error rather than a demotion. Guarded the same way as
        // the tier-1 stderr row below, so an odd host cannot produce a false
        // red from either.
        expect('err' in outcome && outcome.err.message).toMatch(/tier 2 .* failed/);
      } else if ('err' in outcome) {
        // darwin: `cp -ac` dropped the socket and warned. The attempt is
        // refused rather than returning a tree missing `n/d.sock`.
        expect(outcome.err.message).toMatch(/is a socket \(not copied\)/);
        expect(copyStats().demotions - before.demotions).toBe(0);
      } else {
        // A platform whose `cp` copies sockets (GNU `cp -R` does) has nothing
        // to warn about — but then the copy must be COMPLETE. Either way the
        // tree is never short, which is the property under test.
        await expect(readdir(path.join(outcome.copy, 'n'))).resolves.toEqual([
          'd.sock',
        ]);
      }
    } finally {
      server.close();
    }
  });

  it('names the PIN and the tier that RAN when they differ', async () => {
    // The strict-pin row above pins tier 3, where `pinned === tier` and the
    // message is character-identical whether or not it distinguishes them. A
    // FILTERED copy is the one shape that separates the two: `ladderFor` forces
    // tier 3 whatever the pin says. Step 2.8 reads exactly this line to decide
    // whether a failure is a flake or a regression, so it is asserted.
    const scenarioDir = await makeScenarioDir('pin-ran');
    const projectDir = projectDirFor(scenarioDir, 'a');
    await mkdir(path.join(projectDir, 'n'), { recursive: true });
    await writeFile(path.join(projectDir, 'keep.txt'), 'x\n');
    // A FIFO makes tier 3 — the only tier a filtered copy can use — throw.
    await run('mkfifo', [path.join(projectDir, 'n', 'pipe')]);

    const failure = await withCopyEnv(pin(1), () =>
      copyScaffold(projectDir, {
        label: 'pin-ran',
        excludeNodeModules: true,
      }).then(
        () => undefined,
        (err: unknown) => err as Error,
      ),
    );

    expect(failure?.message).toMatch(
      /GCO_COPY_TIER=1 pinned; tier 3 ran and failed \(the pin does not apply to this copy\)/,
    );
  });

  it('never accepts a tier-1 copy that wrote to stderr', async () => {
    // The symmetric rule to tier 2's nested-socket case, and the reason it
    // exists: chatter on stderr means the FFI path is not the one this tier was
    // verified against, so the clone is not trusted even though it exited 0.
    // `PYTHONVERBOSE=1` is a faithful stand-in — an ordinary developer
    // environment variable that makes `python3` write ~17 kB to stderr while
    // succeeding and producing a correct destination.
    const built = await makeInvariantScaffold('t1-stderr');
    const before = copyStats();
    const failure = await withCopyEnv({ ...pin(1), PYTHONVERBOSE: '1' }, () =>
      copyScaffold(built.projectDir, { label: 't1-stderr' }).then(
        () => undefined,
        (err: unknown) => err as Error,
      ),
    );

    expect(failure?.message).toBeDefined();
    if (SUPPORTED_TIERS.includes(1)) {
      // The discriminating form: exit 0, but refused anyway.
      expect(failure?.message).toMatch(/tier 1 .*exit 0 but wrote to stderr/s);
    } else {
      // No tier 1 on this host, so the pin fails for the ordinary reason —
      // still a hard error rather than a demotion.
      expect(failure?.message).toMatch(/tier 1 .* failed/);
    }
    expect(copyStats().demotions - before.demotions).toBe(0);
  });

  it('rejects pinning and fault injection together', async () => {
    const built = await makeInvariantScaffold('both-envs');
    await expect(
      withCopyEnv({ [COPY_TIER_ENV]: '3', [COPY_TIER_FAIL_ENV]: '3' }, () =>
        copyScaffold(built.projectDir, { label: 'both' }),
      ),
    ).rejects.toThrow(/never combined/);
  });

  it('rejects a tier value that is not 1, 2 or 3', async () => {
    const built = await makeInvariantScaffold('bad-tier');
    await expect(
      withCopyEnv({ [COPY_TIER_ENV]: '4', [COPY_TIER_FAIL_ENV]: undefined }, () =>
        copyScaffold(built.projectDir, { label: 'bad' }),
      ),
    ).rejects.toThrow(/is not a copy tier/);
  });
});

describe('copyScaffold — filtered copy', () => {
  afterAll(async () => {
    await cleanupAll();
  });

  it('drops node_modules and stays on tier 3 even when a faster tier is available', async () => {
    // `excludeNodeModules` is an `fs.cp` `filter` callback and neither
    // `clonefile(2)` nor shell `cp` has an equivalent. It is live at four T3
    // sites and had NO default-suite coverage before this row.
    const built = await makeInvariantScaffold('filtered');
    const before = copyStats();

    const copy = await copyScaffold(built.projectDir, {
      label: 'filtered',
      excludeNodeModules: true,
    });
    const after = copyStats();

    expect(after.byTier[3] - before.byTier[3]).toBe(1);
    expect(after.byTier[1] - before.byTier[1]).toBe(0);
    expect(after.byTier[2] - before.byTier[2]).toBe(0);
    // Choosing tier 3 for a filter is structural, not a failure.
    expect(after.demotions - before.demotions).toBe(0);
    await expect(lstat(path.join(copy, 'node_modules'))).rejects.toThrow();
    await expect(readFile(path.join(copy, 'src/dated.txt'), 'utf-8')).resolves.toBe(
      'v1\n',
    );
  });

  it('still lands on tier 3 under a pin to a faster tier', async () => {
    const built = await makeInvariantScaffold('filtered-pinned');
    const before = copyStats();

    await withCopyEnv(pin(1), () =>
      copyScaffold(built.projectDir, {
        label: 'filtered-pinned',
        excludeNodeModules: true,
      }),
    );
    const after = copyStats();

    expect(after.byTier[3] - before.byTier[3]).toBe(1);
    expect(after.byTier[1] - before.byTier[1]).toBe(0);
  });
});

describe('withMutatedCopy — teardown', () => {
  afterAll(async () => {
    await cleanupAll();
  });

  it('does not create .trash until something is discarded', async () => {
    // The guard behind "leaves no orphan directory behind when the depth guard
    // rejects", which snapshots `readdir(suiteRoot)`: `.trash` is created
    // LAZILY inside the teardown path, never eagerly in `ensureSuiteRoot`.
    await cleanupAll();
    const dir = await makeScenarioDir('no-trash');
    await expect(readdir(path.dirname(dir))).resolves.not.toContain('.trash');
  });

  it('renames the copy out of the working set and returns the body value', async () => {
    const built = await makeInvariantScaffold('teardown');
    const before = copyStats();
    let parent = '';

    const value = await withMutatedCopy(
      built.projectDir,
      async (copy) => {
        parent = path.dirname(copy);
        await expect(lstat(copy)).resolves.toBeDefined();
        return 'body-value';
      },
      { label: 'teardown' },
    );

    expect(value).toBe('body-value');
    expect(copyStats().trashed - before.trashed).toBe(1);
    await expect(lstat(parent)).rejects.toThrow();
    // The trash lives UNDER the suite root, so "a crashed run leaves exactly
    // one prunable directory" survives the rename-then-reap teardown.
    await expect(readdir(path.dirname(parent))).resolves.toContain('.trash');
  });

  it("propagates the body's exception instead of masking it in the finally", async () => {
    const built = await makeInvariantScaffold('teardown-throw');
    let parent = '';

    await expect(
      withMutatedCopy(built.projectDir, (copy) => {
        parent = path.dirname(copy);
        return Promise.reject(new Error('the real failure'));
      }),
    ).rejects.toThrow('the real failure');

    await expect(lstat(parent)).rejects.toThrow();
  });

  it('finishes every queued reap before cleanupAll touches the tracked set', async () => {
    // Asserting `pendingReaps === 0` after a NORMAL `cleanupAll` proves
    // nothing: `cleanupAll` ends with an awaited `rm(suiteRoot)` that both
    // gives the reapers time and deletes `.trash` itself, so the counter reads
    // 0 with or without the drain. The reachable failure is the other one — the
    // tracked-directory loop THROWS, and `cleanupAll` never reaches
    // `rm(suiteRoot)` at all.
    //
    // The wedge must be STRUCTURAL, not permission-based. `chmod 0o500` on a
    // directory stops nobody at uid 0 — which is what CI runs as — so there the
    // loop deleted the fixture, `cleanupAll` resolved, and the row failed in its
    // own `finally` with `ENOENT` on the restoring `chmod`. It measured the
    // guarantee on a developer's machine and nowhere else. A path whose PARENT is
    // a regular file raises `ENOTDIR` instead: no uid can read through a file, and
    // `rm`'s `force` swallows only `ENOENT` while its `maxRetries` covers only the
    // busy/non-empty family, so the throw is immediate and untimed.
    //
    // The wedge must also be FIRST in the tracked Set, so the loop raises on it
    // within a single syscall of `cleanupAll` being entered and leaves no
    // incidental `await` for the reaps to progress under. Earlier rows in this
    // file leave their own scenario dirs tracked ahead of it — each an awaited
    // `rm` — and that alone is enough time for the reaps to finish and the row
    // to pass against a `cleanupAll` with no drain at all. Own the set: the seed
    // exists only to name the suite root, and is untracked again before the wedge
    // goes in. The wedge sits beside the scenario dirs rather than inside one, so
    // no earlier tracked entry can delete it out from under the loop and turn the
    // `ENOTDIR` into a `force`-swallowed `ENOENT`.
    await cleanupAll();
    const seed = await makeScenarioDir('drain-seed');
    const suiteRoot = path.dirname(seed);
    await cleanupDir(seed);

    const blocker = path.join(suiteRoot, 'drain-stuck-blocker');
    const unremovable = path.join(blocker, 'child');

    // Everything from here runs inside the `try`. A wedge installed before it would
    // survive a throw in the arrangement below — and a wedge left in `tracked` makes
    // EVERY later `cleanupAll` in this process reject before `tracked.clear()`, turning
    // one failed row into a poisoned teardown for the whole file.
    try {
      await writeFile(blocker, 'x');
      trackForCleanup(unremovable);

      // Bulky, so a reap takes ~100 ms against a ~50 ms clone — without that the
      // reaps finish in the gap between copies and the row measures nothing.
      const source = await makeBulkyScaffold('drain');
      const before = copyStats();
      for (let i = 0; i < 4; i++) {
        await withMutatedCopy(source, () => Promise.resolve(undefined), {
          label: `drain-${i}`,
        });
      }

      // The precondition that makes the row meaningful. If the fixture ever
      // gets fast enough that the reaps are already done here, this fails
      // loudly instead of the row passing vacuously.
      expect(copyStats().pendingReaps).toBeGreaterThan(0);

      await expect(cleanupAll()).rejects.toThrow();

      const after = copyStats();
      expect(after.pendingReaps).toBe(0);
      expect(after.reaped - before.reaped).toBe(after.trashed - before.trashed);
    } finally {
      // Removing the file makes the wedged path `ENOENT`, which `force` swallows,
      // so the second `cleanupAll` can reach `tracked.clear()` and the suite root.
      await rm(blocker, { force: true });
      await cleanupAll();
    }
  });
});

describe('the per-copy verification set', () => {
  afterAll(async () => {
    await cleanupAll();
  });

  it('collects both symlink samples and an executable from a node_modules tree', async () => {
    // Mutation-guard for the collectors themselves: an empty sample set makes
    // `verifyCopy` collapse to a top-level name compare while still reporting
    // success, so "it returned samples" has to be asserted, not assumed.
    const built = await makeInvariantScaffold('samples');
    const samples = await collectCopySamples(built.projectDir, false);

    expect(samples.symlinks).toHaveLength(2);
    expect(samples.symlinks.map((s) => s.rel)).toEqual([
      'node_modules/.pnpm/consumer@1.0.0/node_modules/dep',
      ESCAPING_LINK,
    ]);
    for (const sample of samples.symlinks) expect(sample.text).toContain('..');
    // The resolving, genuinely-executable entry — NOT the `.bin` link whose
    // target has no exec bits, which sorts first and is what an `lstat`-based
    // sampler picks.
    expect(samples.executable).toBe(BIN_EXEC);
    expect(samples.topLevel).toContain('node_modules');
  });

  it('collects nothing under node_modules for a filtered copy', async () => {
    const built = await makeInvariantScaffold('samples-filtered');
    const samples = await collectCopySamples(built.projectDir, true);

    expect(samples.symlinks).toEqual([]);
    expect(samples.executable).toBeUndefined();
    expect(samples.topLevel).not.toContain('node_modules');
  });

  it.each([
    ['node_modules/.pnpm', 'a node_modules/.pnpm-internal symlink'],
    ['node_modules/@galanov-and-co', 'a symlink under node_modules/@galanov-and-co'],
    ['node_modules/.bin', 'an executable node_modules/.bin entry'],
  ])('refuses to collect when %s exists but yields no sample', async (dir, expected) => {
    // Each sample is mandatory whenever the location it is drawn from exists.
    // A sampler that stops matching after a layout change must fail HERE, not
    // silently un-guard verification — this is the recurrence-proofing for a
    // real miss found during implementation, where `sampleDevkitLink` returned
    // `undefined` against a real pnpm store.
    const scenarioDir = await makeScenarioDir(`no-sample-${path.basename(dir)}`);
    const projectDir = path.join(scenarioDir, 'acceptance-app');
    // A symlink elsewhere, so the generic "at least one symlink" rule is
    // satisfied and the row isolates the per-location requirement.
    await mkdir(path.join(projectDir, 'node_modules', 'other'), { recursive: true });
    await symlink('../other', path.join(projectDir, 'node_modules', 'alias'));
    await mkdir(path.join(projectDir, dir), { recursive: true });

    await expect(collectCopySamples(projectDir, false)).rejects.toThrow(expected);
  });

  it('refuses to collect when a node_modules tree yields no symlink at all', async () => {
    const scenarioDir = await makeScenarioDir('no-sample-any');
    const projectDir = path.join(scenarioDir, 'acceptance-app');
    await mkdir(path.join(projectDir, 'node_modules', 'plain'), { recursive: true });

    await expect(collectCopySamples(projectDir, false)).rejects.toThrow(
      /any symlink under node_modules/,
    );
  });

  it('is reached by copyScaffold, not merely defined (collect)', async () => {
    // End-to-end: the refusal above has to abort a real copy, or the whole
    // requirement is a function nobody calls.
    const scenarioDir = await makeScenarioDir('no-sample-e2e');
    const projectDir = path.join(scenarioDir, 'acceptance-app');
    await mkdir(path.join(projectDir, 'node_modules', 'plain'), { recursive: true });

    await expect(copyScaffold(projectDir, { label: 'no-sample' })).rejects.toThrow(
      /verification set could not be collected/,
    );
  });

  describe('verifyCopy rejects a broken copy', () => {
    /** A source plus a faithful copy of it, ready to be damaged. */
    async function pair(
      slug: string,
    ): Promise<{ samples: CopySamples; copy: string }> {
      const built = await makeInvariantScaffold(slug);
      const samples = await collectCopySamples(built.projectDir, false);
      const copy = await copyScaffold(built.projectDir, { label: slug });
      return { samples, copy };
    }

    it('accepts the copy it was handed', async () => {
      // The control. Without it, every row below would pass against a
      // `verifyCopy` that simply always threw.
      const { samples, copy } = await pair('verify-control');
      await expect(verifyCopy(copy, samples)).resolves.toBeUndefined();
    });

    it('rejects a destination that does not exist', async () => {
      const { samples, copy } = await pair('verify-missing');
      await rm(copy, { recursive: true, force: true });
      await expect(verifyCopy(copy, samples)).rejects.toThrow(
        /produced no readable destination/,
      );
    });

    it('rejects an EXTRA top-level entry — the nesting shape', async () => {
      const { samples, copy } = await pair('verify-nested');
      // What `cp` leaves behind when it nests into a populated destination.
      await mkdir(path.join(copy, 'acceptance-app'), { recursive: true });
      await expect(verifyCopy(copy, samples)).rejects.toThrow(
        /extra: acceptance-app/,
      );
    });

    it('rejects a MISSING top-level entry — the silently-skipped shape', async () => {
      // `cp -ac` exits 0 while skipping a unix socket, so a tier can report
      // success on an incomplete tree. This is what catches it.
      const { samples, copy } = await pair('verify-dropped');
      await rm(path.join(copy, 'src'), { recursive: true, force: true });
      await expect(verifyCopy(copy, samples)).rejects.toThrow(/missing: src/);
    });

    it('rejects an ABSOLUTISED symlink', async () => {
      // Exactly what `fs.cp` does without `verbatimSymlinks`, and the direct
      // cause of the split-React failure.
      const { samples, copy } = await pair('verify-absolutised');
      const link = path.join(copy, ESCAPING_LINK);
      const target = await realpath(link);
      await rm(link);
      await symlink(target, link);
      await expect(verifyCopy(copy, samples)).rejects.toThrow(/link text changed/);
    });

    it('rejects a symlink RESOLVED into a real directory', async () => {
      const { samples, copy } = await pair('verify-resolved');
      const link = path.join(copy, ESCAPING_LINK);
      await rm(link);
      await mkdir(link, { recursive: true });
      await expect(verifyCopy(copy, samples)).rejects.toThrow(/is not a symlink/);
    });

    it('rejects an exec bit stripped from the link TARGET', async () => {
      // Where a real regression lands: the `.bin` link is untouched, the script
      // it points at loses its exec bit. `lstat` on the link still reads 0777
      // and sees nothing wrong.
      const { samples, copy } = await pair('verify-execbit');
      await chmod(path.join(copy, BIN_EXEC_FILE), 0o644);
      await expect(verifyCopy(copy, samples)).rejects.toThrow(/lost its exec bits/);
    });

    it('rejects a .bin link left DANGLING in the copy', async () => {
      // The link survives, its target does not — which is exactly what a copy
      // that resolved links against the SOURCE produces. This is the "the link
      // still resolves inside the copy" half of the contract, and only a
      // following `stat` can see it: `lstat` succeeds on a dangling link.
      const { samples, copy } = await pair('verify-execgone');
      await rm(path.join(copy, BIN_EXEC_FILE));
      await expect(verifyCopy(copy, samples)).rejects.toThrow(
        /does not resolve in the copy/,
      );
    });

    it('is reached by copyScaffold, not merely defined (verify)', async () => {
      // End-to-end, using the one production path that makes a mechanism exit
      // successfully having written nothing: `fs.cp`'s `filter` is consulted
      // for the ROOT too, so a project directory literally named
      // `node_modules` is skipped in full — `fs.cp` RESOLVES and no destination
      // exists. Only `verifyCopy` stands between that and a returned path
      // pointing at nothing.
      const scenarioDir = await makeScenarioDir('verify-e2e');
      const projectDir = projectDirFor(scenarioDir, 'node_modules');
      await mkdir(projectDir, { recursive: true });
      await writeFile(path.join(projectDir, 'a.txt'), 'x\n');

      await expect(
        copyScaffold(projectDir, { label: 'verify-e2e', excludeNodeModules: true }),
      ).rejects.toThrow(/produced no readable destination/);
    });
  });
});
