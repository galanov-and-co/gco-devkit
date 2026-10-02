/**
 * Unit coverage for the shared-scaffold read-only contract.
 *
 * The contract's whole value is that a write into the shared scaffold turns the
 * run red. Its only in-suite exercise is a `globalSetup` teardown at the end of
 * a multi-hour acceptance run, so the classifier, the digest walk and the
 * violation message are proven here — in seconds, on every `pnpm test`.
 *
 * The two failure modes worth naming: an exclusion so wide that a real mutation
 * slips through (the `db:check` pollution hid under "idempotent artifacts are
 * tolerated"), and one so narrow that a legitimately-generated artifact reddens
 * a healthy run. Both directions are asserted.
 */

import { execFile } from 'node:child_process';
import { mkdir, readdir, readFile, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterAll, describe, expect, it } from 'vitest';
import {
  diffProtectedSets,
  digestProtectedSet,
  emptyDigestError,
  finishIntegrityCheck,
  formatProtectedSetViolations,
  EXCLUDED_DIR_TAILS,
  EXCLUDED_FILE_TAILS,
  isExcludedDir,
  isExcludedFile,
  isProtectedPath,
  isUnchanged,
  unverifiableFixtureError,
  type ProtectedSetDigest,
} from './integrity.js';
import { findCommittedExclusionCollisions, listTrackedDirs } from './tracked-dirs.js';
import { cleanupAll, makeScenarioDir } from './workspace.js';

/** `tools/create-gco-app/templates` — the scaffolder's own template tree. */
const TEMPLATES_DIR = path.resolve(
  fileURLToPath(import.meta.url),
  '../../../templates',
);

afterAll(async () => {
  await cleanupAll();
});

describe('isProtectedPath — what the contract guards', () => {
  it.each([
    'package.json',
    'pnpm-lock.yaml',
    'pnpm-workspace.yaml',
    'edge/d1/main/public/schema.ts',
    'edge/d1/main/migrations/0000_init.sql',
    'edge/d1/main/migrations/meta/0000_snapshot.json',
    'frontend/web/src/pages/index.astro',
    'server/api/cmd/main.go',
    '.github/workflows/ci.yml',
    'lefthook.yml',
    'mobile/app/src/screens/Home.tsx',
  ])('protects %s', (rel) => {
    expect(isProtectedPath(rel)).toBe(true);
  });

  it.each([
    // Gitignored build output.
    ['edge/d1/main/dist/schema.js', 'd1 build emits dist/'],
    ['frontend/web/.astro/types.d.ts', 'astro sync writes .astro/'],
    ['node_modules/.modules.yaml', 'never a scaffold source'],
    // Scan reports written at the scaffold root.
    ['semgrep.json', 'scan:code writes it'],
    ['gitleaks.json', 'scan:secrets writes it'],
    ['osv-scan.log', 'the osv reusable tees it'],
    // Committed codegen the suite regenerates in place.
    ['mobile/app/src/generated/client.ts', 'openapi:codegen'],
    ['server/api/pkg/api/types.gen.go', 'make openapi-codegen'],
    // Playwright VRT baselines, bootstrapped by vrt:update.
    ['frontend/web/tests/vrt/home.vrt.test.ts-snapshots/home.png', 'vrt:update'],
  ])('excludes %s (%s)', (rel) => {
    expect(isProtectedPath(rel)).toBe(false);
  });

  it('excludes only the codegen tail, not any src/ or pkg/', () => {
    expect(isExcludedDir('mobile/app/src/generated')).toBe(true);
    expect(isExcludedDir('server/api/pkg/api')).toBe(true);
    // A `src/` or `pkg/` that is NOT the codegen output stays protected.
    expect(isExcludedDir('mobile/app/src')).toBe(false);
    expect(isExcludedDir('server/api/pkg')).toBe(false);
    expect(isExcludedDir('server/api/pkg/apiserver')).toBe(false);
    expect(isProtectedPath('mobile/app/src/generatedThing.ts')).toBe(true);
  });

  it('keeps .github protected even though it is dot-prefixed', () => {
    expect(isExcludedDir('.github')).toBe(false);
    expect(isProtectedPath('.github/workflows/gco-ci.yml')).toBe(true);
  });

  it('excludes cache/log files by suffix', () => {
    expect(isExcludedFile('tsconfig.tsbuildinfo')).toBe(true);
    expect(isExcludedFile('pnpm-debug.log')).toBe(true);
    expect(isExcludedFile('schema.ts')).toBe(false);
  });

  it('excludes the uniwind typings by path tail, not by basename', () => {
    expect(isExcludedFile('mobile/rider/src/uniwind-types.d.ts')).toBe(true);
    expect(isExcludedFile('src/uniwind-types.d.ts')).toBe(true);
    // The tail anchors: the same basename anywhere else stays protected, which
    // a basename entry would not do.
    expect(isExcludedFile('mobile/rider/uniwind-types.d.ts')).toBe(false);
    expect(isExcludedFile('mobile/rider/src/types/uniwind-types.d.ts')).toBe(
      false,
    );
    expect(isProtectedPath('mobile/rider/src/uniwind-types.d.ts')).toBe(false);
    expect(isProtectedPath('mobile/rider/src/uniwind-env.d.ts')).toBe(true);
  });

  it('anchors the file tail at a segment boundary and at the END', () => {
    // Three ways the matcher could be written that all keep the test above
    // green, and each of them unprotects a real file:
    //  - `endsWith(tail)` with no `/`: `notsrc/` is not `src/`.
    expect(isExcludedFile('mobile/rider/notsrc/uniwind-types.d.ts')).toBe(false);
    expect(isExcludedFile('mobile/rider/xsrc/uniwind-types.d.ts')).toBe(false);
    //  - `includes(tail)`: the tail must end the path, so neither a sibling
    //    whose name merely STARTS with it nor anything nested under a
    //    directory of that name is swept up.
    expect(isExcludedFile('mobile/rider/src/uniwind-types.d.ts.bak')).toBe(
      false,
    );
    expect(isExcludedFile('mobile/rider/src/uniwind-types.d.ts/keep.ts')).toBe(
      false,
    );
    //  - a prefix rather than a tail: the tail is not the whole path's start.
    expect(isExcludedFile('src/uniwind-types.d.tsx')).toBe(false);
  });
});

