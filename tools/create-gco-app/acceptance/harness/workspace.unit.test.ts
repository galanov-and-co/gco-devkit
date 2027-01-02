/**
 * Unit coverage for `copyScaffold`'s copy contract — the symlink half, and the
 * copy ladder that produces the copy.
 *
 * A negative copy is only isolated if its `node_modules` still resolves inside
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
 * METHOD: a method that quietly followed a symlink, dropped an exec bit or reset an
 * mtime would otherwise only surface on the subset of hosts that select it.
 * The method set is PROBED rather than assumed — a host without APFS has no
 * the `clonefile` method to prove, and asserting one would red the suite on a method it
 * structurally lacks.
 *
 * These tests are deliberately not acceptance tests: the invariants are a
 * handful of flags on a handful of calls, and they must be guarded by something
 * that runs in seconds on every `pnpm test`, not by a 20-minute run row.
 */

import { execFile } from 'node:child_process';
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  readlink,
  realpath,
  rename,
  rm,
  stat,
  symlink,
  utimes,
  writeFile,
} from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  cleanupAll,
  cleanupDir,
  collectCopySamples,
  copyScaffold,
  copyStats,
  COPY_METHOD_ENV,
  COPY_METHOD_FAIL_ENV,
  COPY_METHOD_PROBED_ENV,
  makeScenarioDir,
  probeCopyMethods,
  projectDirFor,
  reflinkCpArgs,
  resolveCopyMethod,
  trackForCleanup,
  verifyCopy,
  withMutatedCopy,
  type CopyHost,
  type CopySamples,
  type CopyMethod,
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
 * The methods this host can actually run, probed once at collection time. Every
 * method's rows are registered, and a method this host lacks is a visible skip, so
 * a Docker-less/HFS+/linux host proves the methods it has instead of failing on
 * one it cannot reach, and lists the same tests as any other host.
 */
const SUPPORTED_METHODS: CopyMethod[] = await probeCopyMethods();

/** Every copy method, whatever this host supports. */
const ALL_METHODS: readonly CopyMethod[] = ['clonefile', 'reflink', 'copy'];

/** The method the ladder picks here — the head of `SUPPORTED_METHODS`. */
const BEST_METHOD: CopyMethod = SUPPORTED_METHODS[0] ?? 'copy';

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

/** Pin one method, with fault injection explicitly off (they never combine). */
function pin(method: CopyMethod): Record<string, string | undefined> {
  return { [COPY_METHOD_ENV]: String(method), [COPY_METHOD_FAIL_ENV]: undefined };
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
    // since the throw happens outside its `try`. It also runs before the method
    // probe and before `.trash` is ever created, so nothing else may appear in
    // the suite root either.
    const shallowSource = await makeScenarioDir('workspace-unit-orphan');
    const before = await readdir(path.dirname(shallowSource));

    await expect(copyScaffold(shallowSource, { label: 'orphan' })).rejects.toThrow();

    await expect(readdir(path.dirname(shallowSource))).resolves.toEqual(before);
  });
});

describe('copy method probe', () => {
  afterAll(async () => {
    await cleanupAll();
  });

  it('finds at least the copy floor and agrees with the ladder head', async () => {
    // The `copy` method is `fs.cp` — always available, and the fallback every other method
    // demotes to. A probe that cannot confirm it means the probe is broken, not
    // the host.
    expect(SUPPORTED_METHODS).toContain('copy');
    // `resolveCopyMethod` short-circuits at the first working method while
    // `probeCopyMethods` checks all three; they share `attemptMethod`, so a
    // disagreement means the ladder would run a method the proof rows never see.
    await expect(resolveCopyMethod()).resolves.toBe(BEST_METHOD);
  });

  it('takes the method globalSetup handed over instead of probing again', async () => {
    // `pool: 'forks'` starts one process per test FILE, so this handoff is the
    // whole reason the probe stays once per RUN. Handing over a method this host
    // would NOT have chosen is what makes the row discriminating.
    const handedOver: CopyMethod = BEST_METHOD === 'copy' ? 'clonefile' : 'copy';
    await expect(
      withCopyEnv({ [COPY_METHOD_PROBED_ENV]: String(handedOver) }, () =>
        resolveCopyMethod(),
      ),
    ).resolves.toBe(handedOver);
    // …and the handover is not sticky: unset, the host's own probe is back.
    await expect(resolveCopyMethod()).resolves.toBe(BEST_METHOD);
  });
});

