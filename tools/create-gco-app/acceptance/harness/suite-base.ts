/**
 * Where the acceptance suite roots its scaffolds, and which roots a later run may reap (gco-devkit#536).
 *
 * macOS runs `/usr/libexec/dirhelper` daily at 03:35 (`com.apple.bsd.dirhelper`,
 * `CLEAN_FILES_OLDER_THAN_DAYS=3`). It unlinks every regular file under `/private/var/folders/<a>/<b>/T` and
 * `…/TemporaryItems` whose birthtime AND atime are both older than three days. Two things put such files in a
 * scaffold however fresh it is, and reading a file does not refresh its atime:
 *
 * - pnpm imports `node_modules` from its store by clone or hard link, keeping each store file's birthtime and atime;
 * - create-gco-app copies every template file that is not an `.eta` template with `copyFile`, which keeps the
 *   devkit checkout's birthtime and atime. A copy of either (`fs.cp`, `copyFile`) keeps them again.
 *
 * So a scaffold under `os.tmpdir()` during a 03:35 run loses those files, and unrelated rows fail with
 * `Cannot find module` or `Cannot find package`.
 *
 * The suite therefore roots its scaffolds, and any directory it fills from them or from the store, outside that
 * scope whenever `os.tmpdir()` is inside it: in `~/Library/Caches/gco-devkit-acceptance`, which neither dirhelper
 * nor `com.apple.tmp_cleaner` reaches, and which Time Machine excludes. Any other `os.tmpdir()` is used as it is,
 * so a `TMPDIR` pointed elsewhere is still honoured, and Linux CI runners, whose temp dir no age cleaner touches
 * mid-run, keep `os.tmpdir()` unchanged.
 *
 * Out of the cleaner's reach, a root that a crashed or killed run left behind is never hollowed, and a reboot no
 * longer clears it: it would keep its ~2.5 GB forever. Each root's name carries the pid of the process that made
 * it, and `global-setup.ts` reaps the roots in the relocated base whose process is gone ({@link isStaleSuiteRoot}).
 */

import { execFileSync } from 'node:child_process';
import { mkdirSync, realpathSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';

/** Every suite root's name starts with this, then `<pid>-` and `mkdtemp`'s six characters. */
export const SUITE_ROOT_PREFIX = 'cga-acceptance-';

/** The relocated base, under the user's home. */
export const RELOCATED_BASE_SEGMENTS = ['Library', 'Caches', 'gco-devkit-acceptance'] as const;

/**
 * How far a live pid's start time may trail its root's birth and still be the root's maker. `ps` reports elapsed
 * time in whole seconds, so a start time read from it is up to a second late.
 */
export const PID_START_SLACK_MS = 2000;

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

const ELAPSED = /^(?:(?:(\d+)-)?(\d+):)?(\d+):(\d+)$/;

/** `ps -o etime=` output, `[[dd-]hh:]mm:ss`, in milliseconds; undefined for anything else. */
export function parseElapsedMs(etime: string): number | undefined {
  const match = ELAPSED.exec(etime.trim());
  if (match === null) return undefined;
  const [days = 0, hours = 0, minutes = 0, seconds = 0] = match.slice(1).map((part) => Number(part ?? 0));
  return (((days * 24 + hours) * 60 + minutes) * 60 + seconds) * 1000;
}

/**
 * When `pid`'s process started, in wall-clock epoch milliseconds, or undefined when `ps` cannot say (the process
 * has exited, or `ps` is missing). It is wall-clock time, sleep included, like a directory's birthtime.
 */
export function processStartedAtMs(pid: number): number | undefined {
  try {
    const etime = execFileSync('ps', ['-o', 'etime=', '-p', String(pid)], {
      encoding: 'utf-8',
      env: { ...process.env, LC_ALL: 'C' },
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const elapsed = parseElapsedMs(etime);
    return elapsed === undefined ? undefined : Date.now() - elapsed;
  } catch {
    return undefined;
  }
}

export interface StaleCheck {
  /** This process's pid: its own roots are never stale. */
  readonly self: number;
  readonly isAlive: (pid: number) => boolean;
  /** When a live pid's process started, or undefined when that cannot be read. */
  readonly startedAtMs: (pid: number) => number | undefined;
}

/**
 * Whether a directory in the base is a root a later run may delete. A name that records no pid is never touched;
 * this process's own roots never are. A root is stale when its process is gone, or when the process now holding
 * its pid started after the root was born: that process reused the pid and cannot have made the root.
 *
 * A live maker is kept however old its root is: a run may last for hours, or sleep with the laptop for days, and
 * never touch its shared-scaffold root after setup. A start time that cannot be read keeps the root too.
 */
export function isStaleSuiteRoot(entry: { name: string; birthtimeMs: number }, check: StaleCheck): boolean {
  const pid = ownerPid(entry.name);
  if (pid === undefined || pid === check.self) return false;
  if (!check.isAlive(pid)) return true;
  const started = check.startedAtMs(pid);
  return started !== undefined && started > entry.birthtimeMs + PID_START_SLACK_MS;
}
