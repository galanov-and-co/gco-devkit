/**
 * Where the acceptance suite roots its scaffolds, and which roots a later run may reap (gco-devkit#536).
 *
 * macOS's dirhelper deletes, daily at 03:35, every regular file under `/var/folders/<a>/<b>/T` and `…/TemporaryItems`
 * whose birthtime and atime are both more than three days old. A scaffold holds such files however fresh it is:
 *
 * - files pnpm imports from its store keep the store's old birthtime and atime;
 * - copies, such as the template files create-gco-app copies and any copy of a scaffold, keep their source's
 *   birthtime and atime until first read.
 *
 * Each of these was measured on macOS 26.6; gco-devkit#1273 lists the evidence.
 *
 * So on macOS, when `os.tmpdir()` is in that scope, the suite roots its scaffolds in the same user's cache dir,
 * `/var/folders/<a>/<b>/C/gco-devkit-acceptance`. A `node_modules` in it or above it would resolve a scaffold's
 * undeclared imports, so global setup refuses a run if one is there ({@link refuseNodeModulesAboveBase}). Any other
 * `os.tmpdir()`, and every other platform, is used as it is.
 *
 * Each root's name carries the pid of the process that made it, and `global-setup.ts` reaps the relocated base's
 * roots whose process is gone ({@link isStaleSuiteRoot}).
 */

import { execFileSync } from 'node:child_process';
import { mkdirSync, realpathSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

/** Every suite root's name starts with this, then `<pid>-` and `mkdtemp`'s six characters. */
export const SUITE_ROOT_PREFIX = 'cga-acceptance-';

/** The relocated base's name, in the user's cache dir `/var/folders/<a>/<b>/C`. */
export const RELOCATED_BASE_NAME = 'gco-devkit-acceptance';

/**
 * How far a live pid's start time may trail its root's birth and still be the root's maker. `ps` reports elapsed
 * time in whole seconds, so a start time read from it is up to a second late.
 */
export const PID_START_SLACK_MS = 2000;

/**
 * The directories dirhelper's calendar run cleans: `<b>/T` and `<b>/TemporaryItems` under
 * `/var/folders/<a>/<b>/`, reached as `/private/var/folders` (the real path) or through the `/var` symlink.
 */
const DIRHELPER_CLEANED = /^((?:\/private)?\/var\/folders\/[^/]+\/[^/]+)\/(?:T|TemporaryItems)(?:\/|$)/;

/** Whether dirhelper's age cleaner reaches `dir`. */
export function isDirhelperCleaned(dir: string): boolean {
  return DIRHELPER_CLEANED.test(path.resolve(dir));
}

export interface SuiteBaseInputs {
  readonly platform: NodeJS.Platform;
  /** `os.tmpdir()`'s real path. */
  readonly tmp: string;
}

export interface SuiteBase {
  readonly dir: string;
  /** True when the base is not `os.tmpdir()`; global setup then reaps its stale roots. */
  readonly relocated: boolean;
}

/**
 * The base for the inputs: on macOS with `tmp` inside dirhelper's scope, `<b>/C/gco-devkit-acceptance` beside that
 * `<b>/T`; otherwise `tmp`.
 */
export function selectSuiteBase(inputs: SuiteBaseInputs): SuiteBase {
  const scope = DIRHELPER_CLEANED.exec(path.resolve(inputs.tmp));
  if (inputs.platform === 'darwin' && scope !== null) {
    return { dir: path.join(scope[1]!, 'C', RELOCATED_BASE_NAME), relocated: true };
  }
  return { dir: inputs.tmp, relocated: false };
}

/**
 * This host's base, created if missing and returned as a REAL path: `useLocalDeps` writes `link:` paths relative
 * to the project, and pnpm resolves them against the project's real path (see `ensureSuiteRoot`).
 */
export function suiteBase(): SuiteBase {
  const selected = selectSuiteBase({ platform: process.platform, tmp: realpathSync.native(tmpdir()) });
  if (!selected.relocated) return selected;
  mkdirSync(selected.dir, { recursive: true, mode: 0o700 });
  return { dir: realpathSync.native(selected.dir), relocated: true };
}

/** Whether `file` is a directory, through symlinks; false when it is missing or cannot be read. */
function isDirectory(file: string): boolean {
  try {
    return statSync(file).isDirectory();
  } catch {
    return false;
  }
}

/**
 * The first `node_modules` directory in `dir` or in any directory above it, or undefined. Node and TypeScript
 * resolve a bare import through each of them.
 */
export function nodeModulesAbove(dir: string, isDir: (file: string) => boolean = isDirectory): string | undefined {
  for (let current = path.resolve(dir); ; current = path.dirname(current)) {
    const candidate = path.join(current, 'node_modules');
    if (isDir(candidate)) return candidate;
    if (path.dirname(current) === current) return undefined;
  }
}

/**
 * Throws when a relocated base has a `node_modules` in or above it: a scaffold's undeclared import would resolve
 * from it and pass. `os.tmpdir()` is left as it is on every other host.
 */
export function refuseNodeModulesAboveBase(base: SuiteBase, isDir: (file: string) => boolean = isDirectory): void {
  if (!base.relocated) return;
  const found = nodeModulesAbove(base.dir, isDir);
  if (found === undefined) return;
  throw new Error(
    `${found} is in or above the acceptance suite base ${base.dir}, so a scaffold's undeclared import would ` +
      'resolve from it. Move it, or set TMPDIR to a directory outside /var/folders with no node_modules in or ' +
      'above it (gco-devkit#536).',
  );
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
 * A live maker's root is not stale however old it is: a run may last for hours, or sleep with the laptop for days,
 * and never touch its shared-scaffold root after setup. Nor is a root whose maker's start time cannot be read.
 */
export function isStaleSuiteRoot(entry: { name: string; birthtimeMs: number }, check: StaleCheck): boolean {
  const pid = ownerPid(entry.name);
  if (pid === undefined || pid === check.self) return false;
  if (!check.isAlive(pid)) return true;
  const started = check.startedAtMs(pid);
  return started !== undefined && started > entry.birthtimeMs + PID_START_SLACK_MS;
}
