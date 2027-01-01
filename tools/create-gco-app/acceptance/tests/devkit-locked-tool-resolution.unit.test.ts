/**
 * UNIT — how `deploy-workers` decides which wrangler runs, EXECUTED.
 *
 * THE DEFECT THIS LINEAGE FIXES. `deploy-workers` deploys a PREBUILT artifact
 * and no caller installs dependencies, so `cloudflare/wrangler-action@v4` found
 * no local wrangler, fell back to `npm i wrangler@4` inside a pnpm-`catalog:`
 * service directory, and died with `EUNSUPPORTEDPROTOCOL / Unsupported URL Type
 * "catalog:"` (gco-devkit#352, measured in gco-iam run 33141090684). The first
 * fix replaced it with `npx --yes wrangler@<literal>` — correct about the
 * mechanism, but the version was a number typed into the composite that nothing
 * could check against the repository being deployed, kept alive by a bespoke
 * Renovate regex and a `<5` cap that existed only because it was unverifiable.
 *
 * The version now comes from the CONSUMING repository's own `pnpm-lock.yaml`,
 * read by `resolve-locked-tool`. This file guards both halves.
 *
 * WHY EXECUTED, NOT READ. `resolve.mjs`'s whole contract is behavioural: which
 * importer field it consults, how it strips pnpm v9's peer suffix, and — the
 * part that matters most on a production deploy path — that every unresolvable
 * case THROWS naming the tool and the importer instead of falling back to a
 * guess. A read-only guard cannot tell a script that throws from one that
 * prints `wrangler@4`.
 *
 * The install here is the real one: `npm ci` from the action's own committed
 * `package-lock.json`, the same command `action.yml` runs. So this suite also
 * proves that lockfile installs at all, and it is what makes a Renovate bump of
 * `@pnpm/lockfile.fs` — major included — arrive as a RED pull request in devkit
 * CI rather than unattended in a consumer's production deploy. `@pnpm/lockfile.*`
 * tracks pnpm's own release train (`1100.x`), so its majors move faster than a
 * normal library's; that is precisely why the exercise has to be real.
 *
 * WHY `.unit.test.ts`. It reads `DEVKIT_ROOT` and scaffolds nothing, so under
 * `vitest.acceptance.config.ts` it would run only when someone invoked the
 * acceptance suite by hand. Under the DEFAULT config it gates every PR — the
 * same argument as its `devkit-*.unit.test.ts` siblings.
 */

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parse as parseYaml } from 'yaml';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEVKIT_ROOT, PACKAGE_ROOT } from '../harness/devkit-root.js';

const DEPLOY_WORKERS_REL = '.github/actions/deploy-workers/action.yml';
const RESOLVER_DIR = path.join(DEVKIT_ROOT, '.github/actions/resolve-locked-tool');
const RESOLVER_MANIFEST = path.join(RESOLVER_DIR, 'package.json');
const RESOLVER_LOCKFILE = path.join(RESOLVER_DIR, 'package-lock.json');
const RESOLVER_SCRIPT = path.join(RESOLVER_DIR, 'resolve.mjs');

/** The package `resolve.mjs` imports. Named once; asserted from the manifest. */
const READER_PACKAGE = '@pnpm/lockfile.fs';

interface CompositeStep {
  name?: string;
  id?: string;
  run?: string;
  uses?: string;
  with?: Record<string, unknown>;
  env?: Record<string, unknown>;
}

async function compositeSteps(relativePath: string): Promise<CompositeStep[]> {
  const contents = await readFile(path.join(DEVKIT_ROOT, relativePath), 'utf-8');
  const action = parseYaml(contents) as { runs?: { steps?: CompositeStep[] } };
  const steps = action.runs?.steps ?? [];
  expect(steps.length, `${relativePath}: parsed no composite steps`).toBeGreaterThan(0);
  return steps;
}

/**
 * A real pnpm v9 lockfile, hand-written to carry every shape the resolver has
 * to tell apart — and matching what gco-iam's own lockfile holds today
 * (measured at 41de87b: `cloudflare/workers/iam` and `frontend` both resolve
 * wrangler to `4.119.0`, and `packages/iam` declares none).
 *
 *   - a peer-suffixed version, which is how pnpm v9 writes a resolved
 *     `wrangler` and the reason a naive YAML read would emit
 *     `wrangler@4.119.0(@cloudflare/workers-types@5.20260804.1)`;
 *   - the tool as a `devDependency` in one importer and a `dependency` in
 *     another, because a scaffolded website and a worker do not agree;
 *   - `catalog:` as the declared specifier throughout — the literal string that
 *     broke `npm i` and the reason `package.json` cannot be the source;
 *   - an importer that declares the tool NOWHERE (`packages/iam`);
 *   - an importer whose entry is a `link:`, which is resolvable locally and
 *     meaningless to `npx`.
 */
const LOCKFILE_FIXTURE = `lockfileVersion: '9.0'

settings:
  autoInstallPeers: true
  excludeLinksFromLockfile: false

importers:

  .:
    devDependencies:
      typescript:
        specifier: 'catalog:'
        version: 6.0.3

  cloudflare/workers/iam:
    devDependencies:
      wrangler:
        specifier: 'catalog:'
        version: 4.119.0(@cloudflare/workers-types@5.20260804.1)

  frontend:
    dependencies:
      wrangler:
        specifier: 'catalog:'
        version: 4.119.0(@cloudflare/workers-types@5.20260804.1)

  packages/iam:
    devDependencies:
      typescript:
        specifier: 'catalog:'
        version: 6.0.3

  tools/vendored:
    devDependencies:
      wrangler:
        specifier: link:../wrangler-fork
        version: link:../wrangler-fork
`;

/**
 * The SAME importer, written in the pnpm v5.4 importer shape: a flat
 * `specifiers:` map and a flat `name: version` map with `_`-joined peers.
 *
 * This is the fixture the version guard exists for. `readWantedLockfile`
 * applies its v9+ conversion unconditionally unless `wantedVersions` is passed,
 * and against this file that conversion yields
 * `{ specifiers: {}, devDependencies: {} }` — so an unguarded resolver reports
 * "declares no wrangler" about a file that plainly declares wrangler. Loud, and
 * false, which sends whoever reads it to fix the wrong thing.
 *
 * v6 is deliberately NOT in this fixture set as a failing case: v6 already uses
 * the nested `specifier`/`version` shape and resolves correctly through the v9
 * converter. It is refused all the same, because working-by-shape-coincidence
 * is not a contract worth betting a production deploy on.
 */
const LOCKFILE_V5_FIXTURE = `lockfileVersion: 5.4

importers:

  frontend:
    specifiers:
      wrangler: ^4.0.0
    devDependencies:
      wrangler: 4.119.0_@cloudflare+workers-types@5.20260804.1
`;