describe('digestProtectedSet', () => {
  /** A miniature scaffold carrying one protected file per excluded neighbour. */
  async function makeScaffold(slug: string): Promise<string> {
    const projectDir = path.join(await makeScenarioDir(slug), 'acceptance-app');
    await mkdir(path.join(projectDir, 'edge/d1/main/public'), { recursive: true });
    await mkdir(path.join(projectDir, 'edge/d1/main/dist'), { recursive: true });
    await mkdir(path.join(projectDir, 'node_modules/.pnpm'), { recursive: true });
    await writeFile(path.join(projectDir, 'package.json'), '{"name":"app"}');
    await writeFile(
      path.join(projectDir, 'edge/d1/main/public/schema.ts'),
      "name: text('name').notNull(),\n",
    );
    await writeFile(path.join(projectDir, 'edge/d1/main/dist/schema.js'), 'compiled');
    await writeFile(path.join(projectDir, 'node_modules/.pnpm/marker'), 'x');
    await writeFile(path.join(projectDir, 'semgrep.json'), '{}');
    return projectDir;
  }

  it('digests sources and skips generated artifacts', async () => {
    const projectDir = await makeScaffold('integrity-digest');
    const digest = await digestProtectedSet(projectDir);

    expect(Object.keys(digest).sort()).toEqual([
      'edge/d1/main/public/schema.ts',
      'package.json',
    ]);
  });

  it('is stable across repeated digests of an untouched tree', async () => {
    const projectDir = await makeScaffold('integrity-stable');
    expect(await digestProtectedSet(projectDir)).toEqual(
      await digestProtectedSet(projectDir),
    );
  });

  it('sees the exact d1 pollution the contract exists to catch', async () => {
    const projectDir = await makeScaffold('integrity-pollution');
    const before = await digestProtectedSet(projectDir);

    // Verbatim shape of `ensureD1Migrations`: an injected column plus the
    // snapshot `db:generate` then writes.
    const schemaFile = path.join(projectDir, 'edge/d1/main/public/schema.ts');
    await writeFile(
      schemaFile,
      "name: text('name').notNull(),\n  probe_1753000000000_1: text('probe_1753000000000_1'),\n",
    );
    await mkdir(path.join(projectDir, 'edge/d1/main/migrations/meta'), {
      recursive: true,
    });
    await writeFile(
      path.join(projectDir, 'edge/d1/main/migrations/meta/0000_snapshot.json'),
      '{}',
    );

    const diff = diffProtectedSets(before, await digestProtectedSet(projectDir));
    expect(isUnchanged(diff)).toBe(false);
    expect(diff.changed).toEqual(['edge/d1/main/public/schema.ts']);
    expect(diff.added).toEqual(['edge/d1/main/migrations/meta/0000_snapshot.json']);
  });

  it('tolerates a rebuilt dist/ — the artifact the suite writes by design', async () => {
    const projectDir = await makeScaffold('integrity-dist');
    const before = await digestProtectedSet(projectDir);
    await writeFile(
      path.join(projectDir, 'edge/d1/main/dist/schema.js'),
      'recompiled, byte-different',
    );
    expect(
      isUnchanged(diffProtectedSets(before, await digestProtectedSet(projectDir))),
    ).toBe(true);
  });

  it('digests a symlink by its link text, never by following it', async () => {
    const projectDir = await makeScaffold('integrity-symlink');
    const link = path.join(projectDir, 'linked.ts');
    await symlink('./edge/d1/main/public/schema.ts', link);
    const digest = await digestProtectedSet(projectDir);
    expect(digest['linked.ts']).toMatch(/^link:/);
    expect(digest['linked.ts']).not.toBe(digest['edge/d1/main/public/schema.ts']);
  });
});

