/**
 * UNIT — the setup-browser-cache composite's runner-image alignment guard, EXECUTED.
 *
 * WHAT IS GUARDED. The `gco-runner` image bakes chromium at its own
 * `ARG PLAYWRIGHT_VERSION` and, in the same Dockerfile, points every Playwright
 * download host at a `.invalid` tripwire — deliberately, because the real download
 * path hangs in extraction on that image. So a repository whose `@playwright/test`
 * resolves to a version wanting a different chromium revision has no CDN to fall
 * back to. Measured: gco-iam's `Accessibility Tests` died at `Setup Browser Cache`
 * with `getaddrinfo ENOTFOUND this-repos-chromium-revision-is-not-the-baked-one…`
 * while fetching chromium 1228 against an image baked at 1217. The image's pin and
 * every consumer's pin are coupled, and `assert-baked-browsers.sh` is the
 * declaration of that coupling.
 *
 * WHY EXECUTED RATHER THAN READ. Every property below is a property of what the
 * script DOES, and each one is a way the guard could be green while blind:
 *
 *   1. **Skew fails in BOTH directions.** A consumer ahead of the image and a
 *      consumer behind it are the same defect; a check written as "the image has
 *      at least what it had" would catch only one.
 *   2. **A derivation that comes back empty must REFUSE.** If Playwright ever stops
 *      printing `Install location:`, an empty required-set makes every comparison
 *      vacuously true — the exact shape this initiative keeps re-introducing.
 *   3. **Presence is not completeness.** Playwright treats a component without its
 *      `INSTALLATION_COMPLETE` marker as invalid and re-downloads it, which on this
 *      image means the tripwire. A directory test alone would pass the half-extracted
 *      state the fleet was actually observed holding.
 *   4. **No bake means no coupling.** On a GitHub-hosted runner the download path is
 *      the normal one, and the script must decide that from the browsers path itself
 *      rather than from a runner label.
 *
 * WHAT THE STUBS REPLACE, AND WHAT THEY DO NOT. `pnpm` is stubbed — the test must
 * not install Playwright — and it emits the real `playwright install --dry-run`
 * output shape, captured from `playwright@1.61.1` and `playwright@1.59.1`. The
 * browsers path is a real directory tree. Everything else is the real thing: the
 * real shipped `assert-baked-browsers.sh`, real `bash`, real `find`, real `sed`.
 * The assertions are on exit codes and on what the script printed.
 *
 * WHY `.unit.test.ts`. It reads `DEVKIT_ROOT` and generates no scaffold, so under
 * `vitest.acceptance.config.ts` it would run only when someone invoked the
 * acceptance suite by hand. Under the DEFAULT config it gates every PR. Same
 * argument as the sibling `devkit-*.unit.test.ts` files.
 */

import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile, chmod } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { readFile } from 'node:fs/promises';
import { afterEach, describe, expect, it } from 'vitest';
import { DEVKIT_ROOT } from '../harness/devkit-root.js';

const ACTION_DIR = path.join(DEVKIT_ROOT, '.github/actions/setup-browser-cache');
const ASSERT_SH = path.join(ACTION_DIR, 'assert-baked-browsers.sh');
const ACTION_YML = path.join(ACTION_DIR, 'action.yml');

/** The three components `install --dry-run chromium` names, at chromium 1228 (Playwright 1.61.1). */
const COMPONENTS_1228 = ['chromium-1228', 'ffmpeg-1011', 'chromium_headless_shell-1228'];

/** The same three at chromium 1217 (Playwright 1.59.1) — what the image baked before the bump. */
const COMPONENTS_1217 = ['chromium-1217', 'ffmpeg-1011', 'chromium_headless_shell-1217'];

let sandboxes: string[] = [];

afterEach(async () => {
  await Promise.all(sandboxes.map((dir) => rm(dir, { recursive: true, force: true })));
  sandboxes = [];
});

async function makeSandbox(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'gco-browser-cache-'));
  sandboxes.push(dir);
  return dir;
}

/**
 * A `pnpm` on PATH that prints a `playwright install --dry-run` plan.
 *
 * `planBody` is the raw stdout, so a test can hand the script a plan whose
 * `Install location:` lines are spelled differently, or absent entirely.
 */
