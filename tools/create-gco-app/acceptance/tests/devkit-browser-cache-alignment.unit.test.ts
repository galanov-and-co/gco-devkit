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
 *   4. **No bake is only harmless where downloads still work.** On a GitHub-hosted
 *      runner the download path is the normal one and there is nothing to enforce; on
 *      the fleet the SAME observation means the bake was lost, and there is no CDN to
 *      recover from it. The script must tell those apart without a runner label — it
 *      does it from the `.invalid` TLD of the image's own download-host ENV — and the
 *      states that produce a missing bake on the fleet are enumerated and executed in
 *      the second suite below.
 *
 * WHAT THE STUBS REPLACE, AND WHAT THEY DO NOT. `pnpm` is stubbed — the test must
 * not install Playwright — and it emits a MODEL of the `playwright install --dry-run`
 * output shape at the 1.59.1 and 1.61.1 component sets, not a transcript of one; the
 * ways a real plan departs from the model (column padding, a component named under two
 * browser headings, a renamed location line) each have their own case below. The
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
import { mkdir, mkdtemp, readdir, rm, writeFile, chmod } from 'node:fs/promises';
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

/**
 * The plan's shape — one `browser:` heading and an indented `Install location:` /
 * `Download url:` pair per component, with Playwright's indentation and column padding.
 *
 * It is a MODEL of that shape, not a transcript: it emits each component exactly once,
 * whereas a real run repeats a component shared between browsers (ffmpeg is named under
 * more than one heading). The repeated case is exercised explicitly below rather than
 * being folded into this helper, so that what is asserted stays visible at the call site.
 */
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

/**
 * The `gco-runner` image's own tripwire, as gco-infra's Dockerfile sets it. The script must
 * NOT recognise it by this string — it tests the `.invalid` TLD — so the tests below also
 * exercise an unrelated `.invalid` host and a real CDN host.
 */
const FLEET_TRIPWIRE =
  'https://this-repos-chromium-revision-is-not-the-baked-one.rebuild-the-gco-runner-image.invalid';

