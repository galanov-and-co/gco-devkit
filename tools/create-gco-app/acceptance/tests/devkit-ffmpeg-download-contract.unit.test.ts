/**
 * UNIT — no CI install downloads the ffmpeg binary (gco-devkit#1140).
 *
 * WHAT IS GUARDED. Every scaffolded root, and this repo's `tools/capture-animation`, brings
 * `ffmpeg-static`. Its install script fetches a ~25 MB binary from GitHub releases with a 30 s
 * timeout, and when GitHub is slow that one download fails the whole `pnpm install`: six jobs
 * across three repositories on 2026-11-08. No CI job runs ffmpeg, so CI sets the package's own
 * `FFMPEG_BIN` setting to an existing file, which makes the script skip the download.
 *
 * THREE HALVES, each able to lapse on its own:
 *   - `setup-node-pnpm` exports FFMPEG_BIN, and keeps a value a job already set. Run, not read.
 *   - every job or composite here whose `run:` calls `pnpm install`, `pnpm i`, `pnpm add` or this
 *     repo's install wrapper `node ci-install.mjs` without `--ignore-scripts` on one line, after only the `-C`/`--dir`/`--filter`/`-F`
 *     options and `-r`/`-w` flags, has FFMPEG_BIN in effect, through `setup-node-pnpm` or an
 *     `env:` of its own. A new install path of that shape that has neither goes red. Not
 *     covered: other options before the command (`pnpm --silent install`), a command split
 *     with a backslash, and an install behind a script or inside a Dockerfile. The value is
 *     not pinned: a job that runs ffmpeg may name a real binary.
 *   - ffmpeg-static itself still honours FFMPEG_BIN: it resolves to the named file, and its
 *     install script skips the download. An upstream release that dropped the setting turns
 *     this red instead of turning CI flaky again.
 *
 * WHY `.unit.test.ts`. It reads devkit's own `.github/**` and one installed package, and
 * generates no scaffold, so it gates every PR under the default config.
 */

import { spawnSync } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { afterAll, describe, expect, it } from 'vitest';
import { DEVKIT_ROOT } from '../harness/devkit-root.js';

interface Step {
  name?: string;
  uses?: string;
  run?: string;
  env?: Record<string, unknown>;
}

interface Job {
  env?: Record<string, unknown>;
  steps?: Step[];
}

const SETUP_NODE_PNPM = path.join(DEVKIT_ROOT, '.github/actions/setup-node-pnpm/action.yml');
const WORKFLOWS_DIR = path.join(DEVKIT_ROOT, '.github/workflows');
const ACTIONS_DIR = path.join(DEVKIT_ROOT, '.github/actions');
const SKIP_STEP = 'Skip the ffmpeg-static binary download';
/** The file every FFMPEG_BIN default names. It must exist where CI runs, or the skip is void. */
const STAND_IN = '/usr/bin/false';

const tempDirs: string[] = [];
afterAll(async () => {
  await Promise.all(tempDirs.map((dir) => rm(dir, { recursive: true, force: true })));
});

const readYaml = async <T>(file: string): Promise<T> =>
  parseYaml(await readFile(file, 'utf8')) as T;

const setsFfmpegBin = (env: Record<string, unknown> | undefined): boolean =>
  typeof env?.['FFMPEG_BIN'] === 'string' && env['FFMPEG_BIN'] !== '';

const isSetupNodePnpm = (step: Step): boolean =>
  /(^\.\/|^galanov-and-co\/gco-devkit\/)\.github\/actions\/setup-node-pnpm(@|$)/.test(
    step.uses ?? '',
  );

/**
 * A pnpm command that runs install scripts: `install`, its alias `i`, or `add`, after any of the
 * `-C`/`--dir`/`--filter`/`-F` options (spaced or `=`) and `-r`/`-w` flags, unless the same line
 * passes `--ignore-scripts`.
 */
const INSTALL_COMMAND =
  /\bpnpm(?:\s+(?:(?:-C|--dir|--filter|-F)(?:\s+|=)\S+|-r|--recursive|-w|--workspace-root))*\s+(?:install|i|add)(?=\s|$|[;&|)])([^\n]*)/g;

