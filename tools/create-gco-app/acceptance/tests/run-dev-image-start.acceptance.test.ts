/**
 * run — a dev image starts on its build's install after a warm-cache rebuild whose context carries a newer
 * `package.json` mtime with the same content.
 *
 * A re-clone, a second worktree and a branch switch all move a `package.json` mtime forward without changing it.
 * BuildKit keys a COPY on content, so the install layer stays cached with its older validation stamp, while the
 * component's later `COPY <component>/` re-runs when anything else in the directory changed, carrying the new
 * mtime. pnpm 11 then finds the manifest newer than `node_modules` before the CMD's `pnpm run`/`exec` and
 * reinstalls as `node`, which cannot write /app: the Worker exited at start (seen in a full acceptance run, after a prebuild).
 * Every Node image turns that check off (`pnpm_config_verify_deps_before_run=false`).
 *
 * Per Node image the row builds, sets the component's `package.json` mtime to now with its content unchanged, adds
 * one file beside it, rebuilds, and starts it; the Worker and the website must answer HTTP. Only the Worker row
 * proves the defect on its own: it also reads the stale stamp out of its image, so it cannot pass on a build that
 * never produced it. The website re-links after its COPY, so its image does not hold that state; its row shows
 * only that it starts, and counts toward the fix with the static test that every Node image sets the ENV
 * (`src/toolchain-alignment.test.ts`).
 *
 * The Postgres migration image (`postgres-migrate-main`) is outside the defect: its final stage is Alpine with the
 * Go `migrate` binary, and the pnpm install happens only in a build stage. Its row proves that premise instead. In
 * the built image `migrate` resolves on PATH, and neither `node` nor `pnpm` does, and there is no
 * `/app/node_modules` or package `package.json`. A revert to a Node-based migration image fails that probe. The row
 * then runs the image's entrypoint, `migrate up` with the service's `--schemas`, as the dev stack runs it: after
 * `postgres-main` is healthy and `schemas-main` has created the schemas. It reads the URL from its mounted secret
 * and takes the database's session lock before it reads any schema, so it needs the database even when there is
 * nothing to apply; the starter's schemas have no migration yet, so it skips each one under the lock and exits 0.
 * `postgres-main` publishes a free loopback port, never the host's 5432.
 */

import { readFile, utimes, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  composeBuildEnv,
  IMAGE_FILE_HOOK_TIMEOUT_MS,
  reserveImageFile,
  cleanupDir,
  copyScaffold,
  freeLoopbackPort,
  liveStackProjectName,
  loadSharedScaffolds,
  prepareLiveStack,
  requireCapabilities,
  requireTier,
  runCommand,
  stopLiveStack,
  Tier,
  type CommandResult,
  WITHOUT_NODE_MODULES,
} from '../harness/index.js';

const gate = requireTier(Tier.Run);
const dockerGate = requireCapabilities('docker');
const skip = gate.skip || dockerGate.skip;
const skipReason = (gate.skip ? gate.reason : dockerGate.reason) ?? '';

interface DevImage {
  readonly service: string;
  /** The directory the image copies after its install, relative to the project root. */
  readonly dir: string;
  /** The URL the started image answers inside its container. */
  readonly url: string;
}

const IMAGES: readonly DevImage[] = [
  { service: 'worker-api', dir: 'edge/workers/api', url: 'http://127.0.0.1:8787/edge/api/health' },
  { service: 'website-main', dir: 'website/main', url: 'http://127.0.0.1:4321/' },
];

const MIGRATE_SERVICE = 'postgres-migrate-main';
const MIGRATE_BARE = 'migration image: migrate on PATH; no node, pnpm, node_modules or package.json';

/**
 * Exits 1 naming what it found when the migration image holds a Node runtime or an install: `node` or `pnpm` on
 * PATH, `/app/node_modules`, or the database package's `package.json`. Exits 2 when `migrate` is not on PATH (not
 * the migration image). Prints `MIGRATE_BARE` only when it reached the end.
 */
const MIGRATE_BARE_PROBE = [
  'command -v migrate >/dev/null || { echo "migrate is not on PATH: not the migration image"; exit 2; }',
  'found=""',
  'for bin in node pnpm; do p=$(command -v "$bin") && found="$found $bin=$p"; done',
  'for f in /app/node_modules /app/server/postgres/main/package.json; do [ -e "$f" ] && found="$found $f"; done',
  'if [ -n "$found" ]; then echo "migration image holds:$found"; exit 1; fi',
  `echo ${JSON.stringify(MIGRATE_BARE)}`,
].join('\n');

/**
 * One image build's bound. The Worker row passed in 351 to 524 s for both of its builds and the start, yet on a loaded
 * fleet runner its first build alone ran past 600 s: its install ran cold (177 s) and the build was still exporting
 * the image when it was cut off. 15 minutes clears every measured build with room for a loaded runner, and still ends
 * a hung build with its log long before the job's own timeout.
 */
