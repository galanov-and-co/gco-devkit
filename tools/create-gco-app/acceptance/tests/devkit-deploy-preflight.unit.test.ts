/**
 * UNIT — the deploy-docker composite's architecture preflight, EXECUTED.
 *
 * `portfolio/rules/devops/cicd.md` §11 requires a deploy workflow to verify, before
 * deploying, that the image carries an entry for the deploy target's architecture.
 * `.github/actions/deploy-docker` is where that holds for the SSH deploy path,
 * `gco-go-deploy.yml`, which reaches the VPS through this one composite. (The
 * release pipeline's `gco-release-deploy-staging.yml` deploys through the deploy
 * door since hub host plan Phase 41.)
 *
 * WHY EXECUTED RATHER THAN READ. Every property below is a property of what the
 * script DOES:
 *
 *   1. **An amd64-only image and a genuine multi-arch image have the SAME NUMBER
 *      of index entries.** A buildx push adds an attestation manifest the registry
 *      reports as `unknown/unknown`, so the real amd64-only fixture has two
 *      entries and the real `vrt-runner` fixture has two entries. A guard that
 *      compared lengths would pass both. The fixtures inlined here are the shapes
 *      captured from ghcr.io in
 *      `infra/planning/2026/07/20260731-dedicated-github-runners/phase-10-fixture-and-guard-evidence.md`.
 *   2. **An auth failure must not read as a wrong architecture.** `unauthorized`
 *      (no credential) and `denied: denied` (a credential without access) are the
 *      same arm in two wordings, both observed against ghcr.io; a missing manifest
 *      is a third. Each means the architecture is UNKNOWN, not wrong.
 *   3. **A failed preflight runs no deploy command and still removes the key.**
 *      The trap is installed before anything that can fail, and the ordering is
 *      only observable by running it.
 *
 * WHY `.unit.test.ts`. It reads `DEVKIT_ROOT` and generates no scaffold, so under
 * `vitest.acceptance.config.ts` it would run only when someone invoked the
 * acceptance suite by hand. Under the DEFAULT config it gates every PR. Same
 * argument as the sibling `devkit-*.unit.test.ts` files.
 *
 * WHAT THE STUBS REPLACE, AND WHAT THEY DO NOT. `ssh` and `docker` are stubbed —
 * the tests must not reach a VPS or a registry. Everything else is the real
 * thing: the real shipped `deploy.sh` and `verify-image-platform.sh`, real
 * `bash`, real `jq`, real `timeout`, real `mktemp`. The stubs record their argv,
 * so the assertions are on what the scripts actually invoked, not on what they
 * printed. The registry payloads are the real captured manifests.
 */

