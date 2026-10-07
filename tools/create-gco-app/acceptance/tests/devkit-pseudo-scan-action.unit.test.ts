/**
 * UNIT — the `pseudo-scan` composite action's build step, EXECUTED.
 *
 * WHAT IS GUARDED. `.github/actions/pseudo-scan/action.yml` dry-runs `wrangler deploy` over a built component and
 * scans what it would upload. A dist/ without wrangler's `.wrangler/deploy/config.json` pointer (an artifact, a
 * release archive) needs the Worker config the Astro SSR build wrote: `dist/server/wrangler.json`, or under a frontend
 * `base` `dist/<name>/server/wrangler.json` (decisions.md PD-114). Two written configs are refused rather than one
 * picked by glob order. A miss passes no `--config`, so wrangler reads `wrangler.toml`, whose SSR entry point exists
 * only in the build: wrangler fails ("missing entrypoint after custom build", measured on a based SSR build), and the
 * step fails with it.
 *
 * The dry run's outdir holds every source map wrangler built, uploaded or not, and neither it nor the log says which
 * (measured, wrangler 4.144.0: both are the same with and without `--upload-source-maps`). The upload form wrangler
 * writes to `--outfile` does: it holds an uploaded map as an `application/source-map` part. A map the deploy does not
 * upload is left out of the scan (a comment spelling `/en-XA/`, kept in `sourcesContent`, failed gco-iam's); a map it
 * uploads is scanned, and so is every map when wrangler wrote no form.
 *
 * HOW. The `build` step's `run:` body is taken from `action.yml` and executed verbatim under GitHub's composite
 * `bash` form, with a `pnpm` stand-in on PATH that records its arguments and exits with a chosen code: what is under
 * test is which config the body hands wrangler and which files it leaves for the scan, not wrangler. For the second
 * the stand-in writes what a dry run leaves: an outdir and, where asked, the form.
 *
 * WHY `.unit.test.ts`. It reads `DEVKIT_ROOT` and scaffolds nothing, so the default config runs it on every PR.
 */

import { execFile } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { parse as parseYaml } from 'yaml';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEVKIT_ROOT } from '../harness/devkit-root.js';

const execFileAsync = promisify(execFile);

const ACTION = path.join(DEVKIT_ROOT, '.github/actions/pseudo-scan/action.yml');

interface Step {
  id?: string;
  run?: string;
}

/** What the `pnpm` stand-in leaves behind, as a dry run would: nothing, or an outdir with or without the upload form. */
type Leaves = 'form-without-map' | 'form-with-map' | 'no-form';

interface RunResult {
  readonly code: number;
  readonly stdout: string;
  /** The arguments each `pnpm` call received, one call per line. */
  readonly calls: string[];
  /** The directory the body made for this run (its `dir` output). */
  readonly out: string;
  /** The files under `<out>/outdir` once the body is done, sorted: what the scan step reads. */
  readonly outdir: string[];
}

let scratch: string;
let bin: string;
let body: string;
let scan: string;

// Records its arguments, then exits with $PNPM_EXIT: the body's only external call is `pnpm exec wrangler …`. With
// $WRANGLER_LEAVES it first writes what a dry run leaves in `--outdir` (a script, its source map, a chunk's map and
// wrangler's README.md) and, unless that is `no-form`, the upload form at `--outfile`; only `form-with-map` gives the
// form its `application/source-map` part.
const PNPM_STAND_IN = String.raw`#!/bin/bash
printf "%s\n" "$*" >> "$PNPM_CALLS"
if [[ -n "\${WRANGLER_LEAVES:-}" ]]; then
  while (( $# )); do
    case "$1" in --outdir) outdir="$2" ;; --outfile) outfile="$2" ;; esac
    shift
  done
  mkdir -p "$outdir/chunks"
  touch "$outdir/README.md" "$outdir/index.js" "$outdir/index.js.map" "$outdir/chunks/page.mjs.map"
  if [[ "$WRANGLER_LEAVES" != no-form ]]; then
    printf -- '--b\r\nContent-Disposition: form-data; name="index.js"; filename="index.js"\r\nContent-Type: application/javascript+module\r\n\r\n\r\n' > "$outfile"
  fi
  if [[ "$WRANGLER_LEAVES" == form-with-map ]]; then
    printf -- '--b\r\nContent-Disposition: form-data; name="index.js.map"; filename="index.js.map"\r\nContent-Type: application/source-map\r\n\r\n{}\r\n' >> "$outfile"
  fi
fi
exit "\${PNPM_EXIT:-0}"
`.replaceAll('\\${', '${');

