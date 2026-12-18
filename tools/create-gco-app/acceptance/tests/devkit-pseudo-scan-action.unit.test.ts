/**
 * UNIT — the `pseudo-scan` composite action's build and scan steps, EXECUTED.
 *
 * WHAT IS GUARDED. `.github/actions/pseudo-scan/action.yml` dry-runs `wrangler deploy` over a built component and
 * scans what it would upload. A dist/ without wrangler's `.wrangler/deploy/config.json` pointer (an artifact, a
 * release archive) needs the Worker config the Astro SSR build wrote: `dist/server/wrangler.json`, or under a frontend
 * `base` `dist/<name>/server/wrangler.json`. Two written configs are refused rather than one
 * picked by glob order. A miss passes no `--config`, so wrangler reads `wrangler.toml`, whose SSR entry point exists
 * only in the build: wrangler fails ("missing entrypoint after custom build", measured on a based SSR build), and the
 * step fails with it.
 *
 * The script is scanned from the upload form the dry run writes to `--outfile`, the body a deploy sends: every part
 * of it except a part of type `application/source-map`. The outdir is not that body. A `no_bundle` Worker's uploaded
 * map is in the form and not in the outdir; a bundled Worker's maps are in the outdir whether or not they are
 * uploaded (a comment spelling `/en-XA/`, kept in such a map's `sourcesContent`, failed gco-iam's scan); a Text module
 * named `*.map` is uploaded as `text/plain`. A source map is not read because its `sourcesContent` is source text,
 * comments included, that is never executed and never served to a person, and every string of the script it describes
 * is in the script's own part. The outdir is read, whole and source maps included, only where the dry run wrote no
 * form.
 *
 * For an Expo app the body exports one platform's JavaScript bundle with `--no-bytecode`: hermes-compiler ships no linux
 * arm64 `hermesc`, and gco-mobile-ci runs on arm64 (gco-devkit#895).
 *
 * HOW. The `build` and scan steps' `run:` bodies are taken from `action.yml` and executed verbatim under GitHub's
 * composite `bash` form, with a `pnpm` stand-in on PATH that records its arguments. For `pnpm exec wrangler` it
 * exits with a chosen code and, where asked, leaves what a dry run leaves: the outdir, the form (serialized as
 * wrangler serializes it, a FormData through a Response) and the log. `pnpm exec gco-i18n` runs this checkout's
 * `gco-i18n`, so the scan cells assert the scan's own exit code and findings, not the arguments alone.
 *
 * WHY `.unit.test.ts`. It reads `DEVKIT_ROOT` and scaffolds nothing, so the default config runs it on every PR.
 */

import { execFile } from 'node:child_process';
import { chmod, cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { parse as parseYaml } from 'yaml';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEVKIT_ROOT } from '../harness/devkit-root.js';

const execFileAsync = promisify(execFile);

const ACTION = path.join(DEVKIT_ROOT, '.github/actions/pseudo-scan/action.yml');
/** This checkout's `gco-i18n`, built (`prepare`) when the workspace is installed. */
const GCO_I18N = path.join(DEVKIT_ROOT, 'tools/i18n-cli/dist/cli.js');

interface Step {
  id?: string;
  run?: string;
}

interface FormPart {
  readonly name: string;
  /** Without one the part is a plain field, as wrangler writes `metadata`. */
  readonly type?: string;
  readonly content: string;
}

/** What a dry run leaves: the files of its `--outdir` and the parts of its `--outfile` form, if it writes one. */
interface DryRun {
  readonly outdir: Readonly<Record<string, string>>;
  readonly form?: readonly FormPart[];
  /** The dry run's log; by default a debug-level log listing one asset. */
  readonly log?: string;
}

interface RunResult {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
  /** The arguments each `pnpm` call received, one call per line. */
  readonly calls: string[];
  /** The directory the build body made for this run (its `dir` output). */
  readonly out: string;
}

let scratch: string;
let bin: string;
let body: string;
let scan: string;