function run(
  workingDirectory: string,
  binDir: string,
  browsersPath: string | undefined,
  {
    downloadHost = '',
    chromiumDownloadHost = downloadHost,
  }: { downloadHost?: string; chromiumDownloadHost?: string } = {},
): RunResult {
  const result = spawnSync('bash', [ASSERT_SH, workingDirectory], {
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${binDir}${path.delimiter}${process.env['PATH'] ?? ''}`,
      // `undefined` removes the variable from the child's environment entirely — the
      // genuinely-unset state, which is not the same observation as the empty string.
      PLAYWRIGHT_BROWSERS_PATH: browsersPath,
      // Always explicit: an ambient download host on the developer's machine must not
      // decide which branch of the script a test exercises.
      PLAYWRIGHT_DOWNLOAD_HOST: downloadHost,
      PLAYWRIGHT_CHROMIUM_DOWNLOAD_HOST: chromiumDownloadHost,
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

  it('enumerates the bake by directory shape, so any component name counts as baked', async () => {
    // The bake side is swept with `find -type d ! -name '.*'` — no name pattern — so a
    // component under any spelling is enumerated. `chromium_headless_shell-1228` is the
    // one that would break a sweep anchored on `<word>-<digits>` with dashes
    // (playwright-core names it `${name.replace(/-/g, '_')}-${revision}`), and a sweep
    // that dropped it would report the bake as EMPTY, which is a refusal or a silent
    // skip depending on the tripwire — so this asserts the exit code as well as the log.
    const result = await scenario(COMPONENTS_1228, COMPONENTS_1228);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('chromium_headless_shell-1228');
    expect(result.stdout).toContain('OK - the image ships every browser');
  });

  it('reads the plan with any column padding Playwright chooses', async () => {
    // Playwright pads `Install location:` to a column; the width is not contractual.
    const oneSpace = await scenario(COMPONENTS_1217, COMPONENTS_1228, { gap: ' ' });
    expect(oneSpace.status).toBe(1);
    expect(oneSpace.stderr).toContain('chromium-1228');

    const wide = await scenario(COMPONENTS_1228, COMPONENTS_1228, { gap: '          ' });
    expect(wide.status).toBe(0);
  });

  it('handles a component the plan names TWICE (ffmpeg appears under two browsers)', async () => {
    // A real `--dry-run` repeats a shared component's `Install location:` line under each
    // browser heading, so the required set is not free of duplicates. A duplicate must
    // change neither verdict: present twice still passes, absent twice still fails.
    const withDuplicate = [...COMPONENTS_1228, 'ffmpeg-1011'];

    const aligned = await scenario(COMPONENTS_1228, withDuplicate);
    expect(aligned.status).toBe(0);
    expect(aligned.stdout).toContain('OK - the image ships every browser');

    const missingFfmpeg = await scenario(
      ['chromium-1228', 'chromium_headless_shell-1228'],
      withDuplicate,
    );
    expect(missingFfmpeg.status).toBe(1);
    expect(missingFfmpeg.stderr).toContain('ffmpeg-1011');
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

  it('is a no-op where there is no bake AND downloads can reach a CDN', async () => {
    // The skip is admitted only on the second half of that condition — see the
    // tripwire suite below, where each of these same three states is fatal.
    const sandbox = await makeSandbox();
    const binDir = await stubPnpm(sandbox, plan(COMPONENTS_1228, path.join(sandbox, 'no-such-bake')));

    const unset = run(sandbox, binDir, undefined);
    expect(unset.status).toBe(0);
    expect(unset.stdout).toContain('unset or empty');

    const missing = run(sandbox, binDir, path.join(sandbox, 'nowhere'));
    expect(missing.status).toBe(0);
    expect(missing.stdout).toContain('is not a directory');

    const emptyPath = path.join(sandbox, 'empty');
    await mkdir(emptyPath, { recursive: true });
    const empty = run(sandbox, binDir, emptyPath);
    expect(empty.status).toBe(0);
    expect(empty.stdout).toContain('holds no browser directory');
  });

  it('still skips when a REAL download host is set (a CDN is not a tripwire)', async () => {
    const sandbox = await makeSandbox();
    const binDir = await stubPnpm(sandbox, plan(COMPONENTS_1228, path.join(sandbox, 'no-such-bake')));
    const result = run(sandbox, binDir, undefined, {
      downloadHost: 'https://cdn.playwright.dev',
    });

    expect(result.status).toBe(0);
    expect(result.stdout).toContain('Nothing to check');
  });

  it('refuses a working directory that does not exist', async () => {
    const sandbox = await makeSandbox();
    const binDir = await stubPnpm(sandbox, plan(COMPONENTS_1228, path.join(sandbox, 'no-such-bake')));
    const result = run(path.join(sandbox, 'no-such-package'), binDir, undefined);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('no directory at');
  });
});

/**
 * THE SKIP IS THE DANGEROUS BRANCH, AND THESE ARE THE STATES THAT REACH IT.
 *
 * "No bake found" was treated as proof of a GitHub-hosted runner. It is not: on the
 * fleet the same observation is produced by an unset or empty browsers path, by a mount
 * masking the bake, by the path being renamed or swallowed by an ancestor mount, by a
 * path this process cannot read, and by components under a naming scheme a future
 * playwright-core adopts. Every one of those was measured exiting 0 while printing the
 * positive claim "this runner bakes no browsers" — the guard failing open in exactly the
 * scenario it was written for.
 *
 * What separates the two is a signal only a tripwired image can carry: a Playwright
 * download host in the `.invalid` TLD, which resolves nowhere by RFC 2606. Under it there
 * is provably no CDN, so a missing bake is fatal rather than irrelevant. The script must
 * derive that from the TLD and not from gco-infra's hostname, so these tests use both the
 * fleet's real tripwire and an unrelated `.invalid` host.
 */
describe('assert-baked-browsers.sh — no bake under a `.invalid` download host is FATAL', () => {
  /**
   * THE PLAN'S PATHS MUST STAY INSIDE THE SANDBOX. In production
   * `PLAYWRIGHT_BROWSERS_PATH` is exported before `install --dry-run` runs, so every
   * `Install location:` Playwright prints is a path INTO the bake under test. A plan
   * spelled against a fixed absolute path is therefore not a faithful model of one, and
   * it makes the fixture read host state: `/opt/ms-playwright` is the `gco-runner`
   * image's own bake path, complete at chromium 1228, so on the fleet the required
   * components all resolved and the script correctly reported no skew. States 1-5 below
   * exit before the plan is ever compared and never noticed; `state 6` is the only one
   * that reaches the comparison, and it failed there and only there.
   *
   * `bakeDirName` names that path relative to the sandbox, and defaults to a directory
   * that is never created — the states that reach the comparison with no bake at all
   * need a plan that resolves nowhere.
   */
  async function noBakeSandbox(
    bakeDirName = 'no-such-bake',
  ): Promise<{ sandbox: string; binDir: string; browsersPath: string }> {
    const sandbox = await makeSandbox();
    const browsersPath = path.join(sandbox, bakeDirName);
    const binDir = await stubPnpm(sandbox, plan(COMPONENTS_1228, browsersPath));
    return { sandbox, binDir, browsersPath };
  }

  function expectRefusal(result: RunResult): void {
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('NO BAKED BROWSERS ON A RUNNER THAT CANNOT DOWNLOAD');
  }

  it('state 1 — PLAYWRIGHT_BROWSERS_PATH unset', async () => {
    const { sandbox, binDir } = await noBakeSandbox();
    expectRefusal(run(sandbox, binDir, undefined, { downloadHost: FLEET_TRIPWIRE }));
  });

  it('state 2 — PLAYWRIGHT_BROWSERS_PATH set to the empty string', async () => {
    const { sandbox, binDir } = await noBakeSandbox();
    expectRefusal(run(sandbox, binDir, '', { downloadHost: FLEET_TRIPWIRE }));
  });

  it('state 3 — the bake path is masked by a mount (an empty directory)', async () => {
    const { sandbox, binDir } = await noBakeSandbox();
    const masked = path.join(sandbox, 'masked');
    await mkdir(masked, { recursive: true });
    expectRefusal(run(sandbox, binDir, masked, { downloadHost: FLEET_TRIPWIRE }));
  });

  it('state 4 — the bake path is gone (ancestor mount, or renamed)', async () => {
    const { sandbox, binDir } = await noBakeSandbox();
    expectRefusal(
      run(sandbox, binDir, path.join(sandbox, 'gone'), { downloadHost: FLEET_TRIPWIRE }),
    );
  });

  it('state 5 — the bake path cannot be READ (a failed measurement, not an empty one)', async () => {
    const { sandbox, binDir } = await noBakeSandbox();
    const unreadable = path.join(sandbox, 'unreadable');
    await bake(unreadable, COMPONENTS_1228);
    await chmod(unreadable, 0o000);
    try {
      // A process running as root reads it anyway, and then there is no unreadable state
      // to assert on. Skip rather than assert something the arrangement did not produce.
      let readable = true;
      try {
        await readdir(unreadable);
      } catch {
        readable = false;
      }
      if (readable) return;

      const result = run(sandbox, binDir, unreadable, { downloadHost: FLEET_TRIPWIRE });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('could not read PLAYWRIGHT_BROWSERS_PATH');
    } finally {
      await chmod(unreadable, 0o755);
    }
  });

  it('state 6 — components under a future naming scheme, none of them the planned ones', async () => {
    // The plan is spelled against THIS path, as an exported PLAYWRIGHT_BROWSERS_PATH makes
    // it in production — see `noBakeSandbox`. This row is the only one in the suite that
    // reaches the component comparison, so it is the only one a plan pointing out of the
    // sandbox could turn green against the host's own bake.
    const { sandbox, binDir, browsersPath: future } = await noBakeSandbox('future');
    // playwright-core names a component `${name.replace(/-/g, '_')}-${revision}` today.
    // Nothing in the script may depend on that: the bake holds directories under a scheme
    // it does not recognise, so the path is NOT empty and the run must not take the
    // no-bake exit — but none of them is a path the plan named, so every required
    // component is missing and the run must be red as a SKEW.
    //
    // The banner is pinned because `status === 1` alone cannot tell the two reds apart.
    // Dropping the bake below turns this into a no-bake REFUSAL, which is also exit 1 and
    // would leave the row green having stopped exercising the comparison entirely.
    await bake(future, ['chromium@1228', 'ffmpeg@1011']);
    const result = run(sandbox, binDir, future, { downloadHost: FLEET_TRIPWIRE });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('PLAYWRIGHT / RUNNER-IMAGE SKEW');
  });

  it('recognises ANY `.invalid` host, not gco-infra\'s hostname', async () => {
    const { sandbox, binDir } = await noBakeSandbox();
    expectRefusal(
      run(sandbox, binDir, undefined, { downloadHost: 'https://something-else.invalid' }),
    );
  });

  it('recognises the per-browser host on its own, with the generic one unset', async () => {
    const { sandbox, binDir } = await noBakeSandbox();
    expectRefusal(
      run(sandbox, binDir, undefined, { chromiumDownloadHost: FLEET_TRIPWIRE }),
    );
  });

  it.each([
    ['a trailing root dot', 'https://x.invalid.'],
    ['trailing whitespace', 'https://x.invalid '],
    ['leading whitespace', ' https://x.invalid'],
    ['the bare TLD', 'invalid'],
  ])('recognises a `.invalid` host spelled with %s', async (_label, host) => {
    // None of these is producible by gco-infra's Dockerfile, but each one used to read
    // as "no tripwire" and turn a broken fleet host back into a silent skip — the exact
    // fail-open this guard exists to remove. Normalised before the suffix test instead.
    const { sandbox, binDir } = await noBakeSandbox();
    expectRefusal(run(sandbox, binDir, undefined, { downloadHost: host }));
  });

  it('does NOT arm on a real CDN host that merely contains the word', async () => {
    const { sandbox, binDir } = await noBakeSandbox();
    const result = run(sandbox, binDir, undefined, {
      downloadHost: 'https://invalid.playwright.dev',
    });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('Nothing to check');
  });

  it('still passes an ALIGNED bake under the tripwire', async () => {
    const sandbox = await makeSandbox();
    const browsersPath = path.join(sandbox, 'ms-playwright');
    await bake(browsersPath, COMPONENTS_1228);
    const binDir = await stubPnpm(sandbox, plan(COMPONENTS_1228, browsersPath));
    const result = run(sandbox, binDir, browsersPath, { downloadHost: FLEET_TRIPWIRE });

    expect(result.status).toBe(0);
    expect(result.stdout).toContain('OK - the image ships every browser');
  });

  it('names the actual download host rather than a copy of it, on a skew', async () => {
    const sandbox = await makeSandbox();
    const browsersPath = path.join(sandbox, 'ms-playwright');
    await bake(browsersPath, COMPONENTS_1217);
    const binDir = await stubPnpm(sandbox, plan(COMPONENTS_1228, browsersPath));
    const result = run(sandbox, binDir, browsersPath, {
      downloadHost: 'https://some-other-tripwire.invalid',
    });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('https://some-other-tripwire.invalid');
  });
});

/**
 * Every `pnpm exec playwright install [<flag>] <browsers>` invocation. A literal pattern,
 * deliberately: building it per flag with `new RegExp` was a dynamic-regexp construction
 * for no gain, since the flag has exactly the two spellings named here — the guard's
 * `--dry-run` and the composite's `--with-deps`.
 *
 * THE FLAG IS OPTIONAL, AND THAT IS THE POINT. Requiring one made this read the FIRST
 * invocation it recognised and ignore any other. A composite that branches — installing
 * flagless where the image already baked the system deps, and `--with-deps` where it did
 * not — then had its fleet branch, the branch every self-hosted Playwright job takes,
 * watched by nothing: widening only that branch's browser list left all three rows below
 * green while the guard measured a narrower set and the cache key described contents it
 * did not hold. Exactly the drift these rows exist to prevent.
 *
 * An unrecognised flag is not silently read as a browser name — `[a-z]` cannot start a
 * `-` — so the invocation goes unmatched and `browsersIn` throws rather than passing.
 */
const INSTALL_INVOCATION =
  /pnpm exec playwright install(?: --(?:dry-run|with-deps))?((?: [a-z][a-z_-]*)+)/g;

/**
 * The browser list a file spells, read off EVERY `pnpm exec playwright install …` in it —
 * not one of them. Sorted, so the comparison is on the SET rather than on the order
 * somebody typed, and every invocation in the file must agree before a list is returned.
 */
const browsersIn = (source: string, label: string): string[] => {
  const lists = [...source.matchAll(INSTALL_INVOCATION)].map((match) =>
    match[1]!.trim().split(/\s+/).sort().join(' '),
  );
  if (lists.length === 0) {
    throw new Error(`no 'pnpm exec playwright install <browsers>' found in ${label}`);
  }

  // EVERY MENTION MUST BE MATCHED, NOT JUST THE ONES THE PATTERN HAPPENS TO FIT.
  // An invocation the pattern does not match is indistinguishable from one that is not
  // there — which is exactly how a whole branch went unwatched. Counting the literal
  // prefix independently of the pattern turns "the pattern stopped fitting" into a
  // failure instead of into silently narrower coverage, and it does so without pinning
  // how many invocations the file is allowed to have.
  //
  // It counts PROSE too, and that is a deliberate false-red rather than a bug: these
  // files are mostly rationale, so a comment naming the command reads to this counter
  // exactly like an invocation it failed to parse, and there is no way to tell them
  // apart without parsing the shell. Erring toward a loud red is the safe direction —
  // the message says so, because the failure is otherwise baffling.
  const mentions = source.split('pnpm exec playwright install').length - 1;
  expect(
    lists.length,
    `${label} spells 'pnpm exec playwright install' ${mentions} time(s) but only ` +
      `${lists.length} matched the browser-list pattern — an unmatched invocation is ` +
      `unwatched, not absent. If the unmatched one is PROSE in a comment rather than a ` +
      `real invocation, reword the comment so it does not spell the command literally`,
  ).toBe(mentions);

  // Each file names the command more than once — an invocation and the message that
  // quotes it, or one invocation per branch. They must not drift from each other either.
  const distinct = [...new Set(lists)];
  expect(
    distinct,
    `every 'pnpm exec playwright install' in ${label} must name the same browsers`,
  ).toHaveLength(1);
  return lists[0]!.split(' ');
};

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
      // `--with-deps` and NOT a bare `playwright install`, even though the flag is
      // optional to INSTALL_INVOCATION below. This substring is the only thing in the
      // file that distinguishes a REAL install from a `--dry-run`, and `--dry-run`
      // installing nothing is a defect that actually shipped — `action.yml` documents
      // the removed `Validate cached browsers` step as "an inert guard that reported
      // success while leaving the job without browsers". `browsersIn` cannot cover it:
      // a `--dry-run chromium` step satisfies it perfectly. A composite that branches
      // on the flag cannot hide from this search either, since it keeps `--with-deps`
      // on the branch that installs system deps and `findIndex` takes the first match.
      (step.run ?? '').includes('playwright install --with-deps'),
    );

    expect(guardIndex).toBeGreaterThanOrEqual(0);
    expect(cacheIndex).toBeGreaterThan(guardIndex);
    expect(installIndex).toBeGreaterThan(guardIndex);
  });

  it('plans for exactly the browsers the install step asks for', async () => {
    // The browser list lives in two files: the guard plans `--dry-run <list>` in the
    // shipped script, and the composite installs `--with-deps <list>`. Only a comment
    // held them together, so widening the install would silently leave the guard
    // measuring a narrower set — a guard that is green about browsers nobody installs.
    // Both lists are read off their own file and compared.
    const planned = browsersIn(await readFile(ASSERT_SH, 'utf8'), 'assert-baked-browsers.sh');
    const installed = browsersIn(await readFile(ACTION_YML, 'utf8'), 'action.yml');

    expect(planned).toEqual(installed);
    expect(planned.length).toBeGreaterThan(0);
  });

  it('keys the cache on exactly the browsers the install step asks for', async () => {
    // THE THIRD COPY OF THE LIST. The cache `key:` ends in literal browser segments
    // after its last `${{ }}` expression. Widening the install without widening those
    // leaves the restored cache claiming contents it does not have — a hit that skips
    // nothing but describes the wrong set, and the version segments above it cannot
    // catch it because they are identical either way.
    const source = await readFile(ACTION_YML, 'utf8');

    const keyLine = source.split('\n').find((line) => /^\s*key:\s*playwright-browsers-/.test(line));
    if (keyLine === undefined) throw new Error("no 'key: playwright-browsers-…' found in action.yml");

    // Everything after the final `}}` is literal text: `-chromium` today.
    const literalTail = keyLine.slice(keyLine.lastIndexOf('}}') + 2);
    const keyed = literalTail.split('-').filter(Boolean).sort();

    const installed = browsersIn(source, 'action.yml');

    expect(keyed).toEqual([...installed].sort());
    expect(keyed.length).toBeGreaterThan(0);
  });
});