/**
 * Where `resolve.mjs` is installed and run from, and where the fixture
 * workspace lives. The install directory is keyed by a hash of the action's own
 * manifest + lockfile and REUSED across runs: `npm ci` deletes and rebuilds
 * `node_modules` every time, which is ~10s of network on a cold cache and is
 * wasted on every local `pnpm test` after the first. A change to either file
 * changes the key, so a Renovate bump always installs fresh. It is under
 * `node_modules/.cache` because the temp folder goes when the run ends.
 */
const INSTALL_CACHE_ROOT = path.join(PACKAGE_ROOT, 'node_modules', '.cache');
const INSTALL_SENTINEL = '.npm-ci-completed';
let installDir = '';
let workspaceRoot = '';
let legacyWorkspaceRoot = '';

interface RunResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

/** Run the resolver exactly as `action.yml` does: from the install dir, via env. */
function resolveTool(env: Record<string, string>): RunResult {
  const result = spawnSync(process.execPath, [path.join(installDir, 'resolve.mjs')], {
    encoding: 'utf-8',
    // A clean environment plus the three documented inputs. Inheriting the test
    // runner's env would let a stray WORKSPACE_ROOT/TOOL/IMPORTER on a developer
    // machine decide the result.
    env: { PATH: process.env['PATH'] ?? '', ...env },
  });
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

/**
 * Whether a cached install is whole. Not a directory test: a cache
 * cleaner can delete FILES and leave the directory tree standing, as macOS's
 * `/var/folders` reaper did, so a skeleton passed `existsSync(node_modules/<reader>)` and failed
 * this file's resolver cases on every later run with that key (gco-devkit#460).
 * Only a whole install has both the sentinel written after `npm ci` returned 0
 * and a reader that imports from here — the resolution `resolve.mjs` performs.
 */
function cachedInstallIsWhole(dir: string): boolean {
  if (!existsSync(path.join(dir, INSTALL_SENTINEL))) return false;
  const probe = spawnSync(
    process.execPath,
    ['--input-type=module', '--eval', `await import(${JSON.stringify(READER_PACKAGE)});`],
    { cwd: dir, encoding: 'utf-8', env: { PATH: process.env['PATH'] ?? '' } },
  );
  return probe.status === 0;
}

/**
 * `npm ci` into a staging directory beside the cache, then rename it into place,
 * so a concurrent run sharing the key never reads a half-built tree.
 */
async function installResolverDependencies(): Promise<void> {
  const staging = await mkdtemp(`${installDir}-staging-`);
  await copyFile(RESOLVER_MANIFEST, path.join(staging, 'package.json'));
  await copyFile(RESOLVER_LOCKFILE, path.join(staging, 'package-lock.json'));
  const install = spawnSync('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], {
    cwd: staging,
    encoding: 'utf-8',
  });
  if (install.status !== 0) await rm(staging, { recursive: true, force: true });
  expect(
    install.status,
    `npm ci from ${RESOLVER_LOCKFILE} failed — the committed manifest and lockfile ` +
      `disagree, or the reader no longer installs:\n${install.stdout}\n${install.stderr}`,
  ).toBe(0);
  await writeFile(path.join(staging, INSTALL_SENTINEL), '', 'utf-8');
  // Ship the script with the install, so no install lands at `installDir` without it.
  await copyFile(RESOLVER_SCRIPT, path.join(staging, 'resolve.mjs'));

  // Rename first: onto an absent directory it is atomic, so a cold start never
  // deletes anything. It fails when a cache directory already stands there.
  const stale = `${staging}-stale`;
  try {
    await rename(staging, installDir);
    return;
  } catch {
    // A directory is there: a reaped skeleton, or a concurrent run's install.
  }
  try {
    // A whole one may be another run's, possibly being read now — keep it.
    if (cachedInstallIsWhole(installDir)) return;
    // Never delete the shared path in place: a concurrent run may rename its
    // install there mid-delete. Move the skeleton aside to a name only this run
    // holds, then delete that.
    await rename(installDir, stale).catch(() => {
      // Already moved aside by a concurrent run.
    });
    try {
      await rename(staging, installDir);
    } catch (error) {
      // Lost the rename to a concurrent run: use its install if it is whole.
      if (!cachedInstallIsWhole(installDir)) throw error;
    }
  } finally {
    await rm(staging, { recursive: true, force: true });
    await rm(stale, { recursive: true, force: true });
  }
}

/** Recreate `from`'s directory tree under `to` with no files in it — what the reaper leaves. */
async function copyDirectoriesOnly(from: string, to: string): Promise<void> {
  await mkdir(to, { recursive: true });
  for (const entry of await readdir(from, { withFileTypes: true })) {
    if (entry.isDirectory()) await copyDirectoriesOnly(path.join(from, entry.name), path.join(to, entry.name));
  }
}

beforeAll(async () => {
  const manifest = await readFile(RESOLVER_MANIFEST, 'utf-8');
  const lockfile = await readFile(RESOLVER_LOCKFILE, 'utf-8');
  const key = createHash('sha256').update(manifest).update(lockfile).digest('hex').slice(0, 16);
  await mkdir(INSTALL_CACHE_ROOT, { recursive: true });
  installDir = path.join(INSTALL_CACHE_ROOT, `gco-resolve-locked-tool-${key}`);

  if (!cachedInstallIsWhole(installDir)) await installResolverDependencies();
  // Always the CURRENT script: only the dependency install is cached.
  await copyFile(RESOLVER_SCRIPT, path.join(installDir, 'resolve.mjs'));

  workspaceRoot = await mkdtemp(path.join(tmpdir(), 'gco-locked-tool-fixture-'));
  await writeFile(path.join(workspaceRoot, 'pnpm-lock.yaml'), LOCKFILE_FIXTURE, 'utf-8');

  legacyWorkspaceRoot = await mkdtemp(path.join(tmpdir(), 'gco-locked-tool-v5-'));
  await writeFile(path.join(legacyWorkspaceRoot, 'pnpm-lock.yaml'), LOCKFILE_V5_FIXTURE, 'utf-8');
}, 180_000);

afterAll(async () => {
  if (workspaceRoot !== '') await rm(workspaceRoot, { recursive: true, force: true });
  if (legacyWorkspaceRoot !== '') await rm(legacyWorkspaceRoot, { recursive: true, force: true });
});