const BUILD_TIMEOUT_MS = 15 * 60_000;

/** A Node image row: two builds at their bound, then the start (up to two minutes) and the reads around it. */
const IMAGE_ROW_TIMEOUT_MS = 2 * BUILD_TIMEOUT_MS + 5 * 60_000;

describe('run — dev images start after a warm rebuild with a newer package.json mtime [run]', () => {
  let projectDir: string;
  let project: string | undefined;
  /** postgres-main's host port: a free loopback port, so the row never needs the host's 5432. */
  let postgresPort: string;
  /**
   * The ID of every image {@link build} loaded. Compose's `down --rmi local` removes only images Compose built itself,
   * and a rebuild moves the tag to the new image, so the first build's image is reachable only by its ID.
   */
  const loadedImages = new Set<string>();

  const compose = async (args: string[], timeout = 10 * 60_000): Promise<CommandResult> =>
    runCommand('docker', ['compose', '-p', project!, '-f', 'compose.yaml', '-f', 'compose.acceptance.yaml', ...args], {
      cwd: projectDir,
      timeout,
      env: { COMPOSE_BAKE: 'false', HOST_POSTGRES_MAIN_PORT: postgresPort, ...(await composeBuildEnv()) },
    });

  /**
   * Builds `service` from the same compose files with bake, and loads it under `<project>-<service>`, the name
   * `compose up` and `run` use, so neither rebuilds it.
   *
   * Not `compose build`: Compose loads every image with bake's `type=docker` output and gzip layers, and has no
   * setting to change that. Compressing the website image's 4 GB of layers took 295 to 332 s on busy CI runners, and
   * the first build ran out of its bound with the tarball still unsent (gco-devkit#1359). zstd loads the same image in a
   * fraction of that: on a laptop, the website's export and send took 186 s with gzip, 122 s uncompressed, and 65 s
   * with zstd. Uncompressed was also 2 GB larger on disk.
   */
  const build = async (service: string): Promise<void> => {
    const env: Record<string, string> = { HOST_POSTGRES_MAIN_PORT: postgresPort, ...(await composeBuildEnv()) };
    // The npmrc secret is a file outside the build context, which bake reads only when granted.
    const npmrc = env['NPMRC_PATH'] ?? process.env['NPMRC_PATH'] ?? path.join(homedir(), '.npmrc');
    const result = await runCommand(
      'docker',
      [
        'buildx', 'bake', '-f', 'compose.yaml', '-f', 'compose.acceptance.yaml', '--progress', 'plain',
        `--allow=fs.read=${npmrc}`,
        '--set', `${service}.tags=${project!}-${service}`,
        '--set', `${service}.output=type=docker,compression=zstd`,
        service,
      ],
      { cwd: projectDir, timeout: BUILD_TIMEOUT_MS, env },
    );
    const loaded = await runCommand('docker', ['image', 'inspect', '--format', '{{.Id}}', `${project!}-${service}`], {
      cwd: projectDir,
      timeout: 60_000,
    });
    // Before the assertions: a build that failed after its load still left an image to remove.
    if (loaded.exitCode === 0) loadedImages.add(loaded.stdout.trim());
    expect(result.exitCode, `${service} build:\n${result.output.slice(-3000)}`).toBe(0);
    // Under any other name, `compose run` would build the image again with gzip, and the row would start that one.
    expect(loaded.exitCode, `${service} is not loaded as ${project!}-${service}:\n${loaded.output.slice(-1000)}`).toBe(0);
  };

  /** The image's `package.json` mtime for `dir` and its install's validation stamp, both in ms. */
  const staleness = async (image: DevImage): Promise<{ manifest: number; validated: number }> => {
    const result = await compose([
      'run', '--rm', '--no-deps', '-T', '--entrypoint', 'sh', image.service, '-c',
      `stat -c %Y /app/${image.dir}/package.json && cat /app/node_modules/.pnpm-workspace-state-v1.json`,
    ]);
    expect(result.exitCode, `${image.service} state read:\n${result.output.slice(-2000)}`).toBe(0);
    const [mtime, ...state] = result.stdout.trim().split('\n');
    const { lastValidatedTimestamp } = JSON.parse(state.join('\n')) as { lastValidatedTimestamp: number };
    return { manifest: Number(mtime) * 1000, validated: lastValidatedTimestamp };
  };

  /** Up to two minutes for any HTTP answer; fails at once, with the logs, when the container exits. */
  const answers = async (service: string, url: string): Promise<void> => {
    const up = await compose(['up', '-d', '--no-deps', '--no-build', service]);
    expect(up.exitCode, `${service} up:\n${up.output.slice(-2000)}`).toBe(0);
    for (let attempt = 0; attempt < 60; attempt++) {
      const state = await compose(['ps', '-a', '--format', '{{.State}}', service], 30_000);
      if (state.stdout.trim() === 'exited') {
        const logs = await compose(['logs', '--no-color', '--tail', '40', service], 30_000);
        expect.fail(`${service} exited at start:\n${logs.output.slice(-3000)}`);
      }
      const probe = await compose(
        ['exec', '-T', service, 'node', '-e', `fetch(${JSON.stringify(url)}).then(() => process.exit(0), () => process.exit(1))`],
        15_000,
      );
      if (probe.exitCode === 0) return;
      await delay(2_000);
    }
    const logs = await compose(['logs', '--no-color', '--tail', '40', service], 30_000);
    expect.fail(`${service} never answered ${url}:\n${logs.output.slice(-3000)}`);
  };

  beforeAll(async () => {
    if (skip) return;
    const shared = await loadSharedScaffolds();
    projectDir = await copyScaffold(shared.fullMultiStack.projectDir, { label: 'dev-image-start', reads: WITHOUT_NODE_MODULES });
    project = `${liveStackProjectName(projectDir)}-devstart`;
    postgresPort = String(await freeLoopbackPort());
    await prepareLiveStack(projectDir);
  }, 10 * 60_000);

  // This file's turn on the Docker engine: one image file builds at a time. Its own hook and timeout,
  // so a wait for another run never counts against a build or a test.
  beforeAll(async () => {
    if (!skip) await reserveImageFile();
  }, IMAGE_FILE_HOOK_TIMEOUT_MS);

  afterAll(async () => {
    if (project) await stopLiveStack(projectDir, project);
    if (loadedImages.size > 0) {
      const removed = await runCommand('docker', ['image', 'rm', '--force', ...loadedImages], {
        cwd: projectDir,
        timeout: 3 * 60_000,
      });
      if (removed.exitCode !== 0) console.warn(`[dev-image-start] image removal failed:\n${removed.output.slice(-2000)}`);
    }
    if (projectDir) await cleanupDir(path.dirname(projectDir));
  });

  for (const image of IMAGES) {
    it.skipIf(skip)(
      `${image.service} starts on its build's install after a newer package.json mtime [negative] (${skipReason})`,
      async () => {
        const manifest = path.join(projectDir, image.dir, 'package.json');
        const before = await readFile(manifest, 'utf-8');
        await build(image.service);

        const now = new Date();
        await utimes(manifest, now, now);
        await writeFile(path.join(projectDir, image.dir, 't3-dev-image-start.txt'), `${now.toISOString()}\n`, 'utf-8');
        expect(await readFile(manifest, 'utf-8'), 'the manifest content must not change').toBe(before);
        await build(image.service);

        if (image.service === 'worker-api') {
          // Non-vacuity: the rebuilt image holds a manifest newer than its install's stamp, the state pnpm 11
          // reinstalls on. Only the Worker carries it (see the header): the website row rests on the static ENV
          // test.
          const { manifest: mtime, validated } = await staleness(image);
          expect(mtime, 'the Worker image must carry the newer manifest the check reacts to').toBeGreaterThan(validated);
        }

        await answers(image.service, image.url);
      },
      IMAGE_ROW_TIMEOUT_MS,
    );
  }

  it.skipIf(skip)(
    `${MIGRATE_SERVICE} holds no node, pnpm or install and migrates the starter under its database's lock ` +
      `[positive] (${skipReason})`,
    async () => {
      await build(MIGRATE_SERVICE);

      // The premise that keeps this image out of the reinstall defect: no Node runtime, no pnpm, no install.
      const bare = await compose([
        'run', '--rm', '--no-deps', '-T', '--entrypoint', 'sh', MIGRATE_SERVICE, '-c', MIGRATE_BARE_PROBE,
      ]);
      expect(bare.exitCode, `${MIGRATE_SERVICE} bare-image probe:\n${bare.output.slice(-2000)}`).toBe(0);
      expect(bare.stdout, 'the probe must reach its last line').toContain(MIGRATE_BARE);

      // With its dependencies: `up` holds the database's session lock before it reads a schema.
      const run = await compose(['run', '--rm', '-T', MIGRATE_SERVICE]);
      expect(run.exitCode, `${MIGRATE_SERVICE} entrypoint:\n${run.output.slice(-3000)}`).toBe(0);
      // Non-vacuity: the entrypoint read its secret, took the lock on the database it names, and reached each
      // schema.
      expect(run.output).toMatch(/lock taken postgres-migrate-main_dev/);
      expect(run.output).toMatch(/Schema main: no migrations yet; skipped\./);
    },
    25 * 60_000,
  );
});