async function stubPnpm(sandbox: string, planBody: string, exitCode = 0): Promise<string> {
  const binDir = path.join(sandbox, 'bin');
  await mkdir(binDir, { recursive: true });
  const stub = path.join(binDir, 'pnpm');
  await writeFile(
    stub,
    ['#!/usr/bin/env bash', 'cat <<\'PLAN\'', planBody, 'PLAN', `exit ${exitCode}`, ''].join('\n'),
  );
  await chmod(stub, 0o755);
  return binDir;
}

/** The real shape Playwright prints, with its own indentation and column padding. */
function plan(components: readonly string[], browsersPath: string, gap = '    '): string {
  return components
    .flatMap((component) => [
      `browser: ${component.split('-')[0]}`,
      `  Install location:${gap}${path.join(browsersPath, component)}`,
      `  Download url:${gap}https://cdn.playwright.dev/builds/${component}.zip`,
    ])
    .join('\n');
}

/** Lays down a bake: one directory per component, each carrying Playwright's completeness marker. */
async function bake(
  browsersPath: string,
  components: readonly string[],
  { markers = true }: { markers?: boolean } = {},
): Promise<void> {
  for (const component of components) {
    const dir = path.join(browsersPath, component);
    await mkdir(dir, { recursive: true });
    if (markers) await writeFile(path.join(dir, 'INSTALLATION_COMPLETE'), '');
  }
}

interface RunResult {
  status: number;
  stdout: string;
  stderr: string;
}