describe('resolve-locked-tool — resolving a version from a pnpm lockfile', () => {
  it('resolves a peer-suffixed devDependency to a bare exact spec', () => {
    const run = resolveTool({
      WORKSPACE_ROOT: workspaceRoot,
      IMPORTER: 'cloudflare/workers/iam',
      TOOL: 'wrangler',
    });
    expect(run.status, run.stderr).toBe(0);
    // The peer suffix is the whole reason pnpm's own reader is used rather than
    // a YAML walk; `npx wrangler@4.119.0(…)` is not a spec the registry knows.
    expect(run.stdout.trim()).toBe('wrangler@4.119.0');
  });

  it('resolves the tool from `dependencies` too, not devDependencies alone', () => {
    const run = resolveTool({
      WORKSPACE_ROOT: workspaceRoot,
      IMPORTER: 'frontend',
      TOOL: 'wrangler',
    });
    expect(run.status, run.stderr).toBe(0);
    expect(run.stdout.trim()).toBe('wrangler@4.119.0');
  });

  it('accepts the workspace root and the `./x/` spellings a caller may pass', () => {
    // `service-path` is written for `working-directory:`, where all three
    // spellings work; pnpm keys importers by exactly one of them.
    for (const importer of [
      'cloudflare/workers/iam',
      './cloudflare/workers/iam',
      'cloudflare/workers/iam/',
    ]) {
      const run = resolveTool({ WORKSPACE_ROOT: workspaceRoot, IMPORTER: importer, TOOL: 'wrangler' });
      expect(run.status, `${importer}: ${run.stderr}`).toBe(0);
      expect(run.stdout.trim(), importer).toBe('wrangler@4.119.0');
    }
    const root = resolveTool({ WORKSPACE_ROOT: workspaceRoot, IMPORTER: '.', TOOL: 'typescript' });
    expect(root.status, root.stderr).toBe(0);
    expect(root.stdout.trim()).toBe('typescript@6.0.3');
  });

  it('fails naming BOTH the tool and the importer, and never prints a fallback spec', () => {
    // THE ASSERTION THIS FILE EXISTS FOR. Every arm below is a case where the
    // previous design would have deployed `wrangler@4` — or, after the first
    // fix, a literal nobody had checked. A deploy that runs an unchosen version
    // is worse than a deploy that stops.
    const arms: { label: string; env: Record<string, string>; expect: string[] }[] = [
      {
        label: 'importer that declares no wrangler',
        env: { WORKSPACE_ROOT: workspaceRoot, IMPORTER: 'packages/iam', TOOL: 'wrangler' },
        expect: ['packages/iam', 'wrangler'],
      },
      {
        label: 'importer that is not in the lockfile at all',
        env: { WORKSPACE_ROOT: workspaceRoot, IMPORTER: 'cloudflare/workers/absent', TOOL: 'wrangler' },
        expect: ['cloudflare/workers/absent', 'wrangler'],
      },
      {
        label: 'a link: entry, resolvable locally and meaningless to npx',
        env: { WORKSPACE_ROOT: workspaceRoot, IMPORTER: 'tools/vendored', TOOL: 'wrangler' },
        expect: ['tools/vendored', 'wrangler', 'link:../wrangler-fork'],
      },
      {
        label: 'no lockfile under the workspace root',
        env: { WORKSPACE_ROOT: path.join(workspaceRoot, 'not-a-checkout'), IMPORTER: 'frontend', TOOL: 'wrangler' },
        expect: ['frontend', 'wrangler', 'pnpm-lock.yaml'],
      },
      {
        label: 'a required input left empty',
        env: { WORKSPACE_ROOT: workspaceRoot, IMPORTER: '', TOOL: 'wrangler' },
        expect: ['IMPORTER'],
      },
    ];

    for (const arm of arms) {
      const run = resolveTool(arm.env);
      expect(run.status, `${arm.label}: expected a non-zero exit`).not.toBe(0);
      expect(
        run.stdout,
        `${arm.label}: printed "${run.stdout.trim()}" on stdout — the caller captures stdout ` +
          'whole and would deploy with it. A failure must print no spec at all',
      ).toBe('');
      for (const needle of arm.expect) {
        expect(
          run.stderr,
          `${arm.label}: the error does not name ${JSON.stringify(needle)}, so the log does not ` +
            'say which tool and which importer could not be resolved',
        ).toContain(needle);
      }
    }
  });

  it('refuses a lockfile format it was not written for, instead of reporting a false absence', () => {
    // THE FAILURE THIS PREVENTS IS LOUD BUT FALSE, which is worse than loud and
    // correct. `readWantedLockfile` applies its v9+ conversion unconditionally
    // unless `wantedVersions` is passed (`isCompatibleLockfileVersion` in
    // `@pnpm/lockfile.fs/lib/read.js` accepts any lockfile without it), and
    // against a real v5.4 importer that conversion yields
    // `{ specifiers: {}, devDependencies: {} }`. Without the guard this resolver
    // says "importer 'frontend' declares no 'wrangler'" about a file whose very
    // next line declares wrangler.
    const run = resolveTool({
      WORKSPACE_ROOT: legacyWorkspaceRoot,
      IMPORTER: 'frontend',
      TOOL: 'wrangler',
    });
    expect(run.status, 'a v5.4 lockfile must not resolve').not.toBe(0);
    expect(
      run.stdout,
      `printed "${run.stdout.trim()}" on stdout for an unsupported lockfile format`,
    ).toBe('');
    expect(
      run.stderr,
      'the error must name the lockfileVersion it actually found, or the operator cannot tell ' +
        'a format problem from a missing dependency — which is the whole defect',
    ).toContain('5.4');
    expect(
      run.stderr,
      'the error must not claim the dependency is absent: it is declared, and it is the FORMAT ' +
        'that was refused',
    ).not.toContain('declares no');
  });

  it('the shell around the resolver propagates its failure and writes no spec', async () => {
    // EXECUTED, because this is the PR's central claim and no read can hold a
    // shell to it. `spec="$(node … || true)"` swallows the exit code, the step
    // goes green, and `$WRANGLER_SPEC` reaches `npx --yes "" deploy` empty — a
    // guessed deploy dressed as a successful resolution. So run the composite's
    // own `run:` block against a resolver stub that exits non-zero.
    const steps = await compositeSteps('.github/actions/resolve-locked-tool/action.yml');
    const resolveStep = steps.find(
      (step) => typeof step.run === 'string' && /\bnode\b/.test(step.run),
    );
    expect(resolveStep, 'resolve-locked-tool has no step invoking node').toBeDefined();
    expect(
      resolveStep!.uses ?? null,
      'the resolve step must be a `run:`, not a `uses:` — the script below IS the assertion',
    ).toBeNull();
    // `continue-on-error` would make the step green whatever the script returns.
    expect(
      (resolveStep as Record<string, unknown>)['continue-on-error'] ?? false,
      'the resolve step is continue-on-error — a failed resolution would not fail the deploy',
    ).toBe(false);

    const sandbox = await mkdtemp(path.join(tmpdir(), 'gco-locked-tool-shell-'));
    try {
      // A stub standing in for a resolver that refused to guess: writes the
      // diagnosis to stderr, nothing to stdout, exits 1.
      await writeFile(
        path.join(sandbox, 'resolve.mjs'),
        "process.stderr.write('resolve-locked-tool: refused\\n');\nprocess.exit(1);\n",
        'utf-8',
      );
      const script = path.join(sandbox, 'step.sh');
      await writeFile(script, resolveStep!.run!, 'utf-8');
      const outputFile = path.join(sandbox, 'github-output');
      await writeFile(outputFile, '', 'utf-8');

      const result = spawnSync('bash', [script], {
        encoding: 'utf-8',
        env: {
          PATH: process.env['PATH'] ?? '',
          INSTALL_DIR: sandbox,
          WORKSPACE_ROOT: '',
          GITHUB_WORKSPACE: sandbox,
          IMPORTER: 'frontend',
          TOOL: 'wrangler',
          GITHUB_OUTPUT: outputFile,
        },
      });

      expect(
        result.status,
        'the resolve step exited 0 with a resolver that failed — the step swallows the failure ' +
          '(`|| true`, `set +e`, a discarded exit code), so a deploy would continue with no spec',
      ).not.toBe(0);
      expect(
        await readFile(outputFile, 'utf-8'),
        'the step wrote a `spec` output even though the resolver failed — an empty or partial ' +
          'spec reaches `npx --yes "$WRANGLER_SPEC" deploy` and deploys something nobody chose',
      ).not.toContain('spec=');
    } finally {
      await rm(sandbox, { recursive: true, force: true });
    }
  });

  it('declares no install hooks anywhere in the reader tree, which is what makes --ignore-scripts free', async () => {
    // `action.yml` installs with `--ignore-scripts` on a runner that holds a
    // production Cloudflare token. If a future bump introduces a package that
    // NEEDS a postinstall, that flag would silently produce a broken install —
    // so notice it here rather than in a deploy.
    const modulesRoot = path.join(installDir, 'node_modules');
    const found: string[] = [];
    let manifestsRead = 0;
    async function walk(dir: string): Promise<void> {
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const child = path.join(dir, entry.name);
        if (entry.name.startsWith('@')) {
          await walk(child);
          continue;
        }
        if (entry.name === '.bin' || entry.name === '.package-lock.json') continue;
        const manifestPath = path.join(child, 'package.json');
        if (!existsSync(manifestPath)) continue;
        manifestsRead += 1;
        const scripts = (JSON.parse(await readFile(manifestPath, 'utf-8')) as {
          name?: string;
          scripts?: Record<string, string>;
        }).scripts ?? {};
        const hooks = ['preinstall', 'install', 'postinstall'].filter((hook) => scripts[hook]);
        if (hooks.length > 0) found.push(`${entry.name} (${hooks.join(', ')})`);
      }
    }
    await walk(modulesRoot);
    expect(manifestsRead, `read no package.json under ${modulesRoot}, so no hook could be seen`).toBeGreaterThan(0);
    expect(
      found,
      `these packages in the ${READER_PACKAGE} tree declare install hooks, which ` +
        '`npm ci --ignore-scripts` in `resolve-locked-tool/action.yml` will not run',
    ).toEqual([]);
  });
});