beforeAll(async () => {
  scratch = await mkdtemp(path.join(tmpdir(), 'gco-pseudo-scan-'));
  bin = path.join(scratch, 'bin');
  await mkdir(bin);
  await writeFile(path.join(bin, 'pnpm'), PNPM_STAND_IN, 'utf8');
  await chmod(path.join(bin, 'pnpm'), 0o755);
  const steps = ((parseYaml(await readFile(ACTION, 'utf8')) as { runs?: { steps?: Step[] } }).runs?.steps ?? []);
  const build = steps.find((step) => step.id === 'build');
  if (typeof build?.run !== 'string') {
    throw new Error('pseudo-scan/action.yml: no step with id "build" and a run: body; every cell below would pass vacuously');
  }
  body = build.run;
  scan = steps.find((step) => step.run?.includes('gco-i18n pseudo-scan'))?.run ?? '';
});

afterAll(async () => {
  await rm(scratch, { recursive: true, force: true });
});

/** A component directory holding `files`, the body run in it as the action runs it for `target: wrangler`. */
async function runBuild(files: readonly string[], pnpmExit = 0, leaves?: Leaves): Promise<RunResult> {
  const cwd = await mkdtemp(path.join(scratch, 'component-'));
  for (const file of files) {
    await mkdir(path.dirname(path.join(cwd, file)), { recursive: true });
    await writeFile(path.join(cwd, file), '{}\n', 'utf8');
  }
  const runnerTemp = await mkdtemp(path.join(scratch, 'runner-temp-'));
  const calls = path.join(scratch, `calls-${path.basename(cwd)}`);
  await writeFile(calls, '', 'utf8');
  const script = path.join(scratch, `body-${path.basename(cwd)}.sh`);
  await writeFile(script, body, 'utf8');
  const env = {
    PATH: `${bin}:${process.env['PATH'] ?? ''}`,
    HOME: scratch,
    RUNNER_TEMP: runnerTemp,
    GITHUB_OUTPUT: path.join(runnerTemp, 'github-output'),
    TARGET: 'wrangler',
    WRANGLER_ENV: 'production',
    EXPO_PLATFORM: '',
    PNPM_CALLS: calls,
    PNPM_EXIT: String(pnpmExit),
    ...(leaves === undefined ? {} : { WRANGLER_LEAVES: leaves }),
  };
  let code = 0;
  let stdout: string;
  try {
    ({ stdout } = await execFileAsync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', script], { cwd, env }));
  } catch (error) {
    const failure = error as { code?: number; stdout?: string };
    code = failure.code ?? -1;
    stdout = failure.stdout ?? '';
  }
  const out = /^dir=(.+)$/m.exec(await readFile(env.GITHUB_OUTPUT, 'utf8').catch(() => ''))?.[1] ?? '';
  const outdir = await readdir(path.join(out, 'outdir'), { recursive: true, withFileTypes: true }).catch(() => []);
  return {
    code,
    stdout,
    calls: (await readFile(calls, 'utf8')).split('\n').filter((line) => line !== ''),
    out,
    outdir: outdir
      .filter((entry) => entry.isFile())
      .map((entry) => path.relative(path.join(out, 'outdir'), path.join(entry.parentPath, entry.name)))
      .sort(),
  };
}

/** The `--config` the body passed wrangler, or undefined when it passed none. */
const configOf = (calls: readonly string[]): string | undefined => {
  expect(calls).toHaveLength(1);
  const args = calls[0]!.split(' ');
  expect(args.slice(0, 4)).toEqual(['exec', 'wrangler', 'deploy', '--dry-run']);
  const at = args.indexOf('--config');
  return at === -1 ? undefined : args[at + 1];
};

describe('pseudo-scan action: the Worker config a dry run reads', () => {
  it('a root SSR build: dist/server/wrangler.json', async () => {
    const result = await runBuild(['dist/server/wrangler.json']);
    expect(result.code).toBe(0);
    expect(configOf(result.calls)).toBe('dist/server/wrangler.json');
  });

  it("a frontend built under a base: dist/<name>/server/wrangler.json", async () => {
    const result = await runBuild(['dist/main/server/wrangler.json', 'dist/main/client/index.html']);
    expect(result.code).toBe(0);
    expect(configOf(result.calls)).toBe('dist/main/server/wrangler.json');
    expect(result.stdout).toContain('Using dist/main/server/wrangler.json, the config the build wrote');
  });

  it("wrangler's own pointer wins over a written config", async () => {
    const result = await runBuild(['.wrangler/deploy/config.json', 'dist/main/server/wrangler.json']);
    expect(result.code).toBe(0);
    expect(configOf(result.calls)).toBeUndefined();
  });

  it('a static build writes none: wrangler reads wrangler.toml', async () => {
    const result = await runBuild(['wrangler.toml', 'dist/main/index.html']);
    expect(result.code).toBe(0);
    expect(configOf(result.calls)).toBeUndefined();
  });

  it('two written configs are refused before wrangler runs', async () => {
    for (const files of [
      ['dist/server/wrangler.json', 'dist/main/server/wrangler.json'],
      ['dist/main/server/wrangler.json', 'dist/admin/server/wrangler.json'],
    ]) {
      const result = await runBuild(files);
      expect(result.code, files.join(' ')).toBe(1);
      expect(result.stdout).toContain('::error::the build wrote more than one Worker config');
      expect(result.calls).toEqual([]);
    }
  });

  it('a dry run that fails fails the step', async () => {
    const result = await runBuild(['wrangler.toml'], 1);
    expect(result.code).toBe(1);
    expect(result.stdout).toContain('::error::wrangler deploy --dry-run --env production failed');
  });
});

describe('pseudo-scan action: the source maps a dry run leaves for the scan', () => {
  const EVERY_FILE = ['README.md', 'chunks/page.mjs.map', 'index.js', 'index.js.map'];

  it('the scan step reads the outdir the build step filled', () => {
    expect(scan).toContain('--dir "$OUT/outdir"');
  });

  it('a deploy that uploads no source map: the maps are left out of the scan, the script stays in it', async () => {
    const result = await runBuild(['wrangler.toml'], 0, 'form-without-map');
    expect(result.code).toBe(0);
    expect(result.outdir).toEqual(['README.md', 'index.js']);
    expect(result.calls[0]).toContain(`--outdir ${result.out}/outdir --outfile ${result.out}/upload.form`);
    expect(result.stdout).toContain('Left 2 source map(s) out of the scan');
  });

  it('a deploy that uploads its source maps: they stay in the scan', async () => {
    const result = await runBuild(['wrangler.toml'], 0, 'form-with-map');
    expect(result.code).toBe(0);
    expect(result.outdir).toEqual(EVERY_FILE);
  });

  it('a dry run that wrote no upload form: every map stays in the scan', async () => {
    const result = await runBuild(['wrangler.toml'], 0, 'no-form');
    expect(result.code).toBe(0);
    expect(result.outdir).toEqual(EVERY_FILE);
  });
});