/**
 * A GNU `cp` stand-in for a linux filesystem: it logs its arguments beside itself,
 * refuses `--reflink=always` with GNU's own message where the filesystem cannot
 * clone, and otherwise copies with the host's `cp -R`, which keeps symlinks as
 * symlinks on both GNU and BSD. `--reflink=auto` on ext4 succeeds, as GNU's does:
 * that byte copy is what made the probe select the `reflink` method on the CI fleet.
 */
async function fakeLinuxCp(clones: boolean): Promise<{ host: CopyHost; args: () => Promise<string> }> {
  const dir = await makeScenarioDir(clones ? 'cp-clones' : 'cp-ext4');
  const cp = path.join(dir, 'cp');
  await writeFile(
    cp,
    [
      '#!/bin/sh',
      'printf \'%s\\n\' "$*" >> "$0.args"',
      // GNU's words; the harness fails the method on any stderr or a non-zero exit.
      ...(clones
        ? []
        : [
            'case " $* " in *" --reflink=always "*)',
            '  echo "cp: failed to clone: Operation not supported" >&2; exit 1 ;;',
            'esac',
          ]),
      'eval "src=\\${$(($# - 1))}"',
      'eval "dest=\\${$#}"',
      'exec cp -R "$src" "$dest"',
      '',
    ].join('\n'),
  );
  await chmod(cp, 0o755);
  return {
    host: { platform: 'linux', cp },
    args: () => readFile(`${cp}.args`, 'utf-8').catch(() => ''),
  };
}

describe('copy method probe — the reflink method only where cp clones', () => {
  afterAll(async () => {
    await cleanupAll();
  });

  it('drops the reflink method where `cp --reflink=always` cannot clone (ext4), leaving the copy method', async () => {
    const ext4 = await fakeLinuxCp(false);
    const methods = await probeCopyMethods(ext4.host);
    expect(methods).not.toContain('reflink');
    expect(methods).toContain('copy');
    // The probe reached the stand-in and asked it to clone: without this the row
    // would pass on a probe that never ran `cp` at all.
    expect(await ext4.args()).toContain('--reflink=always');
  });

  it('keeps the reflink method where `cp --reflink=always` clones (btrfs, XFS)', async () => {
    const clones = await fakeLinuxCp(true);
    const methods = await probeCopyMethods(clones.host);
    const args = await clones.args();
    expect(args).toContain('--reflink=always');
    expect(args).not.toContain('--reflink=auto');
    expect(methods).toContain('reflink');
  });

  it('asks linux for a clone and leaves darwin on `cp -ac`', () => {
    expect(reflinkCpArgs('linux', 'src', 'dest')).toEqual([
      '--reflink=always',
      '-R',
      '-d',
      '--preserve=mode,timestamps',
      'src',
      'dest',
    ]);
    expect(reflinkCpArgs('darwin', 'src', 'dest')).toEqual(['-ac', 'src', 'dest']);
  });
});

