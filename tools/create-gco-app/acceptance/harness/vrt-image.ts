/**
 * The vrt-runner image a scaffold's `vrt:check` / `vrt:update` run, built from
 * this devkit checkout, and the ownership of what those runs write back.
 *
 * WHY BUILD IT. The scripts name an exact release tag
 * (`ghcr.io/galanov-and-co/vrt-runner:vX.Y.Z`) and pass no `--pull`, so `docker
 * run` uses that name when it is present locally. Building `packages/vrt-runner`
 * under the exact name the script runs makes the suite test the image this
 * checkout would release, not the last one published: a Dockerfile change is
 * proven before the release that ships it (gco-devkit#1306). The name is read off
 * the scaffold's own script, so the build can never land on a tag the script does
 * not run. The build is an image build like any other: it runs inside the file's
 * turn on the Docker engine (`reserveImageFile`, with `composeBuildEnv` as the
 * backstop here), on the run's own builder.
 *
 * WHY RESTORE. The tag is the developer's: their real projects' `vrt:check` runs
 * whatever that tag points at. So the build records the local image ID first (or
 * that there was none), and {@link restoreVrtRunnerImages} — the visual file's
 * `afterAll`, which runs on failure too — puts that ID back under the tag, or
 * removes the tag, and deletes the build. A SIGKILL skips teardown and leaves the
 * tag on the build; the build carries {@link ACCEPTANCE_BUILD_LABEL}, so the next
 * run records a labelled tag as "none" and its teardown removes it (`docker pull`
 * restores the release at any time).
 *
 * WHY OWNERSHIP. The scripts run the container as the caller (`--user`); before
 * that, a Linux host got root-owned `.vrt/` and baselines it could not delete
 * (gco-devkit#1306). {@link filesNotOwnedBy} is what the visual rows assert with.
 */

import { lstat, readdir, readFile } from 'node:fs/promises';
import path from 'node:path';

import { composeBuildEnv } from './compose-build-env.js';
import { DEVKIT_ROOT } from './devkit-root.js';
import { type CommandResult, runCommand } from './exec.js';

/** The runner image reference inside a `vrt:check` / `vrt:update` script body. */
const IMAGE_REF = /ghcr\.io\/galanov-and-co\/vrt-runner:v\d+(?:\.\d+){0,2}\b/;

/** The vrt-runner image a script runs. Throws when the script names none. */
export function vrtRunnerImageRef(script: string): string {
  const ref = IMAGE_REF.exec(script)?.[0];
  if (!ref)
    throw new Error(`no ghcr.io/galanov-and-co/vrt-runner:v<N> image in the script: ${script}`);
  return ref;
}

/** The image the `script` of the frontend at `frontendAbsDir` runs. */
export async function frontendVrtImageRef(
  frontendAbsDir: string,
  script = 'vrt:check',
): Promise<string> {
  const pkg = JSON.parse(await readFile(path.join(frontendAbsDir, 'package.json'), 'utf-8')) as {
    scripts?: Record<string, unknown>;
  };
  const body = pkg.scripts?.[script];
  if (typeof body !== 'string')
    throw new Error(`${frontendAbsDir}/package.json has no ${script} script`);
  return vrtRunnerImageRef(body);
}

/**
 * The free Docker disk `run-frontend-visual` reserves for its one image build, in GB. The basis is
 * not one measurement: the builder cache (3.54 GB, measured as the prune after the file, locally and
 * on hosted `ubuntu-latest`), plus the amd64 runner image the harness builds (3.50 GB, the 2.1.0
 * release's amd64 size), plus a margin for what nobody measured: the peak while `--load` streams
 * the image into the daemon, and compressed layers a containerd image store may keep beside it.
 * The turn's default is the e2e file's 30 GB.
 */
export const VRT_IMAGE_FILE_NEED_GB = 10;

/** Marks an image this harness built, so a tag left on one by a killed run is recognisable. */
export const ACCEPTANCE_BUILD_LABEL = 'dev.galanov-and-co.create-gco-app-acceptance-build';

/** Runs `docker <args>`; injectable so the record/restore paths are unit-testable. */
export type Docker = (
  args: string[],
  timeoutMs?: number,
) => Promise<Pick<CommandResult, 'exitCode' | 'stdout' | 'output'>>;

const realDocker: Docker = (args, timeoutMs = 2 * 60_000) =>
  runCommand('docker', args, { cwd: DEVKIT_ROOT, timeout: timeoutMs });

/** A local image: its ID and whether this harness built it. */
interface LocalImage {
  readonly id: string;
  readonly acceptanceBuild: boolean;
}

async function localImage(docker: Docker, ref: string): Promise<LocalImage | null> {
  const result = await docker([
    'image',
    'inspect',
    '--format',
    `{{.Id}}|{{index .Config.Labels "${ACCEPTANCE_BUILD_LABEL}"}}`,
    ref,
  ]);
  if (result.exitCode === 0) {
    const [id = '', label = ''] = result.stdout.trim().split('|');
    if (!id.startsWith('sha256:'))
      throw new Error(`docker image inspect ${ref} printed no image ID: ${result.output}`);
    return { id, acceptanceBuild: label === 'true' };
  }
  if (/no such image/i.test(result.output)) return null;
  throw new Error(`docker image inspect ${ref} failed:\n${result.output.slice(-2500)}`);
}

async function mustRun(docker: Docker, args: string[]): Promise<void> {
  const result = await docker(args);
  if (result.exitCode !== 0)
    throw new Error(`docker ${args.join(' ')} failed:\n${result.output.slice(-2500)}`);
}

