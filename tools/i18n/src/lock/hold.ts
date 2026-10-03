/**
 * A lock file's hold: one process at a time reads, changes and writes `i18n/translate.lock`. Scoped syncs run
 * concurrently (lefthook's parallel hooks, `pnpm -r`), and each must apply its changes to the lock as the last writer
 * left it (gco-devkit#715 review, decisions.md PD-114).
 *
 * The hold is a file beside the lock, `.<name>.held`, created by hard-linking a fully written temporary to its name:
 * `link` fails when the name exists, so exactly one process creates it, and a reader never sees it half written. It
 * names the holder's pid, host and a token, and the holder removes it when done.
 *
 * A holder killed while holding leaves the file. A waiter on the same host whose `kill(pid, 0)` finds no such process
 * removes it, under a second hold (`.<name>.held.steal`) and only when the file still carries the dead holder's token,
 * so two waiters never both remove it and neither removes a live successor's. Another host's holder cannot be probed,
 * and an unreadable file has no holder to probe: those are waited on, and after `timeoutMs` the run refuses, naming the
 * file to remove. A hold lasts for one read-change-write of the lock, so a live holder never comes near the timeout.
 *
 * This module is Node-only. It is reached from the CLI's commands and the library's sync, translate and lock import,
 * never from `@galanov-and-co/i18n`, which the Worker runtime imports.
 */
import { randomUUID } from 'node:crypto';
import { linkSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import path from 'node:path';

interface Holder {
  readonly pid: number;
  readonly host: string;
  readonly token: string;
}

export interface HoldOptions {
  /** How long to wait for a live or unprobeable holder before refusing; 0 refuses at once. Default 60 s. */
  readonly timeoutMs?: number;
  /** The wait between attempts. Default 10 ms. */
  readonly pollMs?: number;
}

/** A taken hold; `release` gives it up. */
export interface Hold {
  release(): void;
}

const DEFAULT_TIMEOUT_MS = 60_000;
const DEFAULT_POLL_MS = 10;

/** The hold file of `file`: `.<name>.held` beside it. */
export const holdFileOf = (file: string): string => path.join(path.dirname(file), `.${path.basename(file)}.held`);

const codeOf = (error: unknown): unknown => (error as NodeJS.ErrnoException).code;

function sleep(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** Creates `file` holding `holder`, whole; false when it exists. */
function claim(file: string, holder: Holder): boolean {
  const staged = `${file}.${holder.pid}.${randomUUID()}.tmp`;
  writeFileSync(staged, `${JSON.stringify(holder)}\n`);
  try {
    linkSync(staged, file);
    return true;
  } catch (error) {
    if (codeOf(error) === 'EEXIST') return false;
    throw error;
  } finally {
    unlinkSync(staged);
  }
}

/** The holder `file` names; undefined when it is gone or unreadable. */
function holderOf(file: string): Holder | undefined {
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as Partial<Holder>;
    if (typeof raw.pid !== 'number' || typeof raw.host !== 'string' || typeof raw.token !== 'string') return undefined;
    return { pid: raw.pid, host: raw.host, token: raw.token };
  } catch {
    return undefined;
  }
}

/** True when `holder` is a process on this host that no longer exists. EPERM is another user's live process. */
function isDead(holder: Holder): boolean {
  if (holder.host !== hostname()) return false;
  try {
    process.kill(holder.pid, 0);
    return false;
  } catch (error) {
    return codeOf(error) === 'ESRCH';
  }
}

function removeQuietly(file: string): void {
  try {
    unlinkSync(file);
  } catch (error) {
    if (codeOf(error) !== 'ENOENT') throw error;
  }
}

/**
 * Removes `file` when it still carries `dead`'s token, under the steal hold. A steal hold whose holder died (killed
 * inside these few statements) is removed on sight; the next attempt takes it.
 */
function steal(file: string, dead: Holder, me: Holder): void {
  const guard = `${file}.steal`;
  if (!claim(guard, me)) {
    const other = holderOf(guard);
    if (other !== undefined && isDead(other)) removeQuietly(guard);
    return;
  }
  try {
    if (holderOf(file)?.token === dead.token) removeQuietly(file);
  } finally {
    removeQuietly(guard);
  }
}

/**
 * Takes the hold on `file` (a lock file's path), waiting while another live process has it.
 *
 * @throws Error naming the hold file when it is still held after `timeoutMs`.
 */
export function takeHold(file: string, options: HoldOptions = {}): Hold {
  const held = holdFileOf(file);
  const me: Holder = { pid: process.pid, host: hostname(), token: randomUUID() };
  const deadline = Date.now() + (options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  for (;;) {
    if (claim(held, me)) {
      return {
        release: () => {
          if (holderOf(held)?.token === me.token) removeQuietly(held);
        },
      };
    }
    const holder = holderOf(held);
    if (holder !== undefined && isDead(holder)) {
      steal(held, holder, me);
      continue;
    }
    if (Date.now() >= deadline) {
      const who = holder === undefined ? 'an unreadable holder' : `pid ${holder.pid} on ${holder.host}`;
      throw new Error(
        `${held}: held by ${who}, which another gco-i18n run takes while it writes ${path.basename(file)}. If no gco-i18n runs, remove ${held} and run again.`,
      );
    }
    sleep(options.pollMs ?? DEFAULT_POLL_MS);
  }
}

/** Runs `run` while holding `file`'s hold, and gives the hold up however `run` ends. */
export function holding<T>(file: string, run: () => T, options?: HoldOptions): T {
  const hold = takeHold(file, options);
  try {
    return run();
  } finally {
    hold.release();
  }
}
