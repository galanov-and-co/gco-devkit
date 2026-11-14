/**
 * run — a dev image starts on its build's install after a warm-cache rebuild whose context carries a newer
 * `package.json` mtime with the same content.
 *
 * A re-clone, a second worktree and a branch switch all move a `package.json` mtime forward without changing it.
 * BuildKit keys a COPY on content, so the install layer stays cached with its older validation stamp, while the
 * component's later `COPY <component>/` re-runs when anything else in the directory changed, carrying the new
 * mtime. pnpm 11 then finds the manifest newer than `node_modules` before the CMD's `pnpm run`/`exec` and
 * reinstalls as `node`, which cannot write /app: the Worker exited at start (Phase 11's full run, after a prebuild).
 * Every Node image turns that check off (`pnpm_config_verify_deps_before_run=false`).
 *
 * Per image the row builds, sets the component's `package.json` mtime to now with its content unchanged, adds one
 * file beside it, rebuilds, and starts it. The Worker and the frontend must answer HTTP; the Postgres migration
 * image (`postgres-migrate-main`) runs its own entrypoint, `migrate up` (postgres-migrate's Go program) with the
 * service's `--schemas`, as the dev stack runs it: after `postgres-main` is healthy and `schemas-main` has created
 * the schemas. It reads the URL from its mounted secret and takes the database's session lock before it reads any
 * schema, so it needs the database even when there is nothing to apply; the starter's schemas have no migration
 * yet, so it skips each one under the lock and exits 0.
 *
 * Only the Worker row proves the defect on its own: it also reads the stale stamp out of its image, so it cannot
 * pass on a build that never produced it. The frontend re-links after its COPY, and the Postgres migration image's
 * final stage holds neither pnpm nor node_modules, so neither image holds that state; their rows show only that each
 * starts.
 * They count toward the fix together with the static test that every Node image sets the ENV
 * (`src/toolchain-alignment.test.ts`).
 */

import { readFile, utimes, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  composeBuildEnv,
  cleanupDir,
  copyScaffold,
  liveStackProjectName,
  loadSharedScaffolds,
  prepareLiveStack,
  requireCapabilities,
  requireTier,
  runCommand,
  stopLiveStack,
  Tier,
  type CommandResult,
} from '../harness/index.js';

const gate = requireTier(Tier.Run);
const dockerGate = requireCapabilities('docker');
const skip = gate.skip || dockerGate.skip;
const skipReason = (gate.skip ? gate.reason : dockerGate.reason) ?? '';

interface DevImage {
  readonly service: string;
  /** The directory the image copies after its install, relative to the project root. */
  readonly dir: string;
  /** How the started image is probed: an HTTP URL inside the container, or a run of its own entrypoint. */
  readonly probe: { readonly url: string } | 'entrypoint';
}

const IMAGES: readonly DevImage[] = [
  { service: 'worker-api', dir: 'edge/workers/api', probe: { url: 'http://127.0.0.1:8787/edge/api/health' } },
  { service: 'frontend-main', dir: 'frontend/main', probe: { url: 'http://127.0.0.1:4321/' } },
  { service: 'postgres-migrate-main', dir: 'server/postgres/main', probe: 'entrypoint' },
];

describe('run — dev images start after a warm rebuild with a newer package.json mtime [run]', () => {
  let projectDir: string;
  let project: string | undefined;

  const compose = (args: string[], timeout = 10 * 60_000): Promise<CommandResult> =>
    runCommand('docker', ['compose', '-p', project!, '-f', 'compose.yaml', '-f', 'compose.acceptance.yaml', ...args], {
      cwd: projectDir,
      timeout,
      env: { COMPOSE_BAKE: 'false', ...composeBuildEnv() },
    });

  const build = async (service: string): Promise<void> => {
    const result = await compose(['build', service]);
    expect(result.exitCode, `${service} build:\n${result.output.slice(-3000)}`).toBe(0);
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
    const up = await compose(['up', '-d', '--no-deps', service]);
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
    projectDir = await copyScaffold(shared.fullMultiStack.projectDir, { label: 'dev-image-start', excludeNodeModules: true });
    project = `${liveStackProjectName(projectDir)}-devstart`;
    await prepareLiveStack(projectDir);
  }, 10 * 60_000);

  afterAll(async () => {
    if (project) await stopLiveStack(projectDir, project);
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
          // reinstalls on. Only the Worker carries it (see the header): the frontend and the Postgres migration
          // image (`postgres-migrate-main`) rows rest on the static ENV test.
          const { manifest: mtime, validated } = await staleness(image);
          expect(mtime, 'the Worker image must carry the newer manifest the check reacts to').toBeGreaterThan(validated);
        }

        if (image.probe === 'entrypoint') {
          // With its dependencies: `up` holds the database's session lock before it reads a schema.
          const run = await compose(['run', '--rm', '-T', image.service]);
          expect(run.exitCode, `${image.service} entrypoint:\n${run.output.slice(-3000)}`).toBe(0);
          // Non-vacuity: the entrypoint read its secret, took the lock on the database it names, and reached each
          // schema.
          expect(run.output).toMatch(/lock taken postgres-migrate-main_dev/);
          expect(run.output).toMatch(/Schema main: no migrations yet; skipped\./);
          expect(run.output).not.toMatch(/EACCES|pnpm install/);
        } else {
          await answers(image.service, image.probe.url);
        }
      },
      25 * 60_000,
    );
  }
});