/**
 * The exclusion list is DERIVED from the templates' gitignores, and derivation
 * by hand is what let `.seo` through: the frontend gitignore writes `.a11y/`
 * and `.performance/` with a trailing slash but `.seo` and `.e2e` without, so a
 * transcription pass caught the slashed ones and dropped one that was not. Every
 * full `t3-` run would then have failed teardown on a file the suite writes by
 * design — the precise false red that invites widening an entry to go green.
 *
 * So the derivation is a gate: every gitignore entry must be either excluded or
 * listed below as something no check writes. A new entry forces a decision.
 */
const NOT_WRITTEN_BY_ANY_CHECK: ReadonlySet<string> = new Set([
  // Editor / OS noise — never produced by a scaffolded check.
  '.idea',
  '*.iml',
  'out',
  'gen',
  // Local secrets and env files. A check that wrote one would be a real
  // finding, so these stay PROTECTED deliberately.
  '.env',
  '.env*.local',
  '*.secrets.json',
  '.dev.vars',
  '.dev.vars.*',
  '!.dev.vars.example',
  // Native signing material — never generated by a check.
  '*.orig.*',
  '*.jks',
  '*.p8',
  '*.p12',
  '*.key',
  '*.mobileprovision',
  // Metro/Expo leftovers. `expo export` DOES run Metro against the shared
  // scaffold (`t3-mobile-checks` `build` positive) and was observed emitting
  // none of these — verified, not assumed.
  'expo-env.d.ts.bak',
  '.metro-health-check*',
  'npm-debug.*',
  'yarn-debug.*',
  'yarn-error.*',
  '.pnpm-debug.log*',
  // `src/uniwind-types.d.ts` is deliberately ABSENT: it is EXCLUDED in
  // `integrity.ts`, as a file TAIL, because a check does write it. It used to
  // sit here, documented as a file the mobile `build` positive was observed not
  // to emit — but that observation was itself the gco-devkit#215 defect: the
  // root layout did not import `src/global.css`, so Uniwind's Metro plugin
  // never processed the token entry and never wrote its typings. With the
  // import restored, `expo export` emits it (measured: 248 B) into the SHARED
  // scaffold, and the read-only contract failed teardown until it was excluded.
  //
  // `deps:overrides:check` DOES write these — `check-stale-overrides` copies
  // pnpm-workspace.yaml and the lockfiles aside before its probe — but only
  // inside the probe window, and it removes them again on every exit path,
  // signals included. One that OUTLIVES the check means the checker died
  // mid-probe and the tree may be sitting on the stripped copy, which is
  // exactly what a full run should go red on. Protected deliberately.
  '*.override-check-backup',
]);

/** Read every `gitignore` the templates ship, as (file, entry) pairs. */
async function templateGitignoreEntries(): Promise<
  { file: string; entry: string }[]
> {
  const out: { file: string; entry: string }[] = [];
  async function walk(dir: string): Promise<void> {
    for (const e of await readdir(dir, { withFileTypes: true })) {
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) {
        await walk(abs);
      } else if (e.name === 'gitignore' || e.name === '.gitignore') {
        const raw = await readFile(abs, 'utf-8');
        for (const line of raw.split('\n')) {
          const entry = line.trim();
          if (entry.length === 0 || entry.startsWith('#')) continue;
          out.push({ file: path.relative(TEMPLATES_DIR, abs), entry });
        }
      }
    }
  }
  await walk(TEMPLATES_DIR);
  return out;
}

