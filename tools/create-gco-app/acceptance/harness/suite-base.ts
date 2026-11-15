/**
 * Where the acceptance suite roots its scaffolds, and which roots a later run may reap (gco-devkit#536).
 *
 * macOS runs `/usr/libexec/dirhelper` daily at 03:35 (`com.apple.bsd.dirhelper`,
 * `CLEAN_FILES_OLDER_THAN_DAYS=3`). It unlinks every regular file under `/private/var/folders/<a>/<b>/T` and
 * `…/TemporaryItems` whose birthtime AND atime are both older than three days. pnpm imports a scaffold's
 * `node_modules` from its store by clone or hard link, and both keep the store file's birthtime and atime; reading
 * the file does not refresh its atime. So a scaffold built minutes before 03:35 under `os.tmpdir()` loses files
 * mid-run, and unrelated rows fail with `Cannot find module` or Metro's `Unable to resolve module`.
 *
 * The suite therefore roots its scaffolds outside that scope whenever `os.tmpdir()` is inside it: in
 * `~/Library/Caches/gco-devkit-acceptance`, which no system cleaner walks and Time Machine excludes. Any other
 * `os.tmpdir()` is used as it is, so a `TMPDIR` pointed elsewhere is still honoured, and Linux CI runners, whose
 * temp dir no age cleaner touches mid-run, keep `os.tmpdir()` unchanged.
 *
 * Out of the cleaner's reach, a root that a crashed or killed run left behind is never hollowed and would keep
 * its ~2 GB forever. Each root's name carries the pid of the process that made it, and `global-setup.ts` reaps
 * the roots in the relocated base whose process is gone ({@link isStaleSuiteRoot}).
 */

import { mkdirSync, realpathSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';

/** Every suite root's name starts with this, then `<pid>-` and `mkdtemp`'s six characters. */
export const SUITE_ROOT_PREFIX = 'cga-acceptance-';

/** The relocated base, under the user's home. */
export const RELOCATED_BASE_SEGMENTS = ['Library', 'Caches', 'gco-devkit-acceptance'] as const;

/**
 * A root whose process still answers is reaped anyway once it has been untouched this long. No run takes a day,
 * so a root this old belongs to a process that died and whose pid was reused.
 */
export const STALE_ROOT_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/**
 * The directories dirhelper's calendar run cleans: `<b>/T` and `<b>/TemporaryItems` under
 * `/var/folders/<a>/<b>/`, reached as `/private/var/folders` (the real path) or through the `/var` symlink.
 */
const DIRHELPER_CLEANED = /^(?:\/private)?\/var\/folders\/[^/]+\/[^/]+\/(?:T|TemporaryItems)(?:\/|$)/;

/** Whether dirhelper's age cleaner reaches `dir`. */
export function isDirhelperCleaned(dir: string): boolean {
  return DIRHELPER_CLEANED.test(path.resolve(dir));
}

export interface SuiteBaseInputs {
  readonly platform: NodeJS.Platform;
  /** `os.tmpdir()`'s real path. */
  readonly tmp: string;
  readonly home: string;
}

export interface SuiteBase {
  readonly dir: string;
  /** True when the base is not `os.tmpdir()`, so nothing else cleans it and the suite reaps it itself. */
  readonly relocated: boolean;
}

/** The base for the inputs: the relocated one only on macOS with `tmp` inside dirhelper's scope. */
export function selectSuiteBase(inputs: SuiteBaseInputs): SuiteBase {
  if (inputs.platform === 'darwin' && isDirhelperCleaned(inputs.tmp)) {
    return { dir: path.join(inputs.home, ...RELOCATED_BASE_SEGMENTS), relocated: true };
  }
  return { dir: inputs.tmp, relocated: false };
}

/**
 * This host's base, created if missing and returned as a REAL path: `useLocalDeps` writes `link:` paths relative
 * to the project, and pnpm resolves them against the project's real path (see `ensureSuiteRoot`).
 */
export function suiteBase(): SuiteBase {
  const selected = selectSuiteBase({ platform: process.platform, tmp: realpathSync.native(tmpdir()), home: homedir() });
  if (!selected.relocated) return selected;
  mkdirSync(selected.dir, { recursive: true, mode: 0o700 });
  return { dir: realpathSync.native(selected.dir), relocated: true };
}

/** The `mkdtemp` prefix for a root made by `pid`. */
export function suiteRootPrefix(pid: number): string {
  return `${SUITE_ROOT_PREFIX}${pid}-`;
}

const ROOT_NAME = new RegExp(`^${SUITE_ROOT_PREFIX}(\\d+)-[A-Za-z0-9]{6}$`);

/** The pid a root's name records, or undefined for a name that is not a suite root's. */
export function ownerPid(name: string): number | undefined {
  const match = ROOT_NAME.exec(name);
  return match === null ? undefined : Number(match[1]);
}

/** Whether `pid` names a live process. EPERM is a live process of another user. */
export function processIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

export interface StaleCheck {
  readonly now: number;
  /** This process's pid: its own roots are never stale. */
  readonly self: number;
  readonly isAlive: (pid: number) => boolean;
}

/**
 * Whether a directory in the base is a root a later run may delete. A name that records no pid is never touched;
 * this process's own roots never are; a root is stale when its process is gone, or when it has been untouched for
 * longer than {@link STALE_ROOT_MAX_AGE_MS}.
 */
export function isStaleSuiteRoot(entry: { name: string; mtimeMs: number }, check: StaleCheck): boolean {
  const pid = ownerPid(entry.name);
  if (pid === undefined || pid === check.self) return false;
  return !check.isAlive(pid) || check.now - entry.mtimeMs > STALE_ROOT_MAX_AGE_MS;
}