import { spawnSync } from 'node:child_process';
import { chmod, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { DEVKIT_ROOT } from '../harness/devkit-root.js';

const ACTION_DIR = path.join(DEVKIT_ROOT, '.github/actions/deploy-docker');
const DEPLOY_SH = path.join(ACTION_DIR, 'deploy.sh');
// The guard ships with publish-image, which runs it on each pushed image; deploy.sh calls it there.
const VERIFY_SH = path.join(DEVKIT_ROOT, '.github/actions/publish-image/verify-image-platform.sh');
const ACTION_YML = path.join(ACTION_DIR, 'action.yml');

/**
 * An amd64-only image the organisation published from a buildx push (a package
 * since retired, `sha256:4f334c95…`), as `docker manifest inspect --verbose`
 * reported it: ONE runnable architecture plus one attestation entry. Two entries.
 */
const AMD64_ONLY = JSON.stringify([
  { Ref: 'amd64-leg', Descriptor: { platform: { architecture: 'amd64', os: 'linux' } } },
  { Ref: 'attestation', Descriptor: { platform: { architecture: 'unknown', os: 'unknown' } } },
]);

/**
 * `ghcr.io/galanov-and-co/vrt-runner@sha256:62f9a74f…` — two runnable
 * architectures, no attestation entry. Also two entries.
 */
const MULTI_ARCH = JSON.stringify([
  { Ref: 'amd64-leg', Descriptor: { platform: { architecture: 'amd64', os: 'linux' } } },
  { Ref: 'arm64-leg', Descriptor: { platform: { architecture: 'arm64', os: 'linux' } } },
]);

/**
 * The shape ghcr.io actually returns for a two-platform buildx push with
 * attestations enabled — observed on `ghcr.io/gitleaks/gitleaks:latest`: FOUR
 * entries, two of them `unknown/unknown`. The captured fixtures above carry one
 * attestation entry and none respectively, so without this one nothing exercises
 * the plural wording, and "count them" would be indistinguishable from "assume
 * there is at most one".
 */
const MULTI_ARCH_TWO_ATTESTATIONS = JSON.stringify([
  { Ref: 'amd64-leg', Descriptor: { platform: { architecture: 'amd64', os: 'linux' } } },
  { Ref: 'arm64-leg', Descriptor: { platform: { architecture: 'arm64', os: 'linux' } } },
  { Ref: 'attestation-1', Descriptor: { platform: { architecture: 'unknown', os: 'unknown' } } },
  { Ref: 'attestation-2', Descriptor: { platform: { architecture: 'unknown', os: 'unknown' } } },
]);

/**
 * A descriptor carrying no `platform` key at all. jq does NOT fail on it: it
 * renders the missing object as the literal `null/null` and exits 0, so this
 * entry reaches the membership test looking exactly like an architecture the
 * image does not publish.
 */
const ONE_ENTRY_UNREADABLE = JSON.stringify([
  { Ref: 'amd64-leg', Descriptor: { platform: { architecture: 'amd64', os: 'linux' } } },
  { Ref: 'no-platform-key', Descriptor: { digest: 'sha256:aa' } },
]);

/**
 * A descriptor with an `architecture` but no `os`, and one with an `os` but an
 * `unknown` architecture. Both render with `unknown` in ONE field only, so both
 * matched the attestation arm's globs — which were "unknown" followed by a
 * wildcard, and a wildcard followed by "unknown" — while it sat above the
 * unreadable arm, and were counted as attestations, producing MISSING
 * PLATFORM with no hedge and a message asserting they reported `unknown/unknown`
 * when they had not. The attestation arm is an exact literal now, which is what
 * makes the classification order-independent rather than merely ordered.
 */
const HALF_UNKNOWN_NO_OS = JSON.stringify([
  { Ref: 'amd64-leg', Descriptor: { platform: { architecture: 'amd64', os: 'linux' } } },
  { Ref: 'no-os', Descriptor: { platform: { architecture: 'unknown' } } },
]);

const HALF_UNKNOWN_LINUX = JSON.stringify([
  { Ref: 'amd64-leg', Descriptor: { platform: { architecture: 'amd64', os: 'linux' } } },
  { Ref: 'linux-unknown', Descriptor: { platform: { os: 'linux', architecture: 'unknown' } } },
]);

/** An index with no entries at all. */
const EMPTY_INDEX = JSON.stringify([]);

/** A variant-carrying platform: `linux/arm/v7` compares as `linux/arm`. */
const VARIANT_ARM_V7 = JSON.stringify([
  { Ref: 'v7', Descriptor: { platform: { os: 'linux', architecture: 'arm', variant: 'v7' } } },
]);

/** Every entry unreadable. */
const ALL_ENTRIES_UNREADABLE = JSON.stringify([
  { Ref: 'no-platform-key', Descriptor: { digest: 'sha256:aa' } },
]);

/** A plain (non-index) manifest: `--verbose` reports a single object. */
const SINGLE_ARM64 = JSON.stringify({
  Ref: 'plain',
  Descriptor: { platform: { architecture: 'arm64', os: 'linux' } },
});

interface RunOptions {
  /** What the stubbed remote `uname -m` prints. */
  readonly remoteMachine?: string;
  /** Exit status the stubbed `ssh` returns for the preflight command. */
  readonly preflightStatus?: number;
  /** Payload the stubbed `docker manifest inspect --verbose` prints. */
  readonly manifest?: string;
  /** stderr the stubbed `docker manifest inspect` prints, with exit 1. */
  readonly manifestError?: string;
  /** Environment overrides for the script under test. */
  readonly env?: Readonly<Record<string, string>>;
}

interface RunResult {
  readonly status: number;
  readonly stdout: string;
  readonly stderr: string;
  /** Every stub invocation, one per line. */
  readonly log: readonly string[];
}

const scratchDirs: string[] = [];

async function makeScratch(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), prefix));
  scratchDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(scratchDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

/**
 * Builds the stub `PATH` and runs `script` under it.
 *
 * "The key was removed" is asserted against the path the stubbed `ssh` was
 * actually handed (`-i <path>`), never against a path the test guessed or a
 * directory the test hoped `mktemp` would use: BSD `mktemp` ignores `TMPDIR`, so
 * a scratch-directory-is-empty assertion passes on macOS with the trap deleted.
 * Measured, with the trap removed, before this comment was written.
 */
async function run(script: string, options: RunOptions = {}): Promise<RunResult> {
  const stubDir = await makeScratch('gco-deploy-stubs-');
  const tempDir = await makeScratch('gco-deploy-tmp-');
  const logFile = path.join(stubDir, 'calls.log');
  const manifestFile = path.join(stubDir, 'manifest.json');
  await writeFile(manifestFile, options.manifest ?? MULTI_ARCH);

  // Records the key path AND its mode at the moment ssh was handed it: the mode
  // cannot be checked afterwards, because by then the file must be gone.
  const sshStub = `#!/usr/bin/env bash
key=""
prev=""
for arg in "$@"; do
  if [ "$prev" = "-i" ]; then key="$arg"; fi
  prev="$arg"
done
for command; do :; done
if [ -n "$key" ]; then
  mode="$(stat -c %a "$key" 2>/dev/null || stat -f %Lp "$key" 2>/dev/null || echo unknown)"
  echo "SSH_KEY_FILE $key mode=$mode exists=$([ -f "$key" ] && echo yes || echo no)" >> "${logFile}"
fi
echo "SSH_COMMAND $command" >> "${logFile}"
if [ "$command" = "uname -m" ]; then
  echo "${options.remoteMachine ?? 'aarch64'}"
  exit ${options.preflightStatus ?? 0}
fi
echo "remote deploy output"
exit 0
`;

  const dockerStub = `#!/usr/bin/env bash
echo "DOCKER $*" >> "${logFile}"
if [ "\${1:-}" = "manifest" ]; then
${
  options.manifestError === undefined
    ? `  cat "${manifestFile}"\n  exit 0`
    : `  echo ${JSON.stringify(options.manifestError)} >&2\n  exit 1`
}
fi
exit 0
`;

  await writeFile(path.join(stubDir, 'ssh'), sshStub);
  await chmod(path.join(stubDir, 'ssh'), 0o755);
  await writeFile(path.join(stubDir, 'docker'), dockerStub);
  await chmod(path.join(stubDir, 'docker'), 0o755);

  const result = spawnSync('bash', [script], {
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${stubDir}:${process.env['PATH'] ?? ''}`,
      TMPDIR: tempDir,
      PROJECT_NAME: 'backend-api',
      VERSION: '1.2.3',
      SSH_HOST: 'vps.example.test',
      SSH_USER: 'deploy',
      SSH_KEY: 'PRIVATE-KEY-MATERIAL',
      GITHUB_REPOSITORY: 'galanov-and-co/example-app',
      ...options.env,
    },
  });

  const log = existsSync(logFile)
    ? (await readFile(logFile, 'utf8')).split('\n').filter((line) => line.length > 0)
    : [];

  return {
    status: result.status ?? -1,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
    log,
  };
}

/** Runs the guard directly, with only the image and required platform varying. */
async function runGuard(
  image: string,
  requiredPlatform: string,
  options: RunOptions = {},
): Promise<RunResult> {
  const stubDir = await makeScratch('gco-guard-stubs-');
  const tempDir = await makeScratch('gco-guard-tmp-');
  const logFile = path.join(stubDir, 'calls.log');
  const manifestFile = path.join(stubDir, 'manifest.json');
  await writeFile(manifestFile, options.manifest ?? MULTI_ARCH);

  const dockerStub = `#!/usr/bin/env bash
echo "DOCKER $*" >> "${logFile}"
${
  options.manifestError === undefined
    ? `cat "${manifestFile}"\nexit 0`
    : `echo ${JSON.stringify(options.manifestError)} >&2\nexit 1`
}
`;
  await writeFile(path.join(stubDir, 'docker'), dockerStub);
  await chmod(path.join(stubDir, 'docker'), 0o755);

  const result = spawnSync('bash', [VERIFY_SH, image, requiredPlatform], {
    encoding: 'utf8',
    env: { ...process.env, PATH: `${stubDir}:${process.env['PATH'] ?? ''}`, TMPDIR: tempDir },
  });

  const log = existsSync(logFile)
    ? (await readFile(logFile, 'utf8')).split('\n').filter((line) => line.length > 0)
    : [];

  return { status: result.status ?? -1, stdout: result.stdout ?? '', stderr: result.stderr ?? '', log };
}

const deployCommands = (log: readonly string[]): readonly string[] =>
  log.filter((line) => line.startsWith('SSH_COMMAND ') && !line.endsWith('uname -m'));

/**
 * The key file `ssh` was handed, as it was at that moment.
 *
 * Asserted from the log rather than from the filesystem because by the time the
 * process has exited the file must be gone — which is the point.
 */
function keyFile(log: readonly string[]): { path: string; mode: string } {
  const line = log.find((entry) => entry.startsWith('SSH_KEY_FILE '));
  expect(line, 'ssh was never handed a key file').toBeDefined();
  const match = /^SSH_KEY_FILE (\S+) mode=(\S+) exists=(\S+)$/.exec(line ?? '');
  expect(match, `unparseable key-file record: ${line ?? ''}`).not.toBeNull();
  // Vacuity guard: if the file did not exist when ssh ran, "it is gone now"
  // proves nothing about any cleanup.
  expect(match?.[3], 'the key file did not exist when ssh was invoked').toBe('yes');
  return { path: match?.[1] ?? '', mode: match?.[2] ?? '' };
}

/** The key `ssh` was given no longer exists. */
function expectKeyRemoved(log: readonly string[]): void {
  const key = keyFile(log);
  expect(key.mode, 'the key must be mode 0600 while it exists').toBe('600');
  expect(existsSync(key.path), `key material left behind at ${key.path}`).toBe(false);
}

beforeAll(() => {
  // The scripts require these; a host without them would produce a
  // could-not-run failure that reads like a broken guard.
  for (const tool of ['jq', 'mktemp']) {
    const probe = spawnSync('bash', ['-c', `command -v ${tool}`], { encoding: 'utf8' });
    expect(probe.status, `${tool} must be on PATH for this suite`).toBe(0);
  }
  // Either binary satisfies the guard: GNU coreutils installs as `gtimeout` on a
  // Mac without Homebrew's gnubin on PATH. Requiring `timeout` by name here
  // would redden this file — which gates every PR under the default `pnpm test`
  // — on any such machine.
  const bounded = spawnSync('bash', ['-c', 'command -v timeout || command -v gtimeout'], {
    encoding: 'utf8',
  });
  expect(bounded.status, 'timeout(1) or gtimeout(1) must be on PATH for this suite').toBe(0);
});

describe('deploy-docker composite contract', () => {
  it('declares no image or platform input, and runs the shipped deploy.sh', async () => {
    const action = parseYaml(await readFile(ACTION_YML, 'utf8')) as {
      inputs: Record<string, unknown>;
      runs: { steps: { run?: string; shell?: string }[] };
    };

    // The plan forbids adding an input here: an input would let a caller declare
    // the architecture it wished the deploy target had.
    expect(Object.keys(action.inputs).sort()).toEqual([
      'project-name',
      'ssh-host',
      'ssh-key',
      'ssh-user',
      'version',
    ]);

    const runSteps = action.runs.steps.filter((step) => step.run !== undefined);
    expect(runSteps).toHaveLength(2);
    // The subject of every test below is what the composite actually executes.
    expect(runSteps[0]?.run).toContain('$GITHUB_ACTION_PATH/deploy.sh');
  });
});

describe('verify-image-platform.sh — the architecture guard', () => {
  const IMAGE = 'ghcr.io/galanov-and-co/example-app/backend-api:1.2.3';

  it('is RED on an amd64-only image whose entry count matches a multi-arch one', async () => {
    const result = await runGuard(IMAGE, 'linux/arm64', { manifest: AMD64_ONLY });

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('MISSING PLATFORM linux/arm64');
    expect(result.stderr).toContain('Published: linux/amd64');
    // The attestation entry is named as excluded rather than silently dropped.
    expect(result.stderr).toContain('1 attestation entry/entries');
  });

  it('is GREEN on a multi-arch image with the SAME number of entries', async () => {
    const result = await runGuard(IMAGE, 'linux/arm64', { manifest: MULTI_ARCH });

    expect(result.status).toBe(0);
    expect(result.stdout).toContain('publishes linux/arm64');
    expect(result.stdout).toContain('Published: linux/amd64 linux/arm64');
  });

  it('reads a plain (non-index) manifest through the same path', async () => {
    const green = await runGuard(IMAGE, 'linux/arm64', { manifest: SINGLE_ARM64 });
    expect(green.status).toBe(0);

    const red = await runGuard(IMAGE, 'linux/amd64', { manifest: SINGLE_ARM64 });
    expect(red.status).not.toBe(0);
    expect(red.stderr).toContain('MISSING PLATFORM linux/amd64');
  });

  it.each([
    ['unauthorized', 'unauthorized'],
    ['a credential without access', 'denied: denied'],
  ])('reports %s as an AUTHENTICATION failure, not a wrong architecture', async (_label, said) => {
    const result = await runGuard(IMAGE, 'linux/arm64', { manifestError: said });

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('AUTHENTICATION');
    expect(result.stderr).toContain('UNKNOWN, not wrong');
    expect(result.stderr).not.toContain('MISSING PLATFORM');
  });

  it('reports an absent manifest as MANIFEST_UNKNOWN, not a wrong architecture', async () => {
    const result = await runGuard(IMAGE, 'linux/arm64', {
      manifestError: 'manifest unknown: manifest unknown',
    });

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('MANIFEST_UNKNOWN');
    expect(result.stderr).not.toContain('MISSING PLATFORM');
    expect(result.stderr).not.toContain('AUTHENTICATION');
  });

  it('counts attestation entries rather than assuming there is at most one', async () => {
    // The shape ghcr.io really returns: 4 entries, 2 of them attestations.
    const green = await runGuard(IMAGE, 'linux/arm64', { manifest: MULTI_ARCH_TWO_ATTESTATIONS });
    expect(green.status).toBe(0);
    expect(green.stdout).toContain('Published: linux/amd64 linux/arm64');
    expect(green.stdout).toContain('plus 2 attestation entry/entries');

    const red = await runGuard(IMAGE, 'linux/riscv64', { manifest: MULTI_ARCH_TWO_ATTESTATIONS });
    expect(red.status).not.toBe(0);
    expect(red.stderr).toContain('MISSING PLATFORM linux/riscv64');
    expect(red.stderr).toContain('plus 2 attestation entry/entries');
  });

  it('reports an entry with no platform as UNREADABLE, not as a missing platform', async () => {
    // jq renders the absent platform object as `null/null` and exits 0, so this
    // entry arrives looking exactly like an architecture the image lacks.
    const partial = await runGuard(IMAGE, 'linux/arm64', { manifest: ONE_ENTRY_UNREADABLE });
    expect(partial.status).not.toBe(0);
    expect(partial.stderr).toContain('UNREADABLE MANIFEST');
    expect(partial.stderr).toContain('UNKNOWN, not wrong');
    expect(partial.stderr).not.toContain('MISSING PLATFORM');
    expect(partial.stderr).not.toContain('null/null');

    const total = await runGuard(IMAGE, 'linux/arm64', { manifest: ALL_ENTRIES_UNREADABLE });
    expect(total.status).not.toBe(0);
    expect(total.stderr).toContain('UNREADABLE MANIFEST');
    expect(total.stderr).toContain('no runnable platform entry at all');
  });

  it.each([
    ['no os at all (null/unknown)', HALF_UNKNOWN_NO_OS],
    ['an os but an unknown architecture (linux/unknown)', HALF_UNKNOWN_LINUX],
  ])('treats an entry with %s as UNREADABLE, not as an attestation', async (_label, manifest) => {
    const result = await runGuard(IMAGE, 'linux/arm64', { manifest });

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('UNREADABLE MANIFEST');
    expect(result.stderr).not.toContain('MISSING PLATFORM');
    // The old message asserted these entries "report platform unknown/unknown".
    // They do not, and claiming it is how the hedge went missing.
    expect(result.stderr).not.toContain('attestation entry/entries');
  });

  it('still files a REAL attestation as an attestation — the control', async () => {
    // Same position in the index, same required platform, only both fields
    // unknown instead of one. This row and the two above must disagree, or the
    // classification is not reading what it claims to read.
    const result = await runGuard(IMAGE, 'linux/arm64', { manifest: AMD64_ONLY });

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('MISSING PLATFORM linux/arm64');
    expect(result.stderr).toContain('1 attestation entry/entries');
    expect(result.stderr).not.toContain('UNREADABLE');
  });

  it('refuses an index with no entries at all', async () => {
    const result = await runGuard(IMAGE, 'linux/arm64', { manifest: EMPTY_INDEX });

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('no runnable platform entry at all');
    // Zero entries counted as zero: a here-document feeds an empty string to
    // `read` as one line, which would report "1 entry/entries" for none.
    expect(result.stderr).toContain('0 entry/entries whose platform could not be read');
  });

  it('compares a variant platform as its os/arch', async () => {
    const result = await runGuard(IMAGE, 'linux/arm', { manifest: VARIANT_ARM_V7 });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('publishes linux/arm');
  });

  it('still answers YES definitively when a readable entry matches', async () => {
    // An unreadable sibling makes only the NEGATIVE inconclusive. A find is a
    // find, so this must not become a blanket refusal.
    const result = await runGuard(IMAGE, 'linux/amd64', { manifest: ONE_ENTRY_UNREADABLE });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('publishes linux/amd64');
  });

  it('refuses to assert nothing: no image, and no required platform', async () => {
    const noImage = await runGuard('', 'linux/arm64');
    expect(noImage.status).not.toBe(0);
    expect(noImage.stderr).toContain('no image reference');
    expect(noImage.log).toEqual([]);

    const noPlatform = await runGuard('ghcr.io/x/y:1', '');
    expect(noPlatform.status).not.toBe(0);
    expect(noPlatform.stderr).toContain('no required platform');
    expect(noPlatform.log).toEqual([]);
  });
});

describe('deploy.sh — order of operations', () => {
  it('deploys when the target architecture is published, and removes the key', async () => {
    const result = await run(DEPLOY_SH, { remoteMachine: 'aarch64', manifest: MULTI_ARCH });

    expect(result.status).toBe(0);
    // The image is derived, never passed in.
    expect(result.log).toContain(
      'DOCKER manifest inspect --verbose ghcr.io/galanov-and-co/example-app/backend-api:1.2.3',
    );
    expect(deployCommands(result.log)).toEqual(["SSH_COMMAND deploy.sh 'backend-api' '1.2.3'"]);
    // The key was mode 0600 while it existed, and is gone now.
    expectKeyRemoved(result.log);
  });

  it('checks the architecture the TARGET reports, not a constant', async () => {
    // Same amd64-only image. arm64 target → red; amd64 target → green. Only the
    // machine the preflight discovered differs.
    const onArm = await run(DEPLOY_SH, { remoteMachine: 'aarch64', manifest: AMD64_ONLY });
    expect(onArm.status).not.toBe(0);
    expect(onArm.stderr).toContain('MISSING PLATFORM linux/arm64');
    expect(deployCommands(onArm.log)).toEqual([]);

    const onIntel = await run(DEPLOY_SH, { remoteMachine: 'x86_64', manifest: AMD64_ONLY });
    expect(onIntel.status).toBe(0);
    expect(deployCommands(onIntel.log)).toEqual(["SSH_COMMAND deploy.sh 'backend-api' '1.2.3'"]);
  });

  it('runs NO deploy command and removes the key when the preflight fails', async () => {
    const result = await run(DEPLOY_SH, { preflightStatus: 1 });

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('PREFLIGHT');
    expect(deployCommands(result.log)).toEqual([]);
    // The registry was never consulted either: the order is preflight first.
    expect(result.log.filter((line) => line.startsWith('DOCKER '))).toEqual([]);
    expectKeyRemoved(result.log);
  });

  it('runs NO deploy command and removes the key when the manifest check fails', async () => {
    const result = await run(DEPLOY_SH, { remoteMachine: 'aarch64', manifest: AMD64_ONLY });

    expect(result.status).not.toBe(0);
    expect(deployCommands(result.log)).toEqual([]);
    expectKeyRemoved(result.log);
  });

  it('refuses an unmappable target machine rather than guessing a platform', async () => {
    const result = await run(DEPLOY_SH, { remoteMachine: 'ppc64le' });

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("reports machine 'ppc64le'");
    expect(deployCommands(result.log)).toEqual([]);
    expectKeyRemoved(result.log);
  });

  // Named for what it asserts: no command ran. It does NOT assert that no key
  // file was written — the key's path is only observable through the stubbed
  // `ssh`, and in these rows ssh is never reached.
  it('rejects a bad input before running any command', async () => {
    for (const [name, value] of [
      ['PROJECT_NAME', ''],
      ['VERSION', ''],
      ['SSH_HOST', ''],
      ['SSH_KEY', ''],
      ['PROJECT_NAME', 'evil; rm -rf /'],
      ['VERSION', 'v1$(id)'],
    ] as const) {
      const result = await run(DEPLOY_SH, { env: { [name]: value } });

      expect(result.status, `${name}=${value} must be rejected`).not.toBe(0);
      // Nothing ran at all: validation precedes the key and the preflight.
      expect(result.log).toEqual([]);
    }
  });

  it('never prints the key material', async () => {
    const result = await run(DEPLOY_SH, { remoteMachine: 'aarch64' });
    expect(result.stdout + result.stderr).not.toContain('PRIVATE-KEY-MATERIAL');
  });
});

const WORKFLOW_DIR = path.join(DEVKIT_ROOT, '.github/workflows');

interface Workflow {
  permissions?: Record<string, string>;
  jobs?: Record<string, { steps?: { uses?: string; if?: string }[] }>;
}

async function readWorkflow(file: string): Promise<Workflow> {
  const source = await readFile(path.join(WORKFLOW_DIR, file), 'utf8');
  try {
    return (parseYaml(source) ?? {}) as Workflow;
  } catch (cause) {
    // A broken workflow in devkit's own `.github/` must fail this sweep rather
    // than be skipped — but it should fail naming the file, not with a bare
    // parser message about a line number in an unnamed document.
    throw new Error(`.github/workflows/${file} is not parseable YAML`, { cause });
  }
}

/** A step that runs the deploy-docker composite, cross-repo or locally. */
const usesDeployDocker = (step: { uses?: string }): boolean =>
  /(^|\/)deploy-docker(@|$)/.test(step.uses ?? '');

/**
 * Every workflow that runs the composite, DERIVED by parsing each one.
 *
 * The list used to be written out by hand, which is a claim about the two files
 * named and about nothing else: a third workflow adopting the composite with no
 * GHCR login would have left this green while being exactly the defect the test
 * exists to catch.
 */
async function deployDockerCallers(): Promise<string[]> {
  const files = (await readdir(WORKFLOW_DIR)).filter((name) => /\.ya?ml$/.test(name));
  expect(files.length, 'no workflows were read - the sweep would assert nothing').toBeGreaterThan(0);

  const callers: string[] = [];
  for (const file of files) {
    const workflow = await readWorkflow(file);
    const jobs = Object.values(workflow.jobs ?? {});
    if (jobs.some((job) => (job.steps ?? []).some(usesDeployDocker))) callers.push(file);
  }
  return callers.sort();
}

describe('every deploy-docker caller covers the guard', () => {
  it('is the set of workflows this test believes it covers', async () => {
    // Set EQUALITY, so a new caller fails here rather than passing unexamined.
    // The staging reusable left with hub host plan Phase 41: its docker route deploys through
    // the deploy door (`.github/actions/deploy`), not over SSH.
    expect(await deployDockerCallers()).toEqual(['gco-go-deploy.yml']);
  });

  // WHY THIS ROW IS NOT VACUOUS, AND WHAT KEEPS IT THAT WAY. It iterates a
  // derived set, so an empty set would satisfy it having asserted nothing. Two
  // things prevent that, and NEITHER is redundant with the other: the
  // no-workflows-read refusal inside `deployDockerCallers()`, and the sibling
  // set-equality row above, which pins the derived set to a named list. Delete
  // either and this row can go green against zero callers.
  it('logs in to GHCR and declares packages: read wherever deploy-docker is used', async () => {
    const callers = await deployDockerCallers();
    expect(callers.length, 'no callers were derived - this row would assert nothing').toBeGreaterThan(
      0,
    );

    for (const file of callers) {
      const workflow = await readWorkflow(file);

      // `packages: read` is what lets the built-in token read the manifest of an
      // image this repository itself published.
      expect(workflow.permissions?.['packages'], `${file} permissions`).toBe('read');

      for (const [jobId, job] of Object.entries(workflow.jobs ?? {})) {
        const steps = job.steps ?? [];
        const deployStep = steps.find(usesDeployDocker);
        if (deployStep === undefined) continue;

        const login = steps.find((step) => step.uses?.startsWith('docker/login-action@'));
        expect(login, `${file}:${jobId} uses deploy-docker but never logs in to GHCR`).toBeDefined();
        // A conditional deploy needs a login under the SAME condition — no more
        // (a workers-only release must not touch the registry) and no less.
        expect(login?.if ?? '', `${file}:${jobId} login condition`).toBe(deployStep.if ?? '');
      }
    }
  });
});

describe('the scripts are executable and shipped with the actions', () => {
  it.each([DEPLOY_SH, VERIFY_SH])('%s is present and executable', async (script) => {
    const stats = await stat(script);
    expect(stats.isFile()).toBe(true);
    // The composite invokes them with `bash <script>`, but a non-executable
    // script under `.github/actions` is a trap for anyone running it by hand.
    expect(stats.mode & 0o111).not.toBe(0);
  });
});