describe('exclusion list ↔ template gitignores (drift gate)', () => {
  it('accounts for every entry the scaffolded projects gitignore', async () => {
    const entries = await templateGitignoreEntries();
    expect(
      entries.length,
      'no template gitignores found — the drift gate is not actually reading anything',
    ).toBeGreaterThan(10);

    const unaccounted = entries.filter(({ entry }) => {
      if (NOT_WRITTEN_BY_ANY_CHECK.has(entry)) return false;
      // Normalise `foo/`, `/foo/` and `foo` to the bare name the walk sees.
      // `isProtectedPath` classifies FILE paths, so probe a file at the entry
      // (covers file-shaped entries) and one INSIDE it (covers dir-shaped ones),
      // each at the project root and under a component dir.
      const name = entry.replace(/^\/+/, '').replace(/\/+$/, '');
      return [
        name,
        `${name}/probe`,
        `component/${name}`,
        `component/${name}/probe`,
      ].every((p) => isProtectedPath(p));
    });

    expect(
      unaccounted.map((u) => `${u.entry}  (${u.file})`),
      'these gitignored artifacts are still in the PROTECTED set — a check that ' +
        'writes one turns every full run red. Exclude them in integrity.ts, or ' +
        'add them to NOT_WRITTEN_BY_ANY_CHECK with a reason.',
    ).toEqual([]);
  });

  it('catches the .seo regression specifically', () => {
    // `seo:check`'s Phase-2 positive runs against the SHARED scaffold and
    // writes `<cwd>/.seo/seo-validation-{<ts>,latest}.json` unconditionally.
    expect(isProtectedPath('frontend/web/.seo/seo-validation-latest.json')).toBe(
      false,
    );
  });

  it('has no gitignore-derived exclusion that collides with a committed dir', async () => {
    // Category-1 exclusions match by BASENAME at any depth, which is broader
    // than the gitignores' anchors (`/ios/`, `/android/`). Safe only while no
    // COMMITTED template directory shares one of those names — a collision
    // would leave real sources unprotected in every shared scaffold.
    // Category-2 tails are excluded from this check by construction: they are
    // committed on purpose (see the next test).
    //
    // The claim is about what is COMMITTED, so the index is what decides. An
    // untracked directory cannot leave a source unprotected — there is no
    // source in it — and the working tree grows exactly such directories:
    // running a template-level test by hand leaves
    // `templates/components/frontend/node_modules/.vite/vitest/`, which used to
    // redden this gate with a message describing a defect that does not exist.
    const tracked = await listTrackedDirs(TEMPLATES_DIR);
    expect(
      await findCommittedExclusionCollisions(TEMPLATES_DIR, tracked),
      'a committed template directory shares a name with a gitignore-derived ' +
        'exclusion, so its contents would be unprotected in every shared scaffold',
    ).toEqual([]);
  });

  it('ignores an UNTRACKED collision but still reports a committed one', async () => {
    // Both directions of the tracked/untracked split, against a fixture rather
    // than against whatever the real templates tree happens to hold — the gate
    // that stopped being wrong must not have stopped failing.
    const root = await makeScenarioDir('integrity-collision');
    await mkdir(path.join(root, 'frontend/dist'), { recursive: true });
    await mkdir(path.join(root, 'frontend/node_modules/.vite'), { recursive: true });
    await writeFile(path.join(root, 'frontend/dist/keep.txt'), 'committed output');
    await writeFile(path.join(root, 'frontend/node_modules/.vite/results.json'), '{}');

    // Only `frontend/` is committed: the vitest cache is the residue of running
    // a template-level test by hand, and says nothing about the template.
    expect(
      await findCommittedExclusionCollisions(root, new Set(['frontend'])),
    ).toEqual([]);

    // Commit `frontend/dist/` and the same walk must name it.
    expect(
      await findCommittedExclusionCollisions(
        root,
        new Set(['frontend', 'frontend/dist']),
      ),
    ).toEqual(['frontend/dist']);
  });

  it('refuses a tracked-file listing that came back empty, either way', async () => {
    // An empty set answers "no" to every "is this committed?", so the gate
    // above would report zero collisions forever without measuring anything.
    // Both routes to empty are loud: no repository at all, and a repository
    // with nothing committed under the root.
    const noRepo = await makeScenarioDir('integrity-no-repo');
    await expect(listTrackedDirs(noRepo)).rejects.toThrow(/could not list tracked files/);

    const emptyRepo = await makeScenarioDir('integrity-empty-repo');
    await promisify(execFile)('git', ['-C', emptyRepo, 'init', '--quiet']);
    await expect(listTrackedDirs(emptyRepo)).rejects.toThrow(/ZERO tracked files/);
  });

  it('pins how each category-2 tail is justified', async () => {
    // The tails earn their exclusion differently, and conflating them
    // hides a regression. Pin each so a change to any is visible:
    //  - `pkg/api` is SHIPPED committed and regenerated in place by `make
    //    openapi-codegen`, so it would show up as `changed`.
    //  - `src/generated` is NOT shipped; `openapi:codegen` creates it during
    //    the run (worker orval output, mobile react-query client), so it would
    //    show up as `added`.
    //  - `public/_i18n`, `src/i18n/intl`, `src/utils/i18n/catalogs` and
    //    `native-strings` are NOT shipped either: `gco-i18n sync` builds them
    //    from the committed `i18n/` in every script that runs it first. They
    //    would show up as `added`.
    const hitsFor = async (tail: string): Promise<string[]> => {
      const hits: string[] = [];
      async function walk(dir: string): Promise<void> {
        for (const e of await readdir(dir, { withFileTypes: true })) {
          if (!e.isDirectory()) continue;
          const abs = path.join(dir, e.name);
          const rel = path.relative(TEMPLATES_DIR, abs);
          if (rel === tail || rel.endsWith(`/${tail}`)) hits.push(rel);
          else await walk(abs);
        }
      }
      await walk(TEMPLATES_DIR);
      return hits;
    };

    const builtBySync = [
      'public/_i18n',
      'src/i18n/intl',
      'src/utils/i18n/catalogs',
      'native-strings',
    ];
    expect(EXCLUDED_DIR_TAILS).toEqual([
      'src/generated',
      'pkg/api',
      ...builtBySync,
    ]);
    expect(
      await hitsFor('pkg/api'),
      'the committed Go codegen stub moved — the exclusion no longer describes it',
    ).toEqual(['components/go/pkg/api']);
    expect(
      await hitsFor('src/generated'),
      'a template now SHIPS src/generated; it is excluded on the premise that ' +
        'only openapi:codegen creates it, which no longer holds',
    ).toEqual([]);
    for (const built of builtBySync) {
      expect(
        await hitsFor(built),
        `a template now SHIPS ${built}; it is excluded on the premise that ` +
          'only `gco-i18n sync` creates it, which no longer holds',
      ).toEqual([]);
    }
  });

  it('pins the FILE tails and proves no template ships one', async () => {
    // A file tail unprotects exactly one path shape per entry, so the list is
    // pinned whole: widening it with a committed source (`src/global.css`,
    // `src/app/_layout.tsx` — both real files one directory apart from the
    // entry below) would otherwise leave every other test in this file green
    // while the shared scaffold stopped guarding them.
    expect(
      EXCLUDED_FILE_TAILS,
      'a file tail was added or changed — each one silently unprotects that ' +
        'path in every shared scaffold, so it belongs in review',
    ).toEqual(['src/uniwind-types.d.ts']);

    // And the premise every entry rests on: the templates SHIP no such file,
    // so the exclusion can only ever mask an `added`, never a `changed` to
    // committed content. (The dir-tail sibling above makes the same claim for
    // its own category.)
    const shipped: string[] = [];
    async function walk(dir: string): Promise<void> {
      for (const e of await readdir(dir, { withFileTypes: true })) {
        const abs = path.join(dir, e.name);
        if (e.isDirectory()) {
          // The claim is about what the templates SHIP. A developer's tree
          // grows `templates/**/node_modules` from running a template-level
          // test by hand; vendored files are nobody's committed source, and
          // walking them would cost minutes.
          if (e.name !== 'node_modules' && e.name !== '.git') await walk(abs);
          continue;
        }
        const rel = path.relative(TEMPLATES_DIR, abs);
        if (EXCLUDED_FILE_TAILS.some((t) => rel === t || rel.endsWith(`/${t}`))) {
          shipped.push(rel);
        }
      }
    }
    await walk(TEMPLATES_DIR);
    expect(
      shipped,
      'a template now SHIPS a file matching an EXCLUDED_FILE_TAILS entry; the ' +
        'exclusion would hide edits to committed content, not just codegen',
    ).toEqual([]);
  });
});