for (const method of ALL_METHODS) describe.skipIf(!SUPPORTED_METHODS.includes(method))(`copyScaffold — invariants under method ${String(method)}`, () => {
  let source: string;
  let copy: string;
  let external: string;
  let methodDelta = 0;
  let demotionDelta = 0;

  beforeAll(async () => {
    const built = await makeInvariantScaffold(`method-${method}`);
    source = built.projectDir;
    external = built.external;
    const before = copyStats();
    copy = await withCopyEnv(pin(method), () =>
      copyScaffold(source, { label: `method-${method}` }),
    );
    const after = copyStats();
    methodDelta = after.byMethod[method] - before.byMethod[method];
    demotionDelta = after.demotions - before.demotions;
  });

  afterAll(async () => {
    await cleanupAll();
  });

  it('is produced by the pinned method, with no demotion', () => {
    // Without this row every assertion below would pass on whatever method the
    // ladder happened to select, and "proven per method" would be a claim rather
    // than a fact.
    expect(methodDelta).toBe(1);
    expect(demotionDelta).toBe(0);
  });

  it('rejects a mis-depthed source before the method runs (invariant 1)', async () => {
    const shallow = await makeScenarioDir(`method-${method}-depth`);
    await expect(
      withCopyEnv(pin(method), () => copyScaffold(shallow, { label: 'depth' })),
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
    // the clonefile and reflink methods preserve it; the `copy` method only does because `copyScaffold` passes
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

describe('copyScaffold — copy ladder', () => {
  afterAll(async () => {
    await cleanupAll();
  });

  it('demotes onto a POPULATED destination without nesting into it', async () => {
    const built = await makeInvariantScaffold('demote');
    const before = copyStats();

    if (SUPPORTED_METHODS.length < 2) {
      // Only the floor is available here, so an injected failure at it has
      // nowhere to demote to — the ladder must say so rather than return a
      // half-copy. Asserted rather than skipped: a silent hole is the vacuous
      // pass this suite exists to catch.
      await expect(
        withCopyEnv({ [COPY_METHOD_FAIL_ENV]: 'copy', [COPY_METHOD_ENV]: undefined }, () =>
          copyScaffold(built.projectDir, { label: 'demote' }),
        ),
      ).rejects.toThrow(/every method in the ladder \[copy\] failed/);
      return;
    }

    const copy = await withCopyEnv(
      { [COPY_METHOD_FAIL_ENV]: String(BEST_METHOD), [COPY_METHOD_ENV]: undefined },
      () => copyScaffold(built.projectDir, { label: 'demote' }),
    );
    const after = copyStats();

    expect(after.demotions - before.demotions).toBe(1);
    expect(after.lastDemotion?.from).toBe(BEST_METHOD);
    expect(after.lastDemotion?.to).toBe(SUPPORTED_METHODS[1]);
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
    // …and it is a real copy, not the debris of the failed method.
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

  it('treats a pinned method as STRICT: it fails hard instead of demoting', async () => {
    // `fs.cp` REFUSES a tree containing a FIFO while `clonefile(2)` and `cp`
    // copy it — a property of the TREE, not of the method. Pinned to the floor
    // that is a hard error; it must not read as "the `copy` method is broken", and it must
    // not quietly demote, or a pinned run would go green having exercised a
    // different mechanism.
    const scenarioDir = await makeScenarioDir('strict-pin');
    const projectDir = projectDirFor(scenarioDir, 'app');
    await mkdir(path.join(projectDir, 'nested'), { recursive: true });
    await writeFile(path.join(projectDir, 'keep.txt'), 'x\n');
    await run('mkfifo', [path.join(projectDir, 'nested', 'pipe')]);

    const before = copyStats();
    const failure = await withCopyEnv(pin('copy'), () =>
      copyScaffold(projectDir, { label: 'strict' }).then(
        () => undefined,
        (err: unknown) => err as Error,
      ),
    );
    expect(failure?.message).toBeDefined();
    // The message names the PIN and the method that RAN — a reader of the
    // log uses this line to tell a flake from a regression.
    expect(failure?.message).toMatch(/GCO_COPY_METHOD=copy pinned; method copy ran and failed/);
    // …and it carries the tree-not-method note, so a FIFO in the source is not
    // filed as "the `copy` method is broken".
    expect(failure?.message).toMatch(/property of the SOURCE TREE, not of method copy/);
    expect(copyStats().demotions - before.demotions).toBe(0);

    if (BEST_METHOD !== 'copy') {
      // The same tree copies cleanly with the ladder active, which is what
      // makes the failure above a property of the `copy` method's mechanism rather than of
      // the source.
      const copy = await copyScaffold(projectDir, { label: 'strict-ladder' });
      await expect(readdir(copy)).resolves.toEqual(['keep.txt', 'nested']);
    }
  });

  it('never accepts a reflink copy `cp` warned about — the NESTED socket', async () => {
    // The hole verification structurally cannot see: `cp -ac` skips a unix
    // socket at any depth, says so on stderr and exits 0, and `verifyCopy`
    // compares TOP-LEVEL names only. The `reflink` method therefore has to refuse on stderr.
    // A socket's bind path must fit `sun_path` (104 bytes on macOS, NUL included), which a long `TMPDIR` or suite base
    // path can overflow. The socket is bound at a short path and renamed into the tree: the limit applies to the bind,
    // not to the file.
    const scenarioDir = await makeScenarioDir('sk');
    const projectDir = projectDirFor(scenarioDir, 'a');
    await mkdir(path.join(projectDir, 'n'), { recursive: true });
    await writeFile(path.join(projectDir, 'keep.txt'), 'x\n');
    const bindDir = await mkdtemp(path.join(tmpdir(), 'sk-'));
    const server = createServer();
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(path.join(bindDir, 'd.sock'), () => {
        resolve();
      });
    });
    await rename(path.join(bindDir, 'd.sock'), path.join(projectDir, 'n', 'd.sock'));
    await rm(bindDir, { recursive: true, force: true });
    expect((await lstat(path.join(projectDir, 'n', 'd.sock'))).isSocket()).toBe(true);

    try {
      const before = copyStats();
      const outcome = await withCopyEnv(pin('reflink'), () =>
        copyScaffold(projectDir, { label: 'sk' }).then(
          (copy) => ({ copy }),
          (err: unknown) => ({ err: err as Error }),
        ),
      );

      if (!SUPPORTED_METHODS.includes('reflink')) {
        // No the `reflink` method on this host, so the pin fails for the ordinary reason —
        // still a hard error rather than a demotion. Guarded the same way as
        // the clonefile stderr row below, so an odd host cannot produce a false
        // red from either.
        expect('err' in outcome && outcome.err.message).toMatch(/method reflink .* failed/);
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

  it('names the PIN and the method that RAN when they differ', async () => {
    // The strict-pin row above pins the `copy` method, where `pinned === method` and the
    // message is character-identical whether or not it distinguishes them. A
    // FILTERED copy is the one shape that separates the two: `ladderFor` forces
    // the `copy` method whatever the pin says. A reader of the log uses exactly this line to decide
    // whether a failure is a flake or a regression, so it is asserted.
    const scenarioDir = await makeScenarioDir('pin-ran');
    const projectDir = projectDirFor(scenarioDir, 'a');
    await mkdir(path.join(projectDir, 'n'), { recursive: true });
    await writeFile(path.join(projectDir, 'keep.txt'), 'x\n');
    // A FIFO makes the `copy` method — the only method a filtered copy can use — throw.
    await run('mkfifo', [path.join(projectDir, 'n', 'pipe')]);

    const failure = await withCopyEnv(pin('clonefile'), () =>
      copyScaffold(projectDir, {
        label: 'pin-ran',
        reads: ['.'],
      }).then(
        () => undefined,
        (err: unknown) => err as Error,
      ),
    );

    expect(failure?.message).toMatch(
      /GCO_COPY_METHOD=clonefile pinned; method copy ran and failed \(the pin does not apply to this copy\)/,
    );
  });

  it('never accepts a clonefile copy that wrote to stderr', async () => {
    // The symmetric rule to the `reflink` method's nested-socket case, and the reason it
    // exists: chatter on stderr means the FFI path is not the one this method was
    // verified against, so the clone is not trusted even though it exited 0.
    // `PYTHONVERBOSE=1` is a faithful stand-in — an ordinary developer
    // environment variable that makes `python3` write ~17 kB to stderr while
    // succeeding and producing a correct destination.
    const built = await makeInvariantScaffold('clonefile-stderr');
    const before = copyStats();
    const failure = await withCopyEnv({ ...pin('clonefile'), PYTHONVERBOSE: '1' }, () =>
      copyScaffold(built.projectDir, { label: 'clonefile-stderr' }).then(
        () => undefined,
        (err: unknown) => err as Error,
      ),
    );

    expect(failure?.message).toBeDefined();
    if (SUPPORTED_METHODS.includes('clonefile')) {
      // The discriminating form: exit 0, but refused anyway.
      expect(failure?.message).toMatch(/method clonefile .*exit 0 but wrote to stderr/s);
    } else {
      // No the `clonefile` method on this host, so the pin fails for the ordinary reason —
      // still a hard error rather than a demotion.
      expect(failure?.message).toMatch(/method clonefile .* failed/);
    }
    expect(copyStats().demotions - before.demotions).toBe(0);
  });

  it('rejects pinning and fault injection together', async () => {
    const built = await makeInvariantScaffold('both-envs');
    await expect(
      withCopyEnv({ [COPY_METHOD_ENV]: 'copy', [COPY_METHOD_FAIL_ENV]: 'copy' }, () =>
        copyScaffold(built.projectDir, { label: 'both' }),
      ),
    ).rejects.toThrow(/never combined/);
  });

  it('rejects a method value that is not clonefile, reflink or copy', async () => {
    const built = await makeInvariantScaffold('bad-method');
    await expect(
      withCopyEnv({ [COPY_METHOD_ENV]: 'bogus', [COPY_METHOD_FAIL_ENV]: undefined }, () =>
        copyScaffold(built.projectDir, { label: 'bad' }),
      ),
    ).rejects.toThrow(/is not a copy method/);
  });
});

describe('copyScaffold — filtered copy', () => {
  afterAll(async () => {
    await cleanupAll();
  });

  it('drops node_modules and stays on method copy even when a faster method is available', async () => {
    // A read set is an `fs.cp` `filter` callback and neither
    // `clonefile(2)` nor shell `cp` has an equivalent.
    const built = await makeInvariantScaffold('filtered');
    const before = copyStats();

    const copy = await copyScaffold(built.projectDir, {
      label: 'filtered',
      reads: ['.'],
    });
    const after = copyStats();

    expect(after.byMethod.copy - before.byMethod.copy).toBe(1);
    expect(after.byMethod.clonefile - before.byMethod.clonefile).toBe(0);
    expect(after.byMethod.reflink - before.byMethod.reflink).toBe(0);
    // Choosing the `copy` method for a filter is structural, not a failure.
    expect(after.demotions - before.demotions).toBe(0);
    await expect(lstat(path.join(copy, 'node_modules'))).rejects.toThrow();
    await expect(readFile(path.join(copy, 'src/dated.txt'), 'utf-8')).resolves.toBe(
      'v1\n',
    );
  });

  it('still lands on method copy under a pin to a faster method', async () => {
    const built = await makeInvariantScaffold('filtered-pinned');
    const before = copyStats();

    await withCopyEnv(pin('clonefile'), () =>
      copyScaffold(built.projectDir, {
        label: 'filtered-pinned',
        reads: ['.'],
      }),
    );
    const after = copyStats();

    expect(after.byMethod.copy - before.byMethod.copy).toBe(1);
    expect(after.byMethod.clonefile - before.byMethod.clonefile).toBe(0);
  });
});

describe('copyScaffold — read set', () => {
  afterAll(async () => {
    await cleanupAll();
  });

  /**
   * A scaffold-shaped tree: two Go services, a database dir beside them, root
   * files, a component `node_modules`, and the one symlink a real scaffold holds
   * outside `node_modules` (`CLAUDE.md -> AGENTS.md`).
   */
  async function makeReadSetScaffold(slug: string): Promise<string> {
    const projectDir = projectDirFor(await makeScenarioDir(slug), 'acceptance-app');
    const files: Record<string, string> = {
      'package.json': '{}\n',
      'pnpm-lock.yaml': 'lockfileVersion: 9.0\n',
      'osv-scanner.toml': '\n',
      'AGENTS.md': 'agents\n',
      'server/README.md': 'services\n',
      'server/server/go.mod': 'module a\n',
      'server/server/go.sum': '\n',
      'server/server/main.go': 'package main\n',
      'server/server/node_modules/x/index.js': '\n',
      'server/worker/go.mod': 'module b\n',
      'server/worker/go.sum': '\n',
      'server/postgres/main/schema.sql': '\n',
      'website/main/src/page.astro': '\n',
      'node_modules/.pnpm/dep/index.js': '\n',
    };
    for (const [rel, text] of Object.entries(files)) {
      await mkdir(path.dirname(path.join(projectDir, rel)), { recursive: true });
      await writeFile(path.join(projectDir, rel), text);
    }
    await symlink('AGENTS.md', path.join(projectDir, 'CLAUDE.md'));
    return projectDir;
  }

  /** Every file and link in a copy, project-relative, sorted. */
  async function filesIn(dir: string): Promise<string[]> {
    const entries = await readdir(dir, { recursive: true, withFileTypes: true });
    return entries
      .filter((e) => !e.isDirectory())
      .map((e) => path.relative(dir, path.join(e.parentPath, e.name)))
      .sort();
  }

  // `server/README.md` sits on the way to `server/*/go.mod` and matches its `*`:
  // only the directories leading to a match are copied, never a file on the way.
  it('copies only the matched paths, `*` within one segment, and no node_modules', async () => {
    const source = await makeReadSetScaffold('reads-paths');
    const before = copyStats();

    const copy = await copyScaffold(source, {
      label: 'reads-paths',
      reads: ['package.json', 'server/*/go.mod', 'server/server'],
    });
    const after = copyStats();

    expect(await filesIn(copy)).toEqual([
      'package.json',
      'server/server/go.mod',
      'server/server/go.sum',
      'server/server/main.go',
      'server/worker/go.mod',
    ]);
    // One logical copy, on the one method a filter can use, and not a demotion.
    expect(after.copies - before.copies).toBe(1);
    expect(after.byMethod.copy - before.byMethod.copy).toBe(1);
    expect(after.demotions - before.demotions).toBe(0);
  });

  it('`.` is the whole tree but every node_modules', async () => {
    const source = await makeReadSetScaffold('reads-dot');
    const copy = await copyScaffold(source, { label: 'reads-dot', reads: ['.'] });

    const files = await filesIn(copy);
    expect(files.filter((f) => f.split(path.sep).includes('node_modules'))).toEqual([]);
    expect(files).toContain('server/postgres/main/schema.sql');
    expect(await readlink(path.join(copy, 'CLAUDE.md'))).toBe('AGENTS.md');
  });

  it('never matches `node_modules` with `*`', async () => {
    const source = await makeReadSetScaffold('reads-star');

    const copy = await copyScaffold(source, { label: 'reads-star', reads: ['server/server/*'] });

    expect(await filesIn(copy)).toEqual([
      'server/server/go.mod',
      'server/server/go.sum',
      'server/server/main.go',
    ]);
  });

  it('refuses an entry that matches nothing, before creating anything', async () => {
    const source = await makeReadSetScaffold('reads-missing');
    const root = path.dirname(path.dirname(source));
    const entriesBefore = await readdir(root);

    await expect(
      copyScaffold(source, { label: 'reads-missing', reads: ['package.json', 'server/*/go.work'] }),
    ).rejects.toThrow(/read set entry "server\/\*\/go\.work" matches nothing/);
    expect(await readdir(root)).toEqual(entriesBefore);
  });

  it.each([
    [[] as string[], /an empty read set copies nothing/],
    [['../outside'], /is not a scaffold-relative POSIX path/],
    [['/abs'], /is not a scaffold-relative POSIX path/],
    [['server/./go.mod'], /is not a scaffold-relative POSIX path/],
    [['server//go.mod'], /is not a scaffold-relative POSIX path/],
    [['server/server/node_modules'], /is not a scaffold-relative POSIX path/],
    [['server/**'], /is not a scaffold-relative POSIX path/],
    [['server\\server'], /is not a scaffold-relative POSIX path/],
  ])('refuses the read set %j', async (reads, message) => {
    const source = await makeReadSetScaffold('reads-bad');
    await expect(copyScaffold(source, { label: 'reads-bad', reads })).rejects.toThrow(message);
  });

  it('fails the copy when a copied link points at a path the read set left out', async () => {
    const source = await makeReadSetScaffold('reads-dangling');
    await expect(
      copyScaffold(source, { label: 'reads-dangling', reads: ['CLAUDE.md'] }),
    ).rejects.toThrow(/read-set path CLAUDE\.md is missing from the copy or does not resolve in it/);
    // With its target, the same link resolves and the copy is taken.
    const copy = await copyScaffold(source, {
      label: 'reads-dangling-ok',
      reads: ['CLAUDE.md', 'AGENTS.md'],
    });
    await expect(readFile(path.join(copy, 'CLAUDE.md'), 'utf-8')).resolves.toBe('agents\n');
  });

  it('fails the copy when a link inside a matched directory points at a path the read set left out', async () => {
    const source = await makeReadSetScaffold('reads-nested-dangling');
    await symlink('../../AGENTS.md', path.join(source, 'website/main/CLAUDE.md'));
    await expect(
      copyScaffold(source, { label: 'reads-nested-dangling', reads: ['website/main'] }),
    ).rejects.toThrow(
      /read-set path website\/main holds links whose targets the read set left out: website\/main\/CLAUDE\.md/,
    );
    // With its target, the same link resolves and the copy is taken.
    const copy = await copyScaffold(source, {
      label: 'reads-nested-dangling-ok',
      reads: ['website/main', 'AGENTS.md'],
    });
    await expect(readFile(path.join(copy, 'website/main/CLAUDE.md'), 'utf-8')).resolves.toBe(
      'agents\n',
    );
  });

  it('verifies every matched path in the copy', async () => {
    const source = await makeReadSetScaffold('reads-verify');
    const samples = await collectCopySamples(source, ['package.json', 'server/*/go.mod']);
    expect(samples).toEqual({
      topLevel: ['package.json', 'server'],
      symlinks: [],
      required: ['package.json', 'server/server/go.mod', 'server/worker/go.mod'],
    });

    const copy = await copyScaffold(source, {
      label: 'reads-verify',
      reads: ['package.json', 'server/*/go.mod'],
    });
    await verifyCopy(copy, samples);
    await rm(path.join(copy, 'server/worker/go.mod'));
    await expect(verifyCopy(copy, samples)).rejects.toThrow(
      /read-set path server\/worker\/go\.mod is missing from the copy/,
    );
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
    const samples = await collectCopySamples(built.projectDir);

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
    const samples = await collectCopySamples(built.projectDir, ['.']);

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

    await expect(collectCopySamples(projectDir)).rejects.toThrow(expected);
  });

  it('refuses to collect when a node_modules tree yields no symlink at all', async () => {
    const scenarioDir = await makeScenarioDir('no-sample-any');
    const projectDir = path.join(scenarioDir, 'acceptance-app');
    await mkdir(path.join(projectDir, 'node_modules', 'plain'), { recursive: true });

    await expect(collectCopySamples(projectDir)).rejects.toThrow(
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
      const samples = await collectCopySamples(built.projectDir);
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
      // `cp -ac` exits 0 while skipping a unix socket, so a method can report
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
        copyScaffold(projectDir, { label: 'verify-e2e', reads: ['.'] }),
      ).rejects.toThrow(/produced no readable destination/);
    });
  });
});
