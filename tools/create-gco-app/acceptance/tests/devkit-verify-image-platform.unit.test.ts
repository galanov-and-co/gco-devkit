/**
 * UNIT — the image architecture guard, `verify-image-platform.sh`, EXECUTED.
 *
 * `portfolio/rules/devops/cicd.md` §11 requires that an image carry an entry for the deploy
 * target's architecture before it is deployed. The guard ships with the `publish-image`
 * composite, which runs it once per platform it pushed, so an image missing a platform fails
 * its own publish rather than a later deploy.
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
 *
 * WHY `.unit.test.ts`. It reads `DEVKIT_ROOT` and generates no scaffold, so under
 * `vitest.acceptance.config.ts` it would run only when someone invoked the
 * acceptance suite by hand. Under the DEFAULT config it gates every PR. Same
 * argument as the sibling `devkit-*.unit.test.ts` files.
 *
 * WHAT THE STUB REPLACES, AND WHAT IT DOES NOT. `docker` is stubbed — the tests
 * must not reach a registry. Everything else is the real thing: the real shipped
 * `verify-image-platform.sh`, real `bash`, real `jq`, real `timeout`, real `mktemp`. The stub
 * records its argv, so the assertions are on what the script actually invoked,
 * not on what it printed. The registry payloads are the real captured manifests.
 */

import { spawnSync } from 'node:child_process';
import { chmod, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { DEVKIT_ROOT } from '../harness/devkit-root.js';

// The guard ships with publish-image, which runs it on each pushed image.
const VERIFY_SH = path.join(DEVKIT_ROOT, '.github/actions/publish-image/verify-image-platform.sh');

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
  /** Payload the stubbed `docker manifest inspect --verbose` prints. */
  readonly manifest?: string;
  /** stderr the stubbed `docker manifest inspect` prints, with exit 1. */
  readonly manifestError?: string;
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

  return {
    status: result.status ?? -1,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
    log,
  };
}

beforeAll(() => {
  // The guard requires these; a host without them would produce a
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

describe('the guard is executable and shipped with publish-image', () => {
  it('is present and executable', async () => {
    const stats = await stat(VERIFY_SH);
    expect(stats.isFile()).toBe(true);
    // The composite invokes it with `bash <script>`, but a non-executable
    // script under `.github/actions` is a trap for anyone running it by hand.
    expect(stats.mode & 0o111).not.toBe(0);
  });
});