describe('resolve-locked-tool — the reused install cache', () => {
  it('treats a reaped cache — directories standing, files gone, sentinel kept — as a miss', async () => {
    // gco-devkit#460: the reaper left this exact shape, and a directory test reused it.
    const hollow = await mkdtemp(path.join(tmpdir(), 'gco-locked-tool-hollow-'));
    try {
      await copyDirectoriesOnly(path.join(installDir, 'node_modules'), path.join(hollow, 'node_modules'));
      await writeFile(path.join(hollow, INSTALL_SENTINEL), '', 'utf-8');
      expect(existsSync(path.join(hollow, 'node_modules', READER_PACKAGE)), 'the hollow copy lost the reader directory').toBe(true);
      expect(cachedInstallIsWhole(hollow)).toBe(false);
      expect(cachedInstallIsWhole(installDir), 'the install beforeAll left in place is not whole').toBe(true);
    } finally {
      await rm(hollow, { recursive: true, force: true });
    }
  });
});

describe('resolve-locked-tool — the action that installs and runs it', () => {
  it('installs into $RUNNER_TEMP with `npm ci`, never into a checkout', async () => {
    const steps = await compositeSteps('.github/actions/resolve-locked-tool/action.yml');
    // COMMENTS STRIPPED FIRST, and that is not tidiness: this block explains
    // itself at length, so `--ignore-scripts`, `RUNNER_TEMP` and `npm ci` all
    // appear in its prose. Asserting over the raw text passes on the sentence
    // describing a flag that has been deleted — measured: removing
    // `--ignore-scripts` from the command left this test green.
    const scripts = steps
      .map((step) => step.run)
      .filter((run): run is string => typeof run === 'string')
      .map((run) => run.split('\n').filter((line) => !/^\s*#/.test(line)).join('\n'));
    const NPM_INSTALL = /^\s*npm\s+(?:ci|install|i)\b.*$/m;
    const installSteps = scripts.filter((script) => NPM_INSTALL.test(script));
    expect(
      installSteps.length,
      `expected exactly one step running an npm install, got ${installSteps.length}`,
    ).toBe(1);
    const installScript = installSteps[0]!;
    const install = NPM_INSTALL.exec(installScript)![0];

    // `ci`, not `install`: only `ci` installs the committed lockfile exactly and
    // fails when the manifest and lockfile disagree.
    expect(install, 'the reader must be installed with `npm ci`, not `npm install`').toMatch(
      /npm ci\b/,
    );
    expect(install, '`--ignore-scripts` is what keeps a transitive postinstall off a deploy runner').toContain(
      '--ignore-scripts',
    );
    expect(
      installScript,
      'the install must target $RUNNER_TEMP — a job-owned directory. Installing into the ' +
        'consumer checkout is the gco-devkit#352 defect, and installing into ' +
        'github.action_path shares a directory with every other job on a self-hosted runner',
    ).toContain('RUNNER_TEMP');
    expect(
      installScript,
      'the install must not target the workspace: an `npm install` inside a pnpm-`catalog:` ' +
        'checkout is exactly the failure this whole action exists to remove',
    ).not.toContain('GITHUB_WORKSPACE');
  });

  it('passes its own inputs through to the resolver, unaltered', async () => {
    // THE PLUMBING, WHICH THE CALLER-SIDE GUARD CANNOT SEE. `deploy-workers` is
    // asserted to pass `importer: ${{ inputs.service-path }}`; nothing was
    // asserting that THIS action then hands that value to the script. Pin
    // `IMPORTER` to a constant here — `"."`, say — and every deploy in the
    // portfolio resolves against the workspace root, which declares no wrangler
    // in either consumer. That is a simultaneous outage of every Cloudflare
    // deploy, shipped green.
    const steps = await compositeSteps('.github/actions/resolve-locked-tool/action.yml');
    const resolveStep = steps.find(
      (step) => typeof step.run === 'string' && /\bnode\b/.test(step.run),
    );
    expect(resolveStep, 'resolve-locked-tool has no step invoking node').toBeDefined();
    const env = resolveStep!.env ?? {};

    // `resolve.mjs` reads exactly these three names (it takes no argv), so each
    // one is a wire from an action input to the script, and each must be whole.
    for (const [variable, input] of [
      ['IMPORTER', 'importer'],
      ['TOOL', 'tool'],
      ['WORKSPACE_ROOT', 'workspace-root'],
    ] as const) {
      expect(
        env[variable],
        `resolve-locked-tool/action.yml: ${variable} is ${JSON.stringify(env[variable])}, not the ` +
          `\`${input}\` input. The resolver would then answer a question nobody asked, and answer ` +
          'it successfully',
      ).toBe(`\${{ inputs.${input} }}`);
    }
  });

  it('pins the reader exactly, so Renovate’s native npm manager owns it and no regex does', async () => {
    const manifest = JSON.parse(await readFile(RESOLVER_MANIFEST, 'utf-8')) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const declared = manifest.dependencies?.[READER_PACKAGE];
    expect(
      declared,
      `${RESOLVER_MANIFEST}: ${READER_PACKAGE} is not declared — resolve.mjs imports it`,
    ).toBeDefined();
    expect(
      declared,
      `${RESOLVER_MANIFEST}: ${READER_PACKAGE} must be an EXACT version. A range would let the ` +
        'reader that runs every production deploy change on an unchanged commit',
    ).toMatch(/^\d+\.\d+\.\d+$/);

    // The lockfile is what `npm ci` installs, and what makes the whole
    // transitive tree integrity-pinned rather than re-resolved per deploy.
    const lockfile = JSON.parse(await readFile(RESOLVER_LOCKFILE, 'utf-8')) as {
      packages?: Record<string, { version?: string; resolved?: string; integrity?: string }>;
    };
    const locked = lockfile.packages?.[`node_modules/${READER_PACKAGE}`];
    expect(
      locked?.version,
      `${RESOLVER_LOCKFILE}: no locked entry for ${READER_PACKAGE} — the manifest and the ` +
        'lockfile have drifted and `npm ci` would fail on the deploy runner',
    ).toBe(declared);
    expect(
      locked?.integrity,
      `${RESOLVER_LOCKFILE}: the ${READER_PACKAGE} entry carries no integrity hash`,
    ).toBeTruthy();
  });
});

describe('deploy-workers — the wrangler it runs comes from the lockfile', () => {
  it('resolves the spec through resolve-locked-tool and passes the service path as the importer', async () => {
    const steps = await compositeSteps(DEPLOY_WORKERS_REL);
    const resolvers = steps.filter((step) => step.uses?.includes('/.github/actions/resolve-locked-tool@'));
    expect(
      resolvers.length,
      `${DEPLOY_WORKERS_REL}: expected exactly one resolve-locked-tool step — it is the only ` +
        'thing deciding which wrangler this deploy runs',
    ).toBe(1);
    const resolver = resolvers[0]!;

    expect(resolver.with?.['tool'], `${DEPLOY_WORKERS_REL}: the resolver must ask for wrangler`).toBe(
      'wrangler',
    );
    expect(
      resolver.with?.['importer'],
      `${DEPLOY_WORKERS_REL}: the importer must be the caller's service path — that path IS the ` +
        'lockfile importer, which is why no caller had to change',
    ).toBe('${{ inputs.service-path }}');
    expect(resolver.id, `${DEPLOY_WORKERS_REL}: the resolver step needs an id to be read from`).toBeTruthy();

    const deploy = steps.filter((step) => typeof step.run === 'string' && /\bnpx\b/.test(step.run));
    expect(
      deploy.length,
      `${DEPLOY_WORKERS_REL}: expected exactly one step whose \`run\` invokes npx, got ${deploy.length}`,
    ).toBe(1);
    expect(
      deploy[0]!.env?.['WRANGLER_SPEC'],
      `${DEPLOY_WORKERS_REL}: the deploy step's WRANGLER_SPEC must come from the resolver step's ` +
        'output. Anything else is a version nobody checked against the repository being deployed',
    ).toBe('${{ steps.' + String(resolver.id) + '.outputs.spec }}');
  });

  it('runs `npx --yes` with the resolved spec, and carries the Cloudflare token', async () => {
    // POSITIVE FIRST. An earlier shape of this guard forbade two substrings,
    // `wrangler-action` and `pnpm install`, and an adversarial review walked
    // straight past both: `npx --yes` -> `npx --no-install` reinstates the exact
    // probe failure from the #352 log while containing neither string. A
    // blocklist can only forbid the wordings someone thought of.
    const steps = await compositeSteps(DEPLOY_WORKERS_REL);
    const deploy = steps.find((step) => typeof step.run === 'string' && /\bnpx\b/.test(step.run))!;
    const run = deploy.run!;

    // THE WHOLE INVOCATION, `--env` INCLUDED, AS ONE UNIT. Asserting the prefix
    // alone leaves the sharpest edge on this path unguarded: delete
    // `--env "$ENVIRONMENT"` and `wrangler deploy` falls back to the TOP-LEVEL
    // `wrangler.toml` instead of `[env.staging]`, so the next staging release
    // deploys over the PRODUCTION Worker — with every test still green, because
    // the prefix survives the deletion. This file's own history is the argument:
    // a blocklist-shaped guard walked past review once already.
    //
    // The step runs wrangler through one helper, `wrangler() { npx --yes "$WRANGLER_SPEC" "$@" … }`,
    // for `deploy`, `versions upload` and `versions deploy`. So the invocation is asserted once
    // in the helper, and `--env "$ENVIRONMENT"` on every call of it.
    expect(
      run,
      `${DEPLOY_WORKERS_REL}: the deploy step's wrangler helper no longer runs ` +
        '`npx --yes "$WRANGLER_SPEC" "$@"` verbatim. Losing `--yes` is the #352 probe failure again',
    ).toContain('npx --yes "$WRANGLER_SPEC" "$@"');
    // Every call takes its config from one array, `--env "$ENVIRONMENT"`. The selection is asserted
    // verbatim, so dropping --env, or a call that skips the array, still fails here.
    expect(
      run,
      `${DEPLOY_WORKERS_REL}: the deploy step no longer chooses its wrangler target verbatim; it must stay ` +
        '`--env "$ENVIRONMENT"`, or a staging release deploys the top-level (production) Worker',
    ).toContain('target=(--env "$ENVIRONMENT")');
    const calls = run.split('\n').filter((line) => /^\s*wrangler (deploy|versions)\b/.test(line));
    const trimmed = calls.map((line) => line.trim());
    expect(
      trimmed,
      `${DEPLOY_WORKERS_REL}: the deploy step no longer runs \`wrangler deploy "\${target[@]}"\` on its own line ` +
        '(the deploy verdict; the dry run carries --dry-run)',
    ).toContain('wrangler deploy "${target[@]}"');
    expect(
      trimmed.map((line) => line.split(' ').slice(0, 3).join(' ')),
      `${DEPLOY_WORKERS_REL}: the deploy step no longer calls versions upload and versions deploy`,
    ).toEqual(expect.arrayContaining(['wrangler versions upload', 'wrangler versions deploy']));
    for (const line of calls) {
      expect(
        line,
        `${DEPLOY_WORKERS_REL}: a wrangler call in the deploy step lost \`"\${target[@]}"\`; it ` +
          'silently retargets the deploy at the top-level wrangler.toml, which for a staging release is ' +
          'the production Worker',
      ).toContain('"${target[@]}"');
      expect(line, `${DEPLOY_WORKERS_REL}: a wrangler call names its own --env or --config`).not.toMatch(
        /--env|--config/,
      );
    }
    expect(
      deploy.env ?? {},
      `${DEPLOY_WORKERS_REL}: the deploy step no longer carries ENVIRONMENT in its env, so ` +
        '`--env "$ENVIRONMENT"` would expand to `--env ""`',
    ).toHaveProperty('ENVIRONMENT');
    expect(
      run,
      `${DEPLOY_WORKERS_REL}: the deploy step passes --no-install, which is what wrangler-action's ` +
        'probe did before it fell back to `npm i wrangler@4` (galanov-and-co/gco-devkit#352)',
    ).not.toContain('--no-install');
    expect(
      deploy.env ?? {},
      `${DEPLOY_WORKERS_REL}: the deploy step no longer carries CLOUDFLARE_API_TOKEN in its env — ` +
        'nothing else authenticates wrangler now that wrangler-action is gone',
    ).toHaveProperty('CLOUDFLARE_API_TOKEN');
  });

  it('carries no hardcoded wrangler version, and no Renovate scaffolding for one', async () => {
    // THE INVERSE OF THE GUARD THIS REPLACED. The old file was asserted to carry
    // EXACTLY ONE `wrangler@<version>` literal; it must now carry NONE. A literal
    // reintroduced anywhere here — in the invocation or in the long comment above
    // it — is a second, unverifiable truth sitting next to the resolved one, and
    // the comment is the copy a reader trusts.
    const contents = await readFile(path.join(DEVKIT_ROOT, DEPLOY_WORKERS_REL), 'utf-8');
    // `wrangler@<major.minor.patch>` ANYWHERE in the file, comments included —
    // this is the exact shape the retired customManager captured, so a literal
    // in the prose is one Renovate would have bumped into a second truth. The
    // narrative `wrangler@4` naming the fallback that caused #352 is not that
    // shape, and must survive: it is the name of the bug.
    const pins = [...contents.matchAll(/wrangler@\d+\.\d+\.\d+/g)].map((match) => match[0]);
    expect(
      pins,
      `${DEPLOY_WORKERS_REL}: carries hardcoded wrangler version pins [${pins.join(', ')}]. ` +
        "The version comes from the consuming repository's lockfile now; a pin here either " +
        'overrides that silently or rots beside it',
    ).toEqual([]);

    // And nothing EXECUTABLE may name a wrangler version at all — not even a
    // bare major. A `run:` block is what deploys; a comment is not.
    const executable = (await compositeSteps(DEPLOY_WORKERS_REL))
      .map((step) => step.run)
      .filter((run): run is string => typeof run === 'string')
      .flatMap((run) => [...run.matchAll(/wrangler@[^"'\s]*/g)].map((match) => match[0]));
    expect(
      executable,
      `${DEPLOY_WORKERS_REL}: a \`run:\` block names a wrangler version literally ` +
        `[${executable.join(', ')}] — the deploy must use the resolved spec and nothing else`,
    ).toEqual([]);

    // And the scaffolding that literal needed must not come back with it: a
    // `customManager` to bump a number that no longer exists, and an
    // `allowedVersions` cap that existed only because nothing else bounded it.
    const preset = JSON.parse(
      await readFile(path.join(DEVKIT_ROOT, 'configs/renovate/default.json'), 'utf-8'),
    ) as {
      packageRules?: { matchDepNames?: string[]; allowedVersions?: string }[];
      customManagers?: { depNameTemplate?: string }[];
    };
    expect(
      (preset.customManagers ?? []).filter((manager) => manager.depNameTemplate === 'wrangler'),
      'configs/renovate/default.json declares a custom manager for wrangler — there is no literal ' +
        'left for it to bump, so it would open pull requests against nothing',
    ).toEqual([]);
    expect(
      (preset.packageRules ?? []).filter(
        (rule) => (rule.matchDepNames ?? []).includes('wrangler') && rule.allowedVersions,
      ),
      'configs/renovate/default.json caps wrangler versions — the cap belonged to the literal. ' +
        "A consumer's own lockfile decides the major now, and its own CI exercises it",
    ).toEqual([]);
  });

  it('the scaffolder emits a wrangler declaration in every importer this action deploys', async () => {
    // THE COUPLING THIS CHANGE CREATES, MADE VISIBLE. The resolver deliberately
    // fails rather than guessing, so a deploy target whose manifest declares no
    // wrangler no longer deploys at all. The two components `deploy-workers`
    // ever receives are the worker and the website (each reusable's `service-path`
    // or `website-path`); both must therefore ship the declaration. Drop it from
    // a template and every project scaffolded afterwards fails its FIRST
    // Cloudflare deploy — which is the last place to discover it.
    for (const template of [
      'templates/components/worker/base/package.json.eta',
      'templates/components/website/package.json.eta',
    ]) {
      const contents = await readFile(path.join(PACKAGE_ROOT, template), 'utf-8');
      expect(
        /"wrangler":\s*"catalog:"/.test(contents),
        `${template}: declares no wrangler. \`deploy-workers\` resolves the version from the ` +
          "deployed importer's lockfile entry and fails loudly when there is none, so a scaffolded " +
          'project without this declaration cannot deploy',
      ).toBe(true);
    }
  });

  it('still installs nothing itself, by shape rather than by spelling', async () => {
    // Three routes exist and all three are closed: a `uses:` of a setup/install
    // composite, a package manager's install verb in a `run:`, and
    // wrangler-action, whose own installer is the original defect. An install
    // here would need GH__CI__PACKAGES_R_TOKEN declared, mapped and passed on the
    // three callers that carry none (see `acceptance/harness/ci-secrets.ts` and
    // `structure-ci-born-compliance.acceptance.test.ts`).
    //
    // `resolve-locked-tool` is not an exception to this: it installs the pnpm
    // lockfile READER, in $RUNNER_TEMP, from its own committed lockfile — never
    // the deployed project's dependencies, and never inside the checkout.
    const steps = await compositeSteps(DEPLOY_WORKERS_REL);
    const usesRefs = steps.map((step) => step.uses).filter((ref): ref is string => typeof ref === 'string');
    expect(
      usesRefs.filter((ref) => ref.includes('wrangler-action')),
      `${DEPLOY_WORKERS_REL}: back on wrangler-action, whose fallback installer cannot parse ` +
        'pnpm `catalog:` specifiers (galanov-and-co/gco-devkit#352)',
    ).toEqual([]);
    expect(
      usesRefs.filter((ref) => /setup-node|setup-node-pnpm|pnpm\/action-setup|actions\/setup-node/.test(ref)),
      `${DEPLOY_WORKERS_REL}: pulled in a Node/pnpm setup action — the only reason to is to install, ` +
        'and this action must not',
    ).toEqual([]);
    const installVerb = /\b(?:pnpm|npm|yarn|bun)\s+(?:add|install|i|ci)\b|\bcorepack\s+enable\b/;
    const installing = steps
      .filter((step) => typeof step.run === 'string' && installVerb.test(step.run))
      .map((step) => step.name ?? '(unnamed)');
    expect(
      installing,
      `${DEPLOY_WORKERS_REL}: these steps run a package-manager install: ${installing.join(', ')} — ` +
        'installing here forces GH__CI__PACKAGES_R_TOKEN onto the three callers that declare none',
    ).toEqual([]);
  });
});

// ---- the closure install (closure.mjs) ---------------------------------------------------------

/**
 * `resolve-locked-tool` with `install: 'true'` installs a tool AND ITS WHOLE CLOSURE from the
 * consumer's lockfile (cf takes its own dependencies by caret, so `npx` of an exact cf would not pin
 * them). The fixture is a pnpm 12 workspace whose `website/web` importer declares cf 1.2.0,
 * `@types/node` (cf's peer) and picocolors (not part of cf's closure), with a dated release-age
 * exception for cf, as a scaffolded SSR website's lockfile holds them. Its files carry prefixed names
 * so no package manager or Renovate takes them for a project; the test lays them out as one.
 *
 * The install itself runs against a stand-in pnpm that records its command line: the real install
 * downloads cf's 450 MB store, which is proved by the evidence run, not on every pull request.
 */
const CLOSURE_SCRIPT = path.join(RESOLVER_DIR, 'closure.mjs');
const SLICE_FIXTURE = path.join(PACKAGE_ROOT, 'acceptance', 'fixtures', 'cf-lockfile-slice');

interface LockfileEntry {
  resolution?: { integrity?: string };
  dependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
}
interface LockfileObject {
  importers: Record<string, { specifiers: Record<string, string>; devDependencies: Record<string, string> }>;
  packages: Record<string, LockfileEntry>;
  patchedDependencies?: Record<string, unknown>;
}
interface ClosureModule {
  sliceLockfile: (
    lockfile: unknown,
    importer: string,
    tool: string,
  ) => { lockfile: LockfileObject; dependencies: Record<string, string>; closure: string[] };
  policyOf: (text: string | undefined) => Record<string, unknown>;
  parsePackageManager: (value: unknown) => { version: string; sha512: string };
  checkTarball: (buffer: Buffer, hex: string) => void;
  checkOutDir: (outDir: string, roots: string[]) => string;
  installClosure: (options: {
    workspaceRoot: string;
    importer: string;
    tool: string;
    outDir: string;
    pnpmDir: string;
  }) => Promise<string>;
}

describe('resolve-locked-tool — the closure install', () => {
  let closure: ClosureModule;
  let readWantedLockfile: (dir: string, options: Record<string, unknown>) => Promise<LockfileObject | null>;
  let fixtureRoot = '';
  let source: LockfileObject;

  beforeAll(async () => {
    // The script imports the reader and `yaml`, which the installed reader tree holds.
    await copyFile(CLOSURE_SCRIPT, path.join(installDir, 'closure.mjs'));
    closure = (await import(pathToFileURL(path.join(installDir, 'closure.mjs')).href)) as ClosureModule;
    ({ readWantedLockfile } = (await import(
      pathToFileURL(path.join(installDir, 'node_modules', READER_PACKAGE, 'lib', 'index.js')).href
    )) as { readWantedLockfile: typeof readWantedLockfile });
    fixtureRoot = await mkdtemp(path.join(tmpdir(), 'gco-closure-fixture-'));
    await mkdir(path.join(fixtureRoot, 'website', 'web'), { recursive: true });
    for (const [from, to] of [
      ['root-manifest.json', 'package.json'],
      ['workspace.pnpm-lock.yaml', 'pnpm-lock.yaml'],
      ['workspace.pnpm-workspace.yaml', 'pnpm-workspace.yaml'],
      ['web-manifest.json', 'website/web/package.json'],
    ] as const) {
      await copyFile(path.join(SLICE_FIXTURE, from), path.join(fixtureRoot, to));
    }
    const read = await readWantedLockfile(fixtureRoot, { ignoreIncompatible: false, wantedVersions: ['9.0'] });
    if (read === null) throw new Error('the fixture lockfile did not read');
    source = read;
  }, 60_000);

  afterAll(async () => {
    if (fixtureRoot !== '') await rm(fixtureRoot, { recursive: true, force: true });
  });

  it('the slice holds exactly cf’s closure, every entry as the lockfile records it', () => {
    const { lockfile, dependencies, closure: walked } = closure.sliceLockfile(source, 'website/web', 'cf');
    // The two roots at their exact versions; the peer suffix stays on the locked reference.
    expect(dependencies).toEqual({ cf: '1.2.0', '@types/node': '26.6.11' });
    expect(lockfile.importers).toEqual({
      '.': {
        specifiers: { cf: '1.2.0', '@types/node': '26.6.11' },
        devDependencies: { cf: '1.2.0(@types/node@26.6.11)', '@types/node': '26.6.11' },
      },
    });
    // Closed: every dependency of every sliced package is in the slice.
    const keys = new Set(Object.keys(lockfile.packages));
    for (const [depPath, entry] of Object.entries(lockfile.packages)) {
      for (const [name, ref] of Object.entries({ ...entry.dependencies, ...entry.optionalDependencies })) {
        // An aliased dependency is recorded as the other package's own `name@version`.
        const at = ref.indexOf('@', 1);
        const paren = ref.indexOf('(');
        const key = at > 0 && (paren === -1 || at < paren) ? ref : `${name}@${ref}`;
        expect(keys.has(key), `${depPath} needs ${key}`).toBe(true);
      }
      // Each entry is the lockfile's own: version and integrity unchanged.
      expect(entry, depPath).toEqual(source.packages[depPath]);
      expect(entry.resolution?.integrity, depPath).toMatch(/^sha512-/);
    }
    // Exactly the walk: 65 packages (every platform variant of the optional binaries), and nothing of the
    // importer's other dependencies.
    expect(walked).toEqual([...keys].sort());
    expect(walked).toHaveLength(65);
    expect(walked).toContain('cf@1.2.0(@types/node@26.6.11)');
    expect(walked.filter((key) => key.startsWith('picocolors@'))).toEqual([]);
  });

  it('a missing tool, or an importer that is not one, fails naming both and offering no fallback', () => {
    expect(() => closure.sliceLockfile(source, 'website/web', 'wrangler')).toThrow(
      "importer 'website/web' declares no 'wrangler' in pnpm-lock.yaml, so it cannot be installed. Add 'wrangler' to that package; there is no fallback version.",
    );
    expect(() => closure.sliceLockfile(source, 'website/admin', 'cf')).toThrow(/'website\/admin' is not a workspace importer/);
  });

  it('a patched package in the closure is refused', () => {
    const patched = { ...source, patchedDependencies: { 'undici-types': { path: 'patches/u.patch', hash: 'x' } } };
    expect(() => closure.sliceLockfile(patched, 'website/web', 'cf')).toThrow(/patches undici-types@.*unpatched/);
  });

  it("the slice carries the consumer's release-age and trust keys, and nothing else of pnpm-workspace.yaml", async () => {
    const text = await readFile(path.join(fixtureRoot, 'pnpm-workspace.yaml'), 'utf-8');
    expect(closure.policyOf(text)).toEqual({ minimumReleaseAge: 10080, minimumReleaseAgeExclude: ['cf@1.2.0'] });
    expect(closure.policyOf('trustPolicy: no-downgrade\ncatalog: {}\n')).toEqual({ trustPolicy: 'no-downgrade' });
    expect(closure.policyOf(undefined)).toEqual({});
  });

  it('pnpm is taken only by an exact version with its sha512, and a tarball must match it', () => {
    const hex = 'a'.repeat(128);
    expect(closure.parsePackageManager(`pnpm@12.27.0+sha512.${hex}`)).toEqual({ version: '12.27.0', sha512: hex });
    for (const value of ['pnpm@12.27.0', 'pnpm@^12.0.0+sha512.' + hex, `npm@11.0.0+sha512.${hex}`, undefined]) {
      expect(() => closure.parsePackageManager(value), String(value)).toThrow(/packageManager/);
    }
    const buffer = Buffer.from('pnpm tarball');
    const sha512 = createHash('sha512').update(buffer).digest('hex');
    expect(() => closure.checkTarball(buffer, sha512)).not.toThrow();
    expect(() => closure.checkTarball(buffer, hex)).toThrow(/not the a+ the repository's packageManager records/);
  });

  it('the output directory must lie under the job temp directory', () => {
    expect(closure.checkOutDir('/runner/_temp/gco-locked-cf', ['/runner/_temp'])).toBe('/runner/_temp/gco-locked-cf');
    for (const outDir of ['/runner/_temp', '/runner/work/repo/gco-locked-cf', '/runner/_temp/../x']) {
      expect(() => closure.checkOutDir(outDir, ['/runner/_temp']), outDir).toThrow(/is not under/);
    }
  });

  it('installs the slice frozen, with no install script, and reuses it within the job', async () => {
    const work = await mkdtemp(path.join(tmpdir(), 'gco-closure-install-'));
    try {
      // A stand-in pnpm, planted where fetchPnpm keeps the checked download: it records its argv and
      // working directory and writes the tool's bin, as an install would.
      const { sha512 } = closure.parsePackageManager(
        (JSON.parse(await readFile(path.join(fixtureRoot, 'package.json'), 'utf-8')) as { packageManager: string })
          .packageManager,
      );
      const pnpmDir = path.join(work, 'gco-pnpm');
      await mkdir(path.join(pnpmDir, 'package', 'bin'), { recursive: true });
      await writeFile(path.join(pnpmDir, '.gco-sha512'), sha512);
      const calls = path.join(work, 'calls.jsonl');
      await writeFile(
        path.join(pnpmDir, 'package', 'bin', 'pnpm.mjs'),
        [
          "import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';",
          `appendFileSync(${JSON.stringify(calls)}, JSON.stringify({ cwd: process.cwd(), args: process.argv.slice(2) }) + '\\n');`,
          "mkdirSync('node_modules/.bin', { recursive: true });",
          "writeFileSync('node_modules/.bin/cf', '');",
        ].join('\n'),
      );
      const outDir = path.join(work, 'gco-locked-cf');
      const options = { workspaceRoot: fixtureRoot, importer: 'website/web', tool: 'cf', outDir, pnpmDir };
      const bin = await closure.installClosure(options);
      expect(bin).toBe(path.join(outDir, 'node_modules', '.bin', 'cf'));

      const recorded = (await readFile(calls, 'utf-8')).trim().split('\n').map((line) => JSON.parse(line) as { cwd: string; args: string[] });
      expect(recorded).toHaveLength(1);
      expect(recorded[0]!.cwd).toBe(await realpath(outDir));
      expect(recorded[0]!.args).toEqual(['install', '--frozen-lockfile', '--ignore-scripts', '--store-dir', path.join(outDir, '.pnpm-store')]);

      // The project the install ran on: the two roots exact, the consumer's packageManager, the
      // release-age policy, and a lockfile holding the env document and exactly the slice.
      const pkg = JSON.parse(await readFile(path.join(outDir, 'package.json'), 'utf-8')) as Record<string, unknown>;
      expect(pkg).toMatchObject({
        private: true,
        devDependencies: { cf: '1.2.0', '@types/node': '26.6.11' },
        packageManager: (JSON.parse(await readFile(path.join(fixtureRoot, 'package.json'), 'utf-8')) as Record<string, unknown>)
          ['packageManager'],
      });
      expect(parseYaml(await readFile(path.join(outDir, 'pnpm-workspace.yaml'), 'utf-8'))).toEqual({
        minimumReleaseAge: 10080,
        minimumReleaseAgeExclude: ['cf@1.2.0'],
      });
      const written = await readFile(path.join(outDir, 'pnpm-lock.yaml'), 'utf-8');
      expect(written.startsWith('---\n'), 'the env document (packageManagerDependencies) comes first').toBe(true);
      expect(written).toContain('packageManagerDependencies');
      const slice = await readWantedLockfile(outDir, { ignoreIncompatible: false, wantedVersions: ['9.0'] });
      expect(Object.keys(slice?.packages ?? {}).sort()).toEqual(closure.sliceLockfile(source, 'website/web', 'cf').closure);

      // A second call in the job with the same slice reuses the install: pnpm does not run again.
      expect(await closure.installClosure(options)).toBe(bin);
      expect((await readFile(calls, 'utf-8')).trim().split('\n')).toHaveLength(1);
    } finally {
      await rm(work, { recursive: true, force: true });
    }
  });

  it('the action installs only on request, from the same reader install, under $RUNNER_TEMP', async () => {
    const steps = await compositeSteps('.github/actions/resolve-locked-tool/action.yml');
    const step = steps.find((s) => s.id === 'closure');
    expect(step, 'resolve-locked-tool has no closure step').toBeDefined();
    expect((step as CompositeStep & { if?: string }).if).toBe("inputs.install == 'true'");
    expect(step!.env).toMatchObject({
      INSTALL_DIR: '${{ steps.install.outputs.dir }}',
      IMPORTER: '${{ inputs.importer }}',
      TOOL: '${{ inputs.tool }}',
    });
    expect(step!.run).toMatch(/OUT_DIR="\$RUNNER_TEMP\/gco-locked-/);
    expect(step!.run).toContain('node "$INSTALL_DIR/closure.mjs"');
    expect(step!.run).not.toContain('GITHUB_WORKSPACE/');
  });
});
