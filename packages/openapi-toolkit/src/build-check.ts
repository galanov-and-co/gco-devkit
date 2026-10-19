/**
 * `openapi-build --check`: snapshot dist/ → rebuild it in place → diff → put dist/ back exactly as it was found.
 *
 * The build writes to the fixed path `<packageDir>/dist`, so the check cannot build elsewhere. It snapshots dist/
 * into a fresh directory under the OS temp dir first, and restores it on every path out: no drift, drift, a build
 * that fails partway, and SIGHUP/SIGINT/SIGTERM (forwarded to the running redocly, then waited out). A dist/ that was absent
 * at checkout is absent again afterwards.
 *
 * Exit codes ({@link runCheck} returns them; the binary exits with them):
 *   0   up to date
 *   1   drift (every drifted file is named), or the build failed
 *   2   dist/ could not be snapshotted (nothing was touched) or could not be restored (dist/ may then be as the build
 *       wrote it, partly removed or partly restored; the snapshot, if it still exists, is kept and its path printed)
 *   129 SIGHUP, 130 SIGINT, 143 SIGTERM — after the restore
 * A SIGKILL cannot be caught: it leaves whatever the build wrote, and the snapshot in the temp dir.
 *
 * The check restores on the signals it receives itself. Run as `pnpm run build:check`, a signal sent to pnpm alone is
 * pnpm's to relay, and nothing here can change that. Without a terminal, pnpm 11.27.1 and later start the script in a
 * process group of its own and relay only SIGINT and SIGTERM, so a SIGHUP to pnpm never reaches the check. pnpm
 * 11.28.5 also SIGKILLs that group once pnpm has died, which leaves dist/ as the build had it (possibly empty) and the
 * snapshot in the temp dir. Earlier pnpm 11 releases run the script in pnpm's own group, so a check orphaned by a
 * signal to pnpm alone runs on to completion and restores.
 */

import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { stopRunning } from './run.js';

export type Build = (packageDir: string) => Promise<void>;