/** Builds the vrt-runner image under a reference and puts the reference back afterwards. */
export interface VrtImageBuilder {
  /**
   * Record what `imageRef` points at locally, then build `packages/vrt-runner`
   * for `linux/amd64` (the scripts' platform pin) under it — once per reference.
   * Rejects with the build's tail on a failure; the rejection is cached, since a
   * broken Dockerfile fails identically.
   */
  build(imageRef: string): Promise<void>;
  /**
   * Put every reference {@link build} recorded back: while it still points at
   * the build, retag the recorded ID, or remove the tag when there was none.
   * Then delete every build nothing tags any more, including one a mid-run
   * `docker pull` left untagged. Attempts every reference, then throws one
   * error naming each that failed. Idempotent.
   */
  restore(): Promise<void>;
}

export function createVrtImageBuilder(
  docker: Docker = realDocker,
  devkitRoot: string = DEVKIT_ROOT,
  takeTurn: () => Promise<void> = () => Promise.resolve(),
): VrtImageBuilder {
  const builds = new Map<string, Promise<void>>();
  /** Reference → the image ID it pointed at before the build, or null for none. */
  const recorded = new Map<string, string | null>();
  /** Reference → the ID of the image the build made. */
  const built = new Map<string, string>();
  return {
    build(imageRef) {
      let build = builds.get(imageRef);
      if (!build) {
        build = (async () => {
          await takeTurn();
          const before = await localImage(docker, imageRef);
          // A labelled image is a build a killed run never restored, not the developer's.
          recorded.set(imageRef, before && !before.acceptanceBuild ? before.id : null);
          const context = path.join(devkitRoot, 'packages', 'vrt-runner');
          const result = await docker(
            [
              'build',
              '--platform=linux/amd64',
              '--label',
              `${ACCEPTANCE_BUILD_LABEL}=true`,
              '-t',
              imageRef,
              context,
            ],
            15 * 60_000,
          );
          if (result.exitCode !== 0) {
            throw new Error(
              `docker build of ${context} as ${imageRef} failed:\n${result.output.slice(-2500)}`,
            );
          }
          const after = await localImage(docker, imageRef);
          if (after) built.set(imageRef, after.id);
          console.log(
            `[vrt] built ${context} as ${imageRef} (was ${recorded.get(imageRef) ?? 'absent'})`,
          );
        })();
        builds.set(imageRef, build);
      }
      return build;
    },
    async restore() {
      const failures: string[] = [];
      /** Builds to delete once every tag is back: each goes only if nothing tags it any more. */
      const leftovers = new Set<string>();
      for (const [ref, before] of recorded) {
        try {
          const now = await localImage(docker, ref);
          // Only our build is ours to move: a `docker pull` made mid-run stands.
          if (now?.acceptanceBuild) {
            if (before === null) await mustRun(docker, ['image', 'rm', ref]);
            else await mustRun(docker, ['tag', before, ref]);
            leftovers.add(now.id);
            console.log(`[vrt] restored ${ref} to ${before ?? 'absent'}`);
          } else {
            console.log(`[vrt] left ${ref} at ${now?.id ?? 'absent'}: not the acceptance build`);
          }
          const ours = built.get(ref);
          if (ours) leftovers.add(ours);
          recorded.delete(ref);
          built.delete(ref);
        } catch (error) {
          failures.push(
            `${ref} (to ${before ?? 'absent'}): ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
      for (const id of leftovers) {
        try {
          const tags = await docker(['image', 'inspect', '--format', '{{len .RepoTags}}', id]);
          if (tags.exitCode !== 0) continue; // already gone with its last tag
          if (tags.stdout.trim() === '0') await mustRun(docker, ['image', 'rm', id]);
        } catch (error) {
          failures.push(`build ${id}: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      builds.clear();
      if (failures.length > 0)
        throw new Error(`could not restore the local vrt-runner tag:\n${failures.join('\n')}`);
    },
  };
}

// The real build takes the file's engine turn if the file's hook has not (`composeBuildEnv`'s backstop).
const defaultBuilder = createVrtImageBuilder(realDocker, DEVKIT_ROOT, async () => {
  await composeBuildEnv();
});

/** {@link VrtImageBuilder.build} on the real docker daemon. */
export function buildVrtRunnerImage(imageRef: string): Promise<void> {
  return defaultBuilder.build(imageRef);
}

/** {@link VrtImageBuilder.restore} on the real docker daemon; call it from `afterAll`. */
export function restoreVrtRunnerImages(): Promise<void> {
  return defaultBuilder.restore();
}

/** {@link filesNotOwnedBy}'s result. */
export interface Ownership {
  /** Every entry walked: files, directories and symlinks. */
  readonly checked: number;
  /** Playwright baselines among them (`.png` in a `*-snapshots` directory), so a caller can prove the walk reached them. */
  readonly baselines: number;
  /** `<path relative to the root> uid=<n>` for every entry another uid owns. */
  readonly foreign: readonly string[];
}

/**
 * Walk `root` without following symlinks, skipping any directory named in `skip`,
 * and report every entry whose owner is not `uid`.
 */
export async function filesNotOwnedBy(
  root: string,
  uid: number,
  skip: readonly string[] = ['node_modules'],
): Promise<Ownership> {
  let checked = 0;
  let baselines = 0;
  const foreign: string[] = [];
  const walk = async (dir: string): Promise<void> => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (entry.isDirectory() && skip.includes(entry.name)) continue;
      const full = path.join(dir, entry.name);
      const stat = await lstat(full);
      checked += 1;
      if (
        entry.isFile() &&
        entry.name.endsWith('.png') &&
        path.basename(dir).endsWith('-snapshots')
      )
        baselines += 1;
      if (stat.uid !== uid) foreign.push(`${path.relative(root, full)} uid=${stat.uid}`);
      if (entry.isDirectory()) await walk(full);
    }
  };
  await walk(root);
  return { checked, baselines, foreign };
}