describe('emptyDigestError', () => {
  it('passes a digest with content', () => {
    expect(emptyDigestError('root-only', { 'package.json': 'aaa' })).toBeUndefined();
  });

  it('rejects an empty digest — two of them diff clean and pass forever', () => {
    const err = emptyDigestError('full-multi-stack', {});
    expect(err).toContain('full-multi-stack');
    expect(err).toContain('ZERO protected files');
    // The empty-vs-empty diff really is silent — this is why the guard exists.
    expect(isUnchanged(diffProtectedSets({}, {}))).toBe(true);
  });
});

describe('unverifiableFixtureError', () => {
  const digested = [
    { slug: 'root-only', projectDir: '/tmp/a', protectedSet: { 'p.json': 'x' } },
  ];

  it('accepts a fixture whose entries all carry digests', () => {
    expect(unverifiableFixtureError(digested, false)).toBeUndefined();
  });

  it('fails on a missing fixture when the skip was NOT requested', () => {
    expect(unverifiableFixtureError(undefined, false)).toContain(
      'missing or unparseable',
    );
  });

  it('accepts a missing fixture when the skip WAS requested', () => {
    expect(unverifiableFixtureError(undefined, true)).toBeUndefined();
  });

  it('fails on an entry with no digest, naming it', () => {
    const err = unverifiableFixtureError(
      [...digested, { slug: 'full-multi-stack', projectDir: '/tmp/b' }],
      false,
    );
    expect(err).toContain('full-multi-stack');
    expect(err).not.toContain('root-only');
  });
});