function run(
  workingDirectory: string,
  binDir: string,
  browsersPath: string | undefined,
): RunResult {
  const result = spawnSync('bash', [ASSERT_SH, workingDirectory], {
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${binDir}${path.delimiter}${process.env['PATH'] ?? ''}`,
      ...(browsersPath === undefined
        ? { PLAYWRIGHT_BROWSERS_PATH: '' }
        : { PLAYWRIGHT_BROWSERS_PATH: browsersPath }),
    },
  });
  return { status: result.status ?? -1, stdout: result.stdout, stderr: result.stderr };
}

/**
 * The common arrangement: a bake of `baked`, a repository whose Playwright plans
 * for `required`, and the script run against both.
 */
async function scenario(
  baked: readonly string[],
  required: readonly string[],
  options: { markers?: boolean; gap?: string } = {},
): Promise<RunResult> {
  const sandbox = await makeSandbox();
  const browsersPath = path.join(sandbox, 'ms-playwright');
  await mkdir(browsersPath, { recursive: true });
  await bake(browsersPath, baked, { markers: options.markers });
  const binDir = await stubPnpm(sandbox, plan(required, browsersPath, options.gap));
  return run(sandbox, binDir, browsersPath);
}

describe('assert-baked-browsers.sh — runner image vs this repository', () => {
  it('passes when the image ships exactly what the repository plans for', async () => {
    const result = await scenario(COMPONENTS_1228, COMPONENTS_1228);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('OK - the image ships every browser');
  });

  it('fails when the CONSUMER IS AHEAD of the image (catalog bumped, image not rebuilt)', async () => {
    const result = await scenario(COMPONENTS_1217, COMPONENTS_1228);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('PLAYWRIGHT / RUNNER-IMAGE SKEW');
    expect(result.stderr).toContain('chromium-1228');
    expect(result.stderr).toContain('ARG PLAYWRIGHT_VERSION');
  });

  it('fails when the CONSUMER IS BEHIND the image (image bumped, catalog held)', async () => {
    const result = await scenario(COMPONENTS_1228, COMPONENTS_1217);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('PLAYWRIGHT / RUNNER-IMAGE SKEW');
    expect(result.stderr).toContain('chromium-1217');
  });

  it('fails when only the headless shell is skewed, not the full browser', async () => {
    const result = await scenario(
      ['chromium-1228', 'ffmpeg-1011', 'chromium_headless_shell-1217'],
      COMPONENTS_1228,
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('chromium_headless_shell-1228');
  });

  it('fails on a present but INCOMPLETE component (the wedged-extraction state)', async () => {
    const result = await scenario(COMPONENTS_1228, COMPONENTS_1228, { markers: false });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('PLAYWRIGHT / RUNNER-IMAGE SKEW');
  });

  it('accepts the underscore spelling of a component directory as baked', async () => {
    // `chromium_headless_shell-1228` is how playwright-core's registry names it —
    // `${name.replace(/-/g, '_')}-${revision}`. A sweep anchored on `<word>-<digits>`
    // that assumed dashes would report the bake as empty and skip silently.
    const result = await scenario(COMPONENTS_1228, COMPONENTS_1228);
    expect(result.stdout).toContain('chromium_headless_shell-1228');
  });

  it('reads the plan with any column padding Playwright chooses', async () => {
    // Playwright pads `Install location:` to a column; the width is not contractual.
    const oneSpace = await scenario(COMPONENTS_1217, COMPONENTS_1228, { gap: ' ' });
    expect(oneSpace.status).toBe(1);
    expect(oneSpace.stderr).toContain('chromium-1228');

    const wide = await scenario(COMPONENTS_1228, COMPONENTS_1228, { gap: '          ' });
    expect(wide.status).toBe(0);
  });

  it('REFUSES a plan that names no install location rather than passing vacuously', async () => {
    const sandbox = await makeSandbox();
    const browsersPath = path.join(sandbox, 'ms-playwright');
    await mkdir(browsersPath, { recursive: true });
    await bake(browsersPath, COMPONENTS_1228);
    const binDir = await stubPnpm(sandbox, 'browser: chromium\n  Installed at: /somewhere/new');
    const result = run(sandbox, binDir, browsersPath);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("named no 'Install location:'");
  });

  it('REFUSES when the plan itself fails (dependencies not installed)', async () => {
    const sandbox = await makeSandbox();
    const browsersPath = path.join(sandbox, 'ms-playwright');
    await mkdir(browsersPath, { recursive: true });
    await bake(browsersPath, COMPONENTS_1228);
    const binDir = await stubPnpm(sandbox, 'ERR_PNPM_RECURSIVE_EXEC_FIRST_FAIL', 1);
    const result = run(sandbox, binDir, browsersPath);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('could not be derived at all');
  });

  it('is a no-op where there is no bake — unset path, missing path, empty path', async () => {
    const sandbox = await makeSandbox();
    const binDir = await stubPnpm(sandbox, plan(COMPONENTS_1228, '/opt/ms-playwright'));

    const unset = run(sandbox, binDir, undefined);
    expect(unset.status).toBe(0);
    expect(unset.stdout).toContain('unset');

    const missing = run(sandbox, binDir, path.join(sandbox, 'nowhere'));
    expect(missing.status).toBe(0);
    expect(missing.stdout).toContain('does not exist');

    const emptyPath = path.join(sandbox, 'empty');
    await mkdir(emptyPath, { recursive: true });
    const empty = run(sandbox, binDir, emptyPath);
    expect(empty.status).toBe(0);
    expect(empty.stdout).toContain('no baked browser directory');
  });

  it('refuses a working directory that does not exist', async () => {
    const sandbox = await makeSandbox();
    const binDir = await stubPnpm(sandbox, plan(COMPONENTS_1228, '/opt/ms-playwright'));
    const result = run(path.join(sandbox, 'no-such-package'), binDir, undefined);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('no directory at');
  });
});

describe('setup-browser-cache/action.yml — the guard is actually wired, and wired early', () => {
  it('runs the shipped script before the cache restore and before the install', async () => {
    const action = parseYaml(await readFile(ACTION_YML, 'utf8')) as {
      runs: { steps: { name?: string; run?: string; uses?: string }[] };
    };
    const steps = action.runs.steps;

    const guardIndex = steps.findIndex((step) =>
      (step.run ?? '').includes('assert-baked-browsers.sh'),
    );
    const cacheIndex = steps.findIndex((step) => (step.uses ?? '').startsWith('actions/cache@'));
    const installIndex = steps.findIndex((step) =>
      (step.run ?? '').includes('playwright install --with-deps'),
    );

    expect(guardIndex).toBeGreaterThanOrEqual(0);
    expect(cacheIndex).toBeGreaterThan(guardIndex);
    expect(installIndex).toBeGreaterThan(guardIndex);
  });
});