const SIGNAL_EXIT_CODES = { SIGHUP: 129, SIGINT: 130, SIGTERM: 143 } as const;
type HandledSignal = keyof typeof SIGNAL_EXIT_CODES;

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function exists(target: string): Promise<boolean> {
  try {
    await fs.lstat(target);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

/** Copies the tree at `source` to `target`. A missing `source` is an error: the caller decides what absence means. */
async function copyTree(source: string, target: string): Promise<void> {
  await fs.mkdir(target, { recursive: true });
  for (const entry of await fs.readdir(source, { withFileTypes: true })) {
    const from = path.join(source, entry.name);
    const to = path.join(target, entry.name);
    if (entry.isDirectory()) {
      await copyTree(from, to);
    } else {
      await fs.copyFile(from, to);
    }
  }
}

/** Every file under `dir` with its bytes, keyed by path relative to it; empty when `dir` does not exist. */
async function readFiles(dir: string): Promise<Map<string, Buffer>> {
  const files = new Map<string, Buffer>();
  if (!(await exists(dir))) return files;
  for (const entry of await fs.readdir(dir, { recursive: true, withFileTypes: true })) {
    if (entry.isDirectory()) continue;
    const full = path.join(entry.parentPath, entry.name);
    files.set(path.relative(dir, full), await fs.readFile(full));
  }
  return files;
}

/** Files removed, added or changed between the two trees, sorted. */
function drifted(before: Map<string, Buffer>, after: Map<string, Buffer>): string[] {
  const names = new Set([...before.keys(), ...after.keys()]);
  return [...names]
    .filter((name) => {
      const was = before.get(name);
      const now = after.get(name);
      return was === undefined || now === undefined || !was.equals(now);
    })
    .sort();
}

/**
 * Puts dist/ back. The snapshot is confirmed present BEFORE dist/ is removed, so a snapshot already lost (a temp dir
 * reaper) leaves dist/ as the build wrote it rather than deleting it. A removal or copy that fails partway leaves
 * dist/ partly removed or partly restored; either way the caller reports the failure.
 */
async function restore(distDir: string, snapshotDir: string | null): Promise<void> {
  if (snapshotDir !== null && !(await exists(snapshotDir))) {
    throw new Error(`the snapshot ${snapshotDir} is gone`);
  }
  await fs.rm(distDir, { recursive: true, force: true });
  if (snapshotDir !== null) await copyTree(snapshotDir, distDir);
}

type Outcome =
  | { kind: 'compared'; drift: string[] }
  | { kind: 'failed'; error: string }
  | { kind: 'interrupted' };

export async function runCheck(packageDir: string, build: Build): Promise<number> {
  const distDir = path.join(packageDir, 'dist');
  let interruptedBy: HandledSignal | undefined;
  const handlers = (Object.keys(SIGNAL_EXIT_CODES) as HandledSignal[]).map((signal) => {
    const handler = (): void => {
      // A second signal changes nothing: the restore that follows the first must finish.
      interruptedBy ??= signal;
      stopRunning(signal);
    };
    process.on(signal, handler);
    return { signal, handler };
  });

  try {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'openapi-build-check-'));
    let snapshotDir: string | null = null;
    try {
      if (await exists(distDir)) {
        snapshotDir = path.join(tempRoot, 'dist-snapshot');
        await copyTree(distDir, snapshotDir);
      }
    } catch (error) {
      await fs.rm(tempRoot, { recursive: true, force: true });
      console.error(
        `could not snapshot dist/, so nothing was rebuilt; dist/ is untouched: ${message(error)}`,
      );
      return 2;
    }

    let outcome: Outcome;
    try {
      if (interruptedBy === undefined) await build(packageDir);
      outcome =
        interruptedBy === undefined
          ? {
              kind: 'compared',
              drift: drifted(
                await readFiles(snapshotDir ?? path.join(tempRoot, 'absent')),
                await readFiles(distDir),
              ),
            }
          : { kind: 'interrupted' };
    } catch (error) {
      outcome =
        interruptedBy === undefined
          ? { kind: 'failed', error: message(error) }
          : { kind: 'interrupted' };
    }

    try {
      await restore(distDir, snapshotDir);
    } catch (error) {
      const state =
        snapshotDir === null
          ? 'dist/ was absent at checkout, and is left as the build wrote it or partly removed'
          : 'dist/ may be left as the build wrote it, partly removed or partly restored';
      const snapshotKept = snapshotDir !== null && (await exists(snapshotDir));
      const kept =
        snapshotDir === null
          ? ''
          : snapshotKept
            ? ` — the full copy is kept at ${snapshotDir}`
            : ' — the snapshot is gone too, so the committed copy is only in git';
      console.error(`could not restore dist/; ${state}${kept}: ${message(error)}`);
      // With no snapshot to keep, the temp dir holds nothing worth recovering. Removing it is best effort: the exit
      // stays 2 whatever it does.
      if (!snapshotKept) {
        try {
          await fs.rm(tempRoot, { recursive: true, force: true });
        } catch (rmError) {
          console.error(
            `could not remove the check's temp directory ${tempRoot}: ${message(rmError)}`,
          );
        }
      }
      return 2;
    }
    await fs.rm(tempRoot, { recursive: true, force: true });

    if (interruptedBy !== undefined) {
      console.error(`openapi-build --check interrupted by ${interruptedBy}; dist/ is restored`);
      return SIGNAL_EXIT_CODES[interruptedBy];
    }
    if (outcome.kind === 'failed') {
      console.error(`${outcome.error}; dist/ is restored`);
      return 1;
    }
    if (outcome.kind === 'compared' && outcome.drift.length > 0) {
      console.error(
        `generated OpenAPI artifacts are out of date (${outcome.drift.join(', ')}) — run openapi-build; dist/ is restored`,
      );
      return 1;
    }
    console.log('generated OpenAPI artifacts are up to date');
    return 0;
  } finally {
    for (const { signal, handler } of handlers) process.off(signal, handler);
  }
}