describe('finishIntegrityCheck', () => {
  /** Run `body` with `process.exitCode` saved and restored. */
  async function withExitCode(
    body: () => Promise<void>,
  ): Promise<number | string | undefined> {
    const saved = process.exitCode;
    process.exitCode = undefined;
    try {
      await body();
      return process.exitCode;
    } finally {
      process.exitCode = saved;
    }
  }

  it('runs cleanup and leaves the exit code alone when there is no violation', async () => {
    let cleaned = false;
    const code = await withExitCode(async () => {
      await finishIntegrityCheck(undefined, () => {
        cleaned = true;
        return Promise.resolve();
      });
    });
    expect(cleaned).toBe(true);
    expect(code).toBeUndefined();
  });

  it('sets exitCode AND throws on a violation', async () => {
    let thrown: Error | undefined;
    const code = await withExitCode(async () => {
      await finishIntegrityCheck('BOOM', () => Promise.resolve()).catch((e: Error) => {
        thrown = e;
      });
    });
    expect(thrown?.message).toBe('BOOM');
    expect(code).toBe(1);
  });

  it('a FAILING cleanup cannot discard a violation', async () => {
    // The regression: with cleanup in a `finally` before the exit code was set,
    // an ENOTEMPTY from `fs.rm` (decisions.md §3) skipped straight past the
    // failure and the run exited 0 with the report already printed.
    let thrown: Error | undefined;
    const code = await withExitCode(async () => {
      await finishIntegrityCheck('BOOM', () =>
        Promise.reject(new Error('ENOTEMPTY: cleanup raced an orphan')),
      ).catch((e: Error) => {
        thrown = e;
      });
    });
    expect(code).toBe(1);
    expect(thrown?.message).toBe('BOOM');
  });

  it('a failing cleanup on a CLEAN run does not invent a failure', async () => {
    const code = await withExitCode(async () => {
      await finishIntegrityCheck(undefined, () =>
        Promise.reject(new Error('ENOTEMPTY')),
      );
    });
    expect(code).toBeUndefined();
  });
});

describe('formatProtectedSetViolations', () => {
  const before: ProtectedSetDigest = { 'public/schema.ts': 'aaa' };

  it('returns undefined when every scaffold held', () => {
    expect(
      formatProtectedSetViolations([
        { slug: 'root-only', before, after: before },
      ]),
    ).toBeUndefined();
  });

  it('names the scaffold and every path that moved', () => {
    const message = formatProtectedSetViolations([
      {
        slug: 'full-multi-stack',
        before,
        after: { 'public/schema.ts': 'bbb', 'migrations/0000.sql': 'ccc' },
      },
    ]);
    expect(message).toBeDefined();
    expect(message).toContain('full-multi-stack');
    expect(message).toContain('public/schema.ts');
    expect(message).toContain('migrations/0000.sql');
    expect(message).toContain('READ-ONLY CONTRACT');
  });

  it('reports a removal distinctly from a change', () => {
    const message = formatProtectedSetViolations([
      { slug: 'root-only', before, after: {} },
    ]);
    expect(message).toContain('removed (1)');
    expect(message).not.toContain('changed (');
  });
});
