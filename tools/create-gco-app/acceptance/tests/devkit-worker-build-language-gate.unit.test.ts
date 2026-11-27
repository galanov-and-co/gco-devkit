/**
 * The template Worker's build refuses a product whose language gates fail.
 *
 * WHAT. `pnpm build` in a Worker starts with `node ./scripts/build.js bundle`: the Worker's own `i18n:sync`, then the
 * wrangler dry run that bundles the script. The sync compiles each catalog as it finds it and reads no key, so a
 * shipped language without a message (English gained one that was never translated; a language taken back into the
 * product with a hand-written catalog) was built and deployed, and the Worker threw where it formatted that message.
 * The frontend's build refuses the same tree. So `bundle` runs `i18n:check` (`gco-i18n check`) between the two.
 *
 * HOW. The template's `scripts/build.js` is executed as it ships, with a `pnpm` stand-in on PATH that records its
 * arguments and exits with a chosen code for a chosen step. The scripts it names are read from `package.json.eta`.
 * The check's own refusal of such a tree is the run row `build:language-gate:negative` in `run-worker-checks`.
 *
 * WHY `.unit.test.ts`. It reads `DEVKIT_ROOT` and scaffolds nothing, so the default config runs it on every PR.
 */

import { execFile } from 'node:child_process';
import { chmod, copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEVKIT_ROOT } from '../harness/devkit-root.js';

const execFileAsync = promisify(execFile);

const WORKER = path.join(DEVKIT_ROOT, 'tools/create-gco-app/templates/components/worker/base');

// Each through `--if-present`: a Worker without i18n has neither script, and its build skips both.
const SYNC = 'run --if-present i18n:sync';
const CHECK = 'run --if-present i18n:check';
const DRY_RUN = 'exec wrangler deploy --dry-run --env= --outdir dist --metafile=.wrangler/build/meta.json';

// Records its arguments; exits with $FAIL_CODE for the call whose arguments are $FAIL_AT, with 0 for any other.
const PNPM_STAND_IN = String.raw`#!/bin/bash
printf "%s\n" "$*" >> "$PNPM_CALLS"
if [[ "$*" == "\${FAIL_AT:-}" ]]; then exit "\${FAIL_CODE:-1}"; fi
exit 0
`.replaceAll('\\${', '${');

let scratch: string;
let bin: string;

beforeAll(async () => {
  scratch = await mkdtemp(path.join(tmpdir(), 'gco-worker-build-'));
  bin = path.join(scratch, 'bin');
  await mkdir(bin);
  await writeFile(path.join(bin, 'pnpm'), PNPM_STAND_IN, 'utf8');
  await chmod(path.join(bin, 'pnpm'), 0o755);
});

afterAll(async () => {
  await rm(scratch, { recursive: true, force: true });
});

interface BundleResult {
  readonly code: number;
  readonly stderr: string;
  /** The arguments each `pnpm` call received, in order. */
  readonly calls: string[];
}

/** `node ./scripts/build.js bundle` in a fresh component directory; `failAt` is the step the stand-in fails. */
async function bundle(failAt = '', failCode = 1): Promise<BundleResult> {
  const cwd = await mkdtemp(path.join(scratch, 'worker-'));
  await mkdir(path.join(cwd, 'scripts'));
  await copyFile(path.join(WORKER, 'scripts/build.js'), path.join(cwd, 'scripts/build.js'));
  await writeFile(path.join(cwd, 'package.json'), '{ "type": "module" }\n', 'utf8');
  const calls = path.join(cwd, 'pnpm-calls');
  await writeFile(calls, '', 'utf8');
  const env = { PATH: `${bin}:${process.env['PATH'] ?? ''}`, PNPM_CALLS: calls, FAIL_AT: failAt, FAIL_CODE: String(failCode) };
  const read = async (): Promise<string[]> => (await readFile(calls, 'utf8')).split('\n').filter((line) => line !== '');
  try {
    const { stderr } = await execFileAsync(process.execPath, ['./scripts/build.js', 'bundle'], { cwd, env });
    return { code: 0, stderr, calls: await read() };
  } catch (error) {
    const failure = error as { code?: number; stderr?: string };
    return { code: failure.code ?? -1, stderr: failure.stderr ?? '', calls: await read() };
  }
}

describe('template Worker build: the language gates run between the sync and the bundle', () => {
  it('a failing i18n:check ends the build with its exit code, before anything is bundled', async () => {
    // A code no other path of the build produces: a constant in place of the check's own code would not pass.
    const refused = await bundle(CHECK, 4);
    expect(refused).toEqual({ code: 4, stderr: 'Worker build failed at: pnpm run --if-present i18n:check\n', calls: [SYNC, CHECK] });
    // Control: the same build with a passing check goes on to the dry run.
    expect(await bundle()).toEqual({ code: 0, stderr: '', calls: [SYNC, CHECK, DRY_RUN] });
  });

  it('the check reads what the sync built: a failing i18n:sync ends the build before it', async () => {
    expect(await bundle(SYNC, 3)).toEqual({ code: 3, stderr: 'Worker build failed at: pnpm run --if-present i18n:sync\n', calls: [SYNC] });
  });

  it('the scripts the build names: i18n:check is the whole product\'s `gco-i18n check`, and `build` starts with the bundle step', async () => {
    const manifest = await readFile(path.join(WORKER, 'package.json.eta'), 'utf8');
    const script = (name: string): string | undefined => new RegExp(`^ {4}"${name}": "(.*)",?$`, 'm').exec(manifest)?.[1];
    expect(script('i18n:check')).toBe('gco-i18n check --root <%= _productRoot %>');
    expect(script('i18n:sync')).toBe('gco-i18n sync --root <%= _productRoot %> --component <%= it.componentName %>');
    expect(script('build')).toBe(
      'node ./scripts/build.js bundle && pnpm run --if-present i18n:bundle-inputs && node ./scripts/build.js assets',
    );
    // The module type the copy above runs under is the Worker's own.
    expect(manifest).toMatch(/^ {2}"type": "module",$/m);
  });
});