/** This repo's CI install wrapper (`ci-install.mjs`), which runs `pnpm install` with its arguments. */
const CI_INSTALL_COMMAND = /\bnode\s+(?:\.\/)?ci-install\.mjs(?=\s|$|[;&|)])([^\n]*)/g;

const runsInstallScripts = (script: string): boolean =>
  [...script.matchAll(INSTALL_COMMAND), ...script.matchAll(CI_INSTALL_COMMAND)].some(
    (match) => !/--ignore-scripts\b/.test(match[1] ?? ''),
  );

const runsPnpmInstall = (step: Step): boolean => runsInstallScripts(step.run ?? '');

/** Names of the install steps that run with no FFMPEG_BIN in effect. */
const uncoveredInstalls = (steps: Step[], inherited: boolean): string[] => {
  let covered = inherited;
  const uncovered: string[] = [];
  for (const step of steps) {
    if (isSetupNodePnpm(step)) covered = true;
    if (runsPnpmInstall(step) && !covered && !setsFfmpegBin(step.env)) {
      uncovered.push(step.name ?? '(unnamed step)');
    }
  }
  return uncovered;
};

describe('setup-node-pnpm exports FFMPEG_BIN', () => {
  const runStep = async (presetFfmpegBin: string | undefined): Promise<string> => {
    const action = await readYaml<{ runs: { steps: Step[] } }>(SETUP_NODE_PNPM);
    const step = action.runs.steps.find((candidate) => candidate.name === SKIP_STEP);
    expect(step?.run, `no "${SKIP_STEP}" step in setup-node-pnpm`).toBeTypeOf('string');

    const dir = await mkdtemp(path.join(os.tmpdir(), 'ffmpeg-skip-'));
    tempDirs.push(dir);
    const githubEnv = path.join(dir, 'github-env');
    const env: NodeJS.ProcessEnv = { PATH: process.env['PATH'], GITHUB_ENV: githubEnv };
    if (presetFfmpegBin !== undefined) env['FFMPEG_BIN'] = presetFfmpegBin;

    const result = spawnSync('bash', ['-e', '-c', step!.run!], { env, encoding: 'utf8' });
    expect(result.status, result.stderr).toBe(0);
    return readFile(githubEnv, 'utf8');
  };

  it('points FFMPEG_BIN at an existing file when the job set none', async () => {
    expect(await runStep(undefined)).toBe(`FFMPEG_BIN=${STAND_IN}\n`);
  });

  it("keeps a job's own FFMPEG_BIN, so a job that runs ffmpeg can bring one", async () => {
    expect(await runStep('/opt/ffmpeg/bin/ffmpeg')).toBe('FFMPEG_BIN=/opt/ffmpeg/bin/ffmpeg\n');
  });
});

describe('the install matcher', () => {
  it.each([
    ['pnpm install --frozen-lockfile', true],
    ['node ci-install.mjs --frozen-lockfile', true],
    ['node ci-install.mjs --frozen-lockfile --ignore-scripts', false],
    ['node ci-install.mjs.bak', false],
    ['pnpm i', true],
    ['pnpm add left-pad', true],
    ['pnpm add --ignore-scripts left-pad', false],
    ['pnpm install --ignore-scripts', false],
    ['pnpm -C packages/i18n install', true],
    ['pnpm --dir packages/i18n install', true],
    ['pnpm --dir=packages/i18n i', true],
    ['pnpm --filter @galanov-and-co/i18n install', true],
    ['pnpm --filter=@galanov-and-co/i18n... add zod', true],
    ['pnpm -F web -r install', true],
    ['pnpm install --frozen-lockfile --filter "@galanov-and-co/i18n..."', true],
    ['cd probe && pnpm install', true],
    ['pnpm run install-hooks', false],
    ['pnpm exec playwright install chromium', false],
    ['pnpm -C tools/i18n-cli bench', false],
    ['echo "run pnpm installer"', false],
  ])('%j runs install scripts: %s', (script, expected) => {
    expect(runsInstallScripts(script)).toBe(expected);
  });
});