// Records its arguments. `pnpm exec gco-i18n …` runs this checkout's gco-i18n. `pnpm exec node …` runs node with
// $FAKE_MODULES on NODE_PATH, so the body's config read reaches a `wrangler` that answers as $FAKE_ASSETS says.
// `pnpm exec expo …` records the export's
// EXPO_* variables, one line per call, in $PNPM_CALLS.env, and exits 0. Any other call is the body's
// `pnpm exec wrangler …`: with $DRY_RUN it leaves that directory's outdir in `--outdir`, its upload.form (if it has
// one) at `--outfile` and its log on stdout, then exits with $PNPM_EXIT.
const PNPM_STAND_IN = String.raw`#!/bin/bash
printf "%s\n" "$*" >> "$PNPM_CALLS"
if [[ "\${2:-}" == gco-i18n ]]; then
  shift 2
  exec node "$GCO_I18N" "$@"
fi
if [[ "\${2:-}" == node ]]; then
  shift 2
  NODE_PATH="$FAKE_MODULES" exec node "$@"
fi
if [[ "\${2:-}" == expo ]]; then
  printf "EXPO_PUBLIC_APP_ENV=%s EXPO_OFFLINE=%s EXPO_NO_TELEMETRY=%s\n" "\${EXPO_PUBLIC_APP_ENV-unset}" "\${EXPO_OFFLINE-unset}" "\${EXPO_NO_TELEMETRY-unset}" >> "$PNPM_CALLS.env"
  exit 0
fi
printf "WRANGLER_LOG=%s WRANGLER_WRITE_LOGS=%s\n" "\${WRANGLER_LOG:-}" "\${WRANGLER_WRITE_LOGS:-}" >> "$PNPM_CALLS.env"
if [[ -n "\${DRY_RUN:-}" ]]; then
  while (( $# )); do
    case "$1" in --outdir) outdir="$2" ;; --outfile) outfile="$2" ;; esac
    shift
  done
  cp -R "$DRY_RUN/outdir" "$outdir"
  if [[ -f "$DRY_RUN/upload.form" ]]; then cp "$DRY_RUN/upload.form" "$outfile"; fi
  cat "$DRY_RUN/wrangler.log"
fi
exit "\${PNPM_EXIT:-0}"
`.replaceAll('\\${', '${');

/**
 * The `wrangler` the body's config read reaches: `unstable_readConfig` answers as $FAKE_ASSETS says (`none`; `site`, a
 * Workers Sites bucket and no assets; `shape`, an object without `assets` and `site`; by default a declared assets
 * directory), throws for `throw`, and is missing for `gone`. It records its arguments and options in $PNPM_CALLS.
 */
const FAKE_WRANGLER = `const fs = require('node:fs');
const mode = process.env.FAKE_ASSETS ?? 'declared';
if (mode !== 'gone') {
  exports.unstable_readConfig = (args, options) => {
    fs.appendFileSync(process.env.PNPM_CALLS, 'readConfig ' + JSON.stringify(args) + ' ' + JSON.stringify(options) + '\\n');
    if (mode === 'throw') throw new Error('Could not read file: /nowhere/wrangler.toml');
    if (mode === 'shape') return { name: 'w' };
    if (mode === 'site') return { assets: undefined, site: { bucket: './site', include: [], exclude: [] } };
    return { assets: mode === 'none' ? undefined : { directory: './public' }, site: undefined };
  };
}
`;