describe('every devkit install path runs with FFMPEG_BIN in effect', () => {
  it('covers every job in .github/workflows that runs pnpm install', async () => {
    const files = (await readdir(WORKFLOWS_DIR)).filter((name) => /\.ya?ml$/.test(name));
    const uncovered: string[] = [];
    let installs = 0;

    for (const file of files) {
      const workflow = await readYaml<{
        env?: Record<string, unknown>;
        jobs?: Record<string, Job>;
      }>(path.join(WORKFLOWS_DIR, file));
      for (const [id, job] of Object.entries(workflow.jobs ?? {})) {
        const steps = job.steps ?? [];
        installs += steps.filter(runsPnpmInstall).length;
        const inherited = setsFfmpegBin(workflow.env) || setsFfmpegBin(job.env);
        for (const name of uncoveredInstalls(steps, inherited)) {
          uncovered.push(`${file} ${id}: ${name}`);
        }
      }
    }

    expect(
      installs,
      'no `pnpm install` step was found at all; the scan read nothing',
    ).toBeGreaterThan(0);
    expect(uncovered).toEqual([]);
  });

  it('covers every composite under .github/actions that runs pnpm install', async () => {
    const uncovered: string[] = [];
    let installs = 0;
    for (const dir of await readdir(ACTIONS_DIR)) {
      let action: { runs?: { steps?: Step[] } };
      try {
        action = await readYaml(path.join(ACTIONS_DIR, dir, 'action.yml'));
      } catch {
        continue;
      }
      installs += (action.runs?.steps ?? []).filter(runsPnpmInstall).length;
      for (const name of uncoveredInstalls(action.runs?.steps ?? [], false)) {
        uncovered.push(`${dir}: ${name}`);
      }
    }
    expect(installs, 'no composite runs `pnpm install`; the scan read nothing').toBeGreaterThan(0);
    expect(uncovered).toEqual([]);
  });
});

describe('ffmpeg-static honours FFMPEG_BIN', () => {
  it('names a file that exists on this runner', async () => {
    // ffmpeg-static skips only when FFMPEG_BIN is an existing file; a missing one is where it
    // downloads TO. /bin/false is absent on macOS, which is why the stand-in is /usr/bin/false.
    expect((await stat(STAND_IN)).isFile()).toBe(true);
  });

  it('resolves to the FFMPEG_BIN file and skips the download', async () => {
    const requireFromCapture = createRequire(
      path.join(DEVKIT_ROOT, 'tools/capture-animation/package.json'),
    );
    const packageDir = path.dirname(requireFromCapture.resolve('ffmpeg-static/package.json'));

    // A fresh file, never the package's own binary: where an install did download that binary,
    // the script reports "installed already" with no FFMPEG_BIN at all, so the skip alone would
    // pass whether or not the setting is honoured. The resolved path is what proves it.
    const dir = await mkdtemp(path.join(os.tmpdir(), 'ffmpeg-bin-'));
    tempDirs.push(dir);
    const standIn = path.join(dir, 'ffmpeg');
    await writeFile(standIn, '');

    // 192.0.2.1 is TEST-NET-1 (RFC 5737). Were the setting ignored, the script would try to
    // download from it: a fast refusal exits 1, and a hang is killed at the 15 s bound with a
    // null status. Either fails the assertion, which wants status 0 and "installed already".
    const env = {
      PATH: process.env['PATH'],
      FFMPEG_BIN: standIn,
      FFMPEG_BINARIES_URL: 'http://192.0.2.1',
    };
    const resolved = spawnSync(process.execPath, ['-p', `require(${JSON.stringify(packageDir)})`], {
      env,
      encoding: 'utf8',
      timeout: 15_000,
    });
    const install = spawnSync(process.execPath, [path.join(packageDir, 'install.js')], {
      env,
      encoding: 'utf8',
      timeout: 15_000,
    });

    expect(
      {
        resolved: resolved.stdout,
        installStatus: install.status,
        installStdout: install.stdout,
      },
      resolved.stderr + install.stderr,
    ).toEqual({
      resolved: `${standIn}\n`,
      installStatus: 0,
      installStdout: 'ffmpeg is installed already.\n',
    });
  });
});