beforeAll(async () => {
  scratch = await mkdtemp(path.join(tmpdir(), 'gco-pseudo-scan-'));
  bin = path.join(scratch, 'bin');
  await mkdir(bin);
  await writeFile(path.join(bin, 'pnpm'), PNPM_STAND_IN, 'utf8');
  await mkdir(path.join(scratch, 'modules/wrangler'), { recursive: true });
  await writeFile(path.join(scratch, 'modules/wrangler/index.js'), FAKE_WRANGLER, 'utf8');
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

/** Runs one step's body in `cwd` as the action runs it, the stand-in first on PATH; `TARGET` is `wrangler` unless `env` sets it. */
async function runBody(text: string, cwd: string, env: Readonly<Record<string, string>>): Promise<Pick<RunResult, 'code' | 'stdout' | 'stderr'>> {
  const script = path.join(await mkdtemp(path.join(scratch, 'body-')), 'run.sh');
  await writeFile(script, text, 'utf8');
  const options = { cwd, env: { PATH: `${bin}:${process.env['PATH'] ?? ''}`, HOME: scratch, TARGET: 'wrangler', GCO_I18N, FAKE_MODULES: path.join(scratch, 'modules'), ...env } };
  try {
    const { stdout, stderr } = await execFileAsync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', script], options);
    return { code: 0, stdout, stderr };
  } catch (error) {
    const failure = error as { code?: number; stdout?: string; stderr?: string };
    return { code: failure.code ?? -1, stdout: failure.stdout ?? '', stderr: failure.stderr ?? '' };
  }
}

/**
 * What a fixture file holds: a release build's config (dist/<env>/.../server/wrangler.json) records the environment it
 * was built for, as the adapter writes it (`targetEnvironment`); every other file is `{}`.
 */
const fixtureContent = (file: string): string => {
  const release = /^dist\/(staging|production)\/(?:[^/]+\/)?server\/wrangler\.json$/.exec(file);
  return release ? `${JSON.stringify({ targetEnvironment: release[1] })}\n` : '{}\n';
};

/**
 * A component directory holding `files` (a path, or a path and its content), the build body run in it; `extra` reaches
 * the body and the stand-in.
 */
async function runBuild(
  files: readonly (string | readonly [string, string])[],
  pnpmExit = 0,
  extra: Readonly<Record<string, string>> = {},
): Promise<RunResult> {
  const cwd = await mkdtemp(path.join(scratch, 'component-'));
  for (const entry of files) {
    const [file, content] = typeof entry === 'string' ? [entry, fixtureContent(entry)] : entry;
    await mkdir(path.dirname(path.join(cwd, file)), { recursive: true });
    await writeFile(path.join(cwd, file), content, 'utf8');
  }
  const runnerTemp = await mkdtemp(path.join(scratch, 'runner-temp-'));
  const calls = path.join(runnerTemp, 'pnpm-calls');
  await writeFile(calls, '', 'utf8');
  const env = {
    RUNNER_TEMP: runnerTemp,
    GITHUB_OUTPUT: path.join(runnerTemp, 'github-output'),
    WRANGLER_ENV: 'production',
    EXPO_PLATFORM: '',
    PNPM_CALLS: calls,
    PNPM_EXIT: String(pnpmExit),
    ...extra,
  };
  const result = await runBody(body, cwd, env);
  const out = /^dir=(.+)$/m.exec(await readFile(env.GITHUB_OUTPUT, 'utf8').catch(() => ''))?.[1] ?? '';
  return { ...result, calls: (await readFile(calls, 'utf8')).split('\n').filter((line) => line !== ''), out };
}

const prefixed = (dir: string, files: Readonly<Record<string, string>>): Record<string, string> =>
  Object.fromEntries(Object.entries(files).map(([file, content]) => [`${dir}/${file}`, content]));

/**
 * The action's two steps over what `dryRun` leaves: the build body, then the scan body with the build's `dir`
 * output, as `steps.build.outputs.dir` hands it over. The result is the scan step's, and `calls` its `pnpm` calls.
 */
async function runScan(dryRun: DryRun, extra: Readonly<Record<string, string>> = {}): Promise<RunResult> {
  const left = await mkdtemp(path.join(scratch, 'dry-run-'));
  for (const [file, content] of Object.entries({ 'assets/index.html': '<p>Welcome</p>', ...prefixed('outdir', dryRun.outdir) })) {
    await mkdir(path.dirname(path.join(left, file)), { recursive: true });
    await writeFile(path.join(left, file), content, 'utf8');
  }
  if (dryRun.form !== undefined) {
    const form = new FormData();
    for (const part of dryRun.form) {
      if (part.type === undefined) form.set(part.name, part.content);
      else form.set(part.name, new File([part.content], part.name, { type: part.type }));
    }
    await writeFile(path.join(left, 'upload.form'), Buffer.from(await new Response(form).arrayBuffer()));
  }
  // The lines `gco-i18n pseudo-scan --wrangler-log` reads from a WRANGLER_LOG=debug dry run: the asset upload list.
  const log = dryRun.log ?? `${DEBUG}✨ Read 1 files from the assets directory ${path.join(left, 'assets')}\n/index.html\n`;
  await writeFile(path.join(left, 'wrangler.log'), log, 'utf8');
  const built = await runBuild(['wrangler.toml'], 0, { DRY_RUN: left, ...extra });
  expect(built.code, built.stdout).toBe(0);
  expect(built.calls[0]).toBe(`exec wrangler deploy --dry-run --env production --outdir ${built.out}/outdir --outfile ${built.out}/upload.form`);
  expect(built.calls[1]).toMatch(/^exec node -e /);
  const calls = path.join(built.out, 'scan-pnpm-calls');
  await writeFile(calls, '', 'utf8');
  const result = await runBody(scan, path.dirname(built.out), { OUT: built.out, PNPM_CALLS: calls, ...extra });
  return { ...result, calls: (await readFile(calls, 'utf8')).split('\n').filter((line) => line !== ''), out: built.out };
}

/** The line wrangler writes first at debug level. */
const DEBUG = '\u{1FAB5}  Writing logs to "/home/runner/.config/.wrangler/logs/wrangler.log"\n';

/** The `--config` the body passed wrangler, or undefined when it passed none; the config read after it is not counted. */
const configOf = (allCalls: readonly string[]): string | undefined => {
  const calls = allCalls.filter((call) => call.startsWith('exec wrangler '));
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

  // A release archive (gco-devkit#739): one SSR build per environment. The scan reads WRANGLER_ENV's, never
  // refusing the other as a second config.
  it("a release: dist/<WRANGLER_ENV>/server/wrangler.json, beside the other environment's", async () => {
    const result = await runBuild(['dist/staging/server/wrangler.json', 'dist/production/server/wrangler.json']);
    expect(result.code, result.stdout).toBe(0);
    expect(configOf(result.calls)).toBe('dist/production/server/wrangler.json');
    expect(result.stdout).toContain("Using dist/production/server/wrangler.json, the release's production build");
  });

  it("a release of a website built under a base: dist/<WRANGLER_ENV>/<name>/server/wrangler.json", async () => {
    const result = await runBuild(['dist/staging/main/server/wrangler.json', 'dist/production/main/server/wrangler.json']);
    expect(result.code, result.stdout).toBe(0);
    expect(configOf(result.calls)).toBe('dist/production/main/server/wrangler.json');
  });

  it("two configs in the release's WRANGLER_ENV build are refused before wrangler runs", async () => {
    const result = await runBuild(['dist/production/server/wrangler.json', 'dist/production/main/server/wrangler.json']);
    expect(result.code).toBe(1);
    expect(result.stdout).toContain("::error::the release's production build holds more than one Worker config");
    expect(result.calls).toEqual([]);
  });

  // The scan keeps WRANGLER_ENV's build only if the adapter made it for WRANGLER_ENV (its targetEnvironment), as the
  // upload check and deploy-workers require.
  it.each([
    ['for another environment', '{"targetEnvironment":"staging"}', 'was built for staging, not production'],
    ['without CLOUDFLARE_ENV', '{}', 'was built for no environment (no CLOUDFLARE_ENV), not production'],
  ])('a release build made %s is refused before wrangler runs', async (_label, content, message) => {
    const result = await runBuild([['dist/production/server/wrangler.json', content]]);
    expect(result.code).toBe(1);
    expect(result.stdout).toContain(`::error::dist/production/server/wrangler.json ${message}`);
    expect(result.stdout).toContain('build:release');
    expect(result.calls).toEqual([]);
  });

  // The written config is flattened for the environment it was built for: --env on it renames the Worker
  // <name>-<env>-<env> (wrangler 4.164.0), so a written config is dry-run, and read, with no environment.
  it.each([
    ['dist/production/server/wrangler.json'],
    ['dist/production/main/server/wrangler.json'],
    ['dist/main/server/wrangler.json'],
    ['dist/server/wrangler.json'],
  ])(
    'a written config %s is dry-run and read with no --env',
    async (file) => {
      const result = await runBuild([file]);
      expect(result.code, result.stdout).toBe(0);
      const deploy = result.calls.find((call) => call.startsWith('exec wrangler '))!;
      expect(deploy).toBe(`exec wrangler deploy --dry-run --config ${file} --outdir ${result.out}/outdir --outfile ${result.out}/upload.form`);
      expect(result.calls).toContain(`readConfig {"config":"${file}"} {"hideWarnings":true,"useRedirectIfAvailable":true}`);
    },
  );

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

describe('pseudo-scan action: the script is scanned from the upload form, source maps apart', () => {
  const MODULE = 'application/javascript+module';
  const SOURCE_MAP = 'application/source-map';
  const METADATA: FormPart = { name: 'metadata', content: '{"main_module":"index.js"}' };
  const CLEAN = 'export default {};\n';
  /** A script that serves a pseudo path. */
  const LIVE = 'export default { home: "/ar-XB/live" };\n';
  /** The gco-iam case: a doc comment spells a pseudo path, so the map's sourcesContent holds it and the script does not. */
  const MAP = JSON.stringify({ version: 3, sources: ['../src/index.ts'], sourcesContent: [`/** Routes /en-XA/ away. */\n${CLEAN}`], mappings: 'AAAA' });
  const script = (content: string): FormPart => ({ name: 'index.js', type: MODULE, content });
  const UPLOADED_MAP: FormPart = { name: 'index.js.map', type: SOURCE_MAP, content: MAP };
  /** What wrangler leaves in `--outdir` when it bundles: its README.md, the script and the script's map, uploaded or not. */
  const bundled = (content: string): DryRun['outdir'] => ({ 'README.md': 'written by wrangler', 'index.js': content, 'index.js.map': MAP });
  /** A `no_bundle` Worker's: the script alone; its uploaded map is in the form only. */
  const prebuilt = (content: string): DryRun['outdir'] => ({ 'README.md': 'written by wrangler', 'index.js': content });

  const SHAPES: readonly [string, number, (content: string) => DryRun][] = [
    ['a no_bundle Worker that uploads its map', 1, (content) => ({ outdir: prebuilt(content), form: [METADATA, script(content), UPLOADED_MAP] })],
    ['a bundled Worker without upload_source_maps', 0, (content) => ({ outdir: bundled(content), form: [METADATA, script(content)] })],
    ['a bundled Worker with upload_source_maps', 1, (content) => ({ outdir: bundled(content), form: [METADATA, script(content), UPLOADED_MAP] })],
  ];

  it.each(SHAPES)('%s: its map is not read, its script part is', async (_name, maps, shape) => {
    const clean = await runScan(shape(CLEAN));
    expect({ code: clean.code, stderr: clean.stderr }, clean.stdout).toEqual({ code: 0, stderr: '' });
    expect(clean.calls.at(-1)).toBe(`exec gco-i18n pseudo-scan --wrangler-log ${clean.out}/wrangler.log --upload-form ${clean.out}/upload.form`);
    expect(clean.stdout).toContain(`upload form ${clean.out}/upload.form (${maps} source maps not read): 2 parts, 45 bytes, 0 findings\n`);
    // Control: the same shape with a pseudo path in the script itself.
    const live = await runScan(shape(LIVE));
    expect(live.code, live.stdout).toBe(1);
    expect(live.stderr).toBe(`  upload form ${live.out}/upload.form (${maps} source maps not read): index.js: path-in-text "/ar-XB/"\n`);
  });

  it('a Text module named *.map is an uploaded part of type text/plain: it is read', async () => {
    const tiles = { name: './49d3735a-tiles.map', content: 'region /en-XA/ tiles\n' };
    const outdir = { ...bundled(CLEAN), '49d3735a-tiles.map': tiles.content };
    const text = await runScan({ outdir, form: [METADATA, script(CLEAN), { ...tiles, type: 'text/plain' }] });
    expect(text.code, text.stdout).toBe(1);
    expect(text.stderr).toBe(`  upload form ${text.out}/upload.form (0 source maps not read): ./49d3735a-tiles.map: path-in-text "/en-XA/"\n`);
    // Control: the content type decides, not the name. The same part as a source map is not read.
    const typed = await runScan({ outdir, form: [METADATA, script(CLEAN), { ...tiles, type: SOURCE_MAP }] });
    expect({ code: typed.code, stderr: typed.stderr }, typed.stdout).toEqual({ code: 0, stderr: '' });
  });

  it('a dry run that wrote no upload form: the whole outdir is read, source maps included', async () => {
    // The control is the bundled shape above: the same outdir passes once a form says what the deploy sends.
    const result = await runScan({ outdir: bundled(CLEAN) });
    expect(result.code, result.stdout).toBe(1);
    expect(result.calls.at(-1)).toBe(`exec gco-i18n pseudo-scan --wrangler-log ${result.out}/wrangler.log --dir ${result.out}/outdir`);
    expect(result.stdout).toContain('The dry run wrote no upload form');
    expect(result.stderr).toBe(`  ${result.out}/outdir: index.js.map: path-in-text "/en-XA/"\n`);
  });
});

describe('pseudo-scan action: a Worker that declares no assets (gco-devkit#896)', () => {
  /** A dry run of a Worker with no `[assets]`: wrangler reads no assets directory, so its debug log lists none. */
  const NO_ASSETS_LOG = `${DEBUG}Total Upload: 0.16 KiB / gzip: 0.14 KiB\nNo bindings found.\n--dry-run: exiting now.\n`;
  const METADATA: FormPart = { name: 'metadata', content: '{"main_module":"index.js","bindings":[]}' };
  const dryRun = (script: string, log = NO_ASSETS_LOG): DryRun => ({
    outdir: { 'index.js': script },
    form: [METADATA, { name: 'index.js', type: 'application/javascript+module', content: script }],
    log,
  });
  const CLEAN = 'export default {};\n';
  /** The en-XA sentinel, two U+2063, as a bundler leaves it in UTF-8. */
  const LIVE = 'export const m = "\u2063\u2063[Ŵéļçöɱé]";\n';

  it("passes a clean script, the config read through the product's wrangler for the dry run's env", async () => {
    const result = await runScan(dryRun(CLEAN), { FAKE_ASSETS: 'none' });
    expect(result.code, result.stderr).toBe(0);
    expect(result.calls).toEqual([
      `exec gco-i18n pseudo-scan --wrangler-log ${result.out}/wrangler.log --no-assets --upload-form ${result.out}/upload.form`,
    ]);
    expect(result.stdout).toContain('pseudo-scan: upload: the Worker declares no assets: 0 files');
    const read = (await readFile(path.join(path.dirname(result.out), 'pnpm-calls'), 'utf8')).split('\n');
    // The redirect an Astro build writes to .wrangler/deploy is followed, as the dry run follows it.
    expect(read).toContain('readConfig {"env":"production"} {"hideWarnings":true,"useRedirectIfAvailable":true}');
  });

  it('fails a script that carries the sentinel', async () => {
    const result = await runScan(dryRun(LIVE), { FAKE_ASSETS: 'none' });
    expect(result.code).toBe(1);
    expect(result.stderr).toMatch(/: index\.js: sentinel "UTF-8"\n$/);
  });

  it('exits 2, never passes, when the config read throws, is gone, or answers in another shape', async () => {
    for (const mode of ['throw', 'gone', 'shape']) {
      const result = await runScan(dryRun(CLEAN), { FAKE_ASSETS: mode });
      expect(result.code, mode).toBe(2);
      expect(result.calls[0], mode).not.toContain('--no-assets');
      expect(result.stderr, mode).toMatch(/no "Read N files from the assets directory" line/);
    }
  });

  it('exits 2 on a log that is not debug-level', async () => {
    const result = await runScan(dryRun(CLEAN, NO_ASSETS_LOG.slice(DEBUG.length)), { FAKE_ASSETS: 'none' });
    expect(result.code).toBe(2);
    expect(result.stderr).toMatch(/is not a WRANGLER_LOG=debug log/);
  });

  it('a Workers Sites bucket is not "no assets": the bucket is uploaded, so a log without an assets line exits 2', async () => {
    const result = await runScan(dryRun(CLEAN), { FAKE_ASSETS: 'site' });
    expect(result.code).toBe(2);
    expect(result.calls[0]).not.toContain('--no-assets');
  });

  it('the dry run writes its debug log file, so the debug-level line the scan keys on is there', async () => {
    const result = await runScan(dryRun(CLEAN), { FAKE_ASSETS: 'none', WRANGLER_WRITE_LOGS: 'false' });
    expect(result.code, result.stderr).toBe(0);
    const env = await readFile(path.join(path.dirname(result.out), 'pnpm-calls.env'), 'utf8');
    expect(env).toBe('WRANGLER_LOG=debug WRANGLER_WRITE_LOGS=true\n');
  });

  it('a dry run that wrote no upload form is not told --no-assets: the outdir is no stand-in for the form, so it exits 2', async () => {
    const result = await runScan({ outdir: { 'index.js': CLEAN }, log: NO_ASSETS_LOG }, { FAKE_ASSETS: 'none' });
    expect(result.code).toBe(2);
    expect(result.stdout).toContain('The dry run wrote no upload form');
    expect(result.calls[0]).toBe(`exec gco-i18n pseudo-scan --wrangler-log ${result.out}/wrangler.log --dir ${result.out}/outdir`);
    expect(result.stderr).toMatch(/no "Read N files from the assets directory" line/);
  });

  it('a Worker that declares assets is not told otherwise: a log without the line exits 2', async () => {
    const result = await runScan(dryRun(CLEAN), { FAKE_ASSETS: 'declared' });
    expect(result.code).toBe(2);
    expect(result.calls[0]).not.toContain('--no-assets');
  });
});

describe('pseudo-scan action: an Expo export is JavaScript, not Hermes bytecode', () => {
  // hermes-compiler's only linux `hermesc` is an x86-64 ELF, and gco-mobile-ci runs on arm64, so a bytecode export dies
  // there ("hermesc: 1: Syntax error: word unexpected (expecting ")")", gco-devkit#895, gco-devkit#1311). The scan reads
  // text: Metro writes the sentinel as `\u2063`.
  it.each(['ios', 'android'])('%s: a production export with --no-bytecode, into the scanned directory', async (platform) => {
    const result = await runBuild(['app.config.ts'], 0, { TARGET: 'expo', EXPO_PLATFORM: platform });
    expect(result.code, result.stdout).toBe(0);
    expect(result.calls).toEqual([`exec expo export --clear --no-bytecode --platform ${platform} --output-dir ${result.out}/export`]);
    // A production export: only under EXPO_PUBLIC_APP_ENV=production do the pseudo catalogs resolve to nothing.
    const recorded = await readFile(path.join(path.dirname(result.out), 'pnpm-calls.env'), 'utf8');
    expect(recorded).toBe('EXPO_PUBLIC_APP_ENV=production EXPO_OFFLINE=1 EXPO_NO_TELEMETRY=1\n');
  });

  it('a platform other than ios or android is refused before expo runs', async () => {
    const result = await runBuild(['app.config.ts'], 0, { TARGET: 'expo', EXPO_PLATFORM: 'web' });
    expect(result.code).toBe(1);
    expect(result.stdout).toContain("::error::expo-platform must be ios or android, got 'web'");
    expect(result.calls).toEqual([]);
  });
});

/**
 * A Vite-built website deploys a Build Output with `cf deploy --prebuilt`, whose dry run prints only an asset count, so
 * the build body picks the Build Output and runs nothing, and the scan runs `gco-i18n pseudo-scan --build-output`. The
 * tree is the cf-build-output fixture (`astro build --mode <env>`'s shape, with gco-i18n sync's `.assetsignore`).
 */
describe('pseudo-scan action: a Build Output', () => {
  const FIXTURE = path.join(DEVKIT_ROOT, 'tools/create-gco-app/acceptance/fixtures/cf-build-output');

  /** A component holding `trees` (destination → fixture environment), the build body run in it. */
  async function buildWith(trees: Readonly<Record<string, string>>, extra: Readonly<Record<string, string>> = {}): Promise<RunResult & { cwd: string }> {
    // Real: bash's $PWD is the resolved directory (macOS's temp directory sits behind /var → /private/var).
    const cwd = await realpath(await mkdtemp(path.join(scratch, 'cf-component-')));
    for (const [to, env] of Object.entries(trees)) await cp(path.join(FIXTURE, env), path.join(cwd, to), { recursive: true });
    const runnerTemp = await mkdtemp(path.join(scratch, 'runner-temp-'));
    const calls = path.join(runnerTemp, 'pnpm-calls');
    await writeFile(calls, '', 'utf8');
    const env = { RUNNER_TEMP: runnerTemp, GITHUB_OUTPUT: path.join(runnerTemp, 'github-output'), WRANGLER_ENV: 'production', EXPO_PLATFORM: '', PNPM_CALLS: calls, ...extra };
    const result = await runBody(body, cwd, env);
    const out = /^dir=(.+)$/m.exec(await readFile(env.GITHUB_OUTPUT, 'utf8').catch(() => ''))?.[1] ?? '';
    return { ...result, calls: (await readFile(calls, 'utf8')).split('\n').filter((line) => line !== ''), out, cwd };
  }

  async function scanOf(built: RunResult): Promise<RunResult> {
    const calls = path.join(built.out, 'scan-pnpm-calls');
    await writeFile(calls, '', 'utf8');
    const result = await runBody(scan, path.dirname(built.out), { OUT: built.out, PNPM_CALLS: calls });
    return { ...result, calls: (await readFile(calls, 'utf8')).split('\n').filter((line) => line !== ''), out: built.out };
  }

  it("a release: dist/<WRANGLER_ENV>/ beside the other environment's, scanned clean with no wrangler run", async () => {
    const built = await buildWith({ 'dist/staging': 'staging', 'dist/production': 'production' });
    expect(built.code, built.stdout + built.stderr).toBe(0);
    expect(built.calls).toEqual([]);
    expect(await readFile(path.join(built.out, 'build-output'), 'utf8')).toBe(`${built.cwd}/dist/production\n`);
    const scanned = await scanOf(built);
    expect(scanned.code, scanned.stdout + scanned.stderr).toBe(0);
    expect(scanned.calls.at(-1)).toBe(`exec gco-i18n pseudo-scan --build-output ${built.cwd}/dist/production`);
    expect(scanned.stdout).toContain('(1 ignored)');
  });

  it('a release under a base: dist/<WRANGLER_ENV>/<name>/', async () => {
    const built = await buildWith({ 'dist/production/main': 'production' });
    expect(built.code).toBe(0);
    expect(await readFile(path.join(built.out, 'build-output'), 'utf8')).toBe(`${built.cwd}/dist/production/main\n`);
  });

  it('a pull-request build: .cloudflare/output/v1/, whatever mode built it', async () => {
    const built = await buildWith({ '.cloudflare/output/v1': 'staging' });
    expect(built.code).toBe(0);
    expect(await readFile(path.join(built.out, 'build-output'), 'utf8')).toBe(`${built.cwd}/.cloudflare/output/v1\n`);
  });

  it('a release tree built in another mode, or two in one environment, is refused before anything runs', async () => {
    const crossed = await buildWith({ 'dist/production': 'staging' });
    expect(crossed.code).toBe(1);
    expect(crossed.stdout).toContain('::error::dist/production was built in mode staging, not production');
    const two = await buildWith({ 'dist/production/a': 'production', 'dist/production/b': 'production' });
    expect(two.code).toBe(1);
    expect(two.stdout).toContain('holds more than one Build Output');
    expect([...crossed.calls, ...two.calls]).toEqual([]);
  });

  it('skips a cf website another job of the run scanned, and nothing else', async () => {
    const skipped = await buildWith({}, { BUILD_OUTPUT_SCANNED: 'true' });
    await writeFile(path.join(skipped.cwd, 'cloudflare.config.ts'), 'export default {};\n');
    const again = await runBody(body, skipped.cwd, {
      RUNNER_TEMP: path.dirname(skipped.out),
      GITHUB_OUTPUT: path.join(path.dirname(skipped.out), 'github-output-2'),
      WRANGLER_ENV: 'production',
      EXPO_PLATFORM: '',
      PNPM_CALLS: path.join(path.dirname(skipped.out), 'pnpm-calls'),
      BUILD_OUTPUT_SCANNED: 'true',
    });
    expect(again.code, again.stdout + again.stderr).toBe(0);
    expect(again.stdout).toContain('scanned in the job whose build left it: not scanned again');
    const out = /^dir=(.+)$/m.exec(await readFile(path.join(path.dirname(skipped.out), 'github-output-2'), 'utf8'))![1]!;
    const scanned = await scanOf({ ...skipped, out });
    expect(scanned.code).toBe(0);
    expect(scanned.calls).toEqual([]);
    expect(scanned.stdout).toContain('Skipped');
    // Without cloudflare.config.ts the input changes nothing: a release Build Output is still scanned.
    const release = await buildWith({ 'dist/production': 'production' }, { BUILD_OUTPUT_SCANNED: 'true' });
    expect(await readFile(path.join(release.out, 'build-output'), 'utf8')).toBe(`${release.cwd}/dist/production\n`);
  });

  it('gco-website-ci scans a cf website in Build Website, where its Build Output is, and Lint Checks skips it', async () => {
    const workflow = parseYaml(await readFile(path.join(DEVKIT_ROOT, '.github/workflows/gco-website-ci.yml'), 'utf8')) as {
      jobs: Record<string, { steps?: { name?: string; if?: string; uses?: string; with?: Record<string, string> }[] }>;
    };
    const build = (workflow.jobs['build_website']?.steps ?? []).find((step) => step.uses?.includes('/.github/actions/pseudo-scan@'));
    expect(build?.if?.replace(/\s+/g, ' ').trim()).toBe(
      "inputs.enable-pseudo-scan && hashFiles(format('{0}/cloudflare.config.ts', inputs.website-path)) != ''",
    );
    expect(build?.with).toEqual({ 'working-directory': '${{ inputs.website-path }}', target: 'wrangler' });
    const lint = (workflow.jobs['lint_checks']?.steps ?? []).find((step) => step.uses?.includes('/.github/actions/pseudo-scan@'));
    expect(lint?.with?.['build-output-scanned']).toBe('true');
  });

  it('fails naming the pseudo page a Build Output without .assetsignore would upload', async () => {
    const built = await buildWith({ 'dist/production': 'production' });
    await rm(path.join(built.cwd, 'dist/production/workers/default/assets/.assetsignore'));
    const scanned = await scanOf(built);
    expect(scanned.code).toBe(1);
    expect(scanned.stderr).toContain('en-XA/index.html: path "en-XA"');
  });
});
