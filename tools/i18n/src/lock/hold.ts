/**
 * A lock file's hold: one process at a time reads, changes and writes `i18n/translate.lock`. Scoped syncs run
 * concurrently (lefthook's parallel hooks, `pnpm -r`), and each must apply its changes to the lock as the last writer
 * left it (gco-devkit#715 review, decisions.md PD-114).
 *
 * The hold is a file, created by hard-linking a fully written temporary to its name: `link` fails when the name exists,
 * so exactly one process creates it, and a reader never sees it half written. It names the holder's pid, host and a
 * token, and the holder removes it when done. Where it lives depends on the lock's path alone (`holdFileOf`): for a
 * lock in a folder named `i18n`, a product's, it is `.i18n.<name>.held` in that folder's parent, the product root,
 * because builds copy `i18n/` and a dev stack rebuilds every image on any change there (decisions.md PD-119), so a run
 * that changes nothing must touch nothing in it. For a lock in any other folder (`lock import --into` takes any path)
 * it is `.<name>.held` beside the lock, as in 2.4.1, so the hold never needs a folder the lock's writer may not own. A
 * waiter writes its temporary once and links it on each attempt, so polling leaves nothing behind. A waiter killed
 * while waiting (SIGKILL, or a SIGINT, whose default handler skips `finally`) leaves its temporary,
 * `<hold>.<pid>.<id>.tmp`; the next `takeHold` removes every such temporary whose pid is no longer a process, unless it
 * names another host. A waiter whose temporary was removed all the same (one in another PID namespace with this
 * hostname) writes it again before it links.
 *
 * A holder killed while holding leaves the file. A waiter on the same host whose `kill(pid, 0)` finds no such process
 * removes it, under a second hold (the hold's name with `.steal.held` for `.held`) and only when the file still carries
 * the dead holder's token, so two waiters never both remove it and neither removes a live successor's. Recovery is
 * keyed on the hostname and the pid: a holder whose host was since renamed, or one in another PID namespace that shares
 * the hostname (containers with a shared hostname and a shared checkout), cannot be judged. Another host's holder
 * cannot be probed, and an unreadable file names no holder to probe: those are waited on, and after `timeoutMs` the run
 * refuses, naming the file to remove. So is a dead holder's file while another waiter's steal of it is in progress. A
 * hold lasts for one read-change-write of the lock, so a live holder never comes near the timeout.
 *
 * 2.4.1 held beside the lock in `i18n/` too (`i18n/.translate.lock.held`). A newer process neither waits on such a
 * hold nor takes it: it removes it only when its holder is dead, by the same rule and under the same steal hold as its
 * own, and leaves a live, unprobeable or unreadable one alone.
 *
 * This module is Node-only. It is reached from the CLI's commands and the library's sync, translate and lock import,
 * never from `@galanov-and-co/i18n`, which the Worker runtime imports.
 */
import { randomUUID } from 'node:crypto';
import { existsSync, linkSync, readdirSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import path from 'node:path';

import { writerOf } from '../atomic.js';

export interface Holder {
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

/** The hold was still held when the wait ran out. */
export class HoldTimeout extends Error {}

const DEFAULT_TIMEOUT_MS = 60_000;
const DEFAULT_POLL_MS = 10;

const codeOf = (error: unknown): unknown => (error as NodeJS.ErrnoException).code;

/** `file`'s directory, through any symlink, so every path to one lock names one hold; as given when it is missing. */
function directoryOf(file: string): string {
  const dir = path.dirname(path.resolve(file));
  try {
    return realpathSync(dir);
  } catch (error) {
    if (codeOf(error) === 'ENOENT') return dir;
    throw error;
  }
}

/** The folder a product keeps its lock in, whose content a build copies and a dev stack watches. */
const CATALOGS = 'i18n';

/**
 * The hold file of `file`, from its path alone, never from what is on disk or writable there, so every process on one
 * lock agrees. For a lock in a folder named `i18n` (resolved through symlinks), `.i18n.<name>.held` in that folder's
 * parent, so nothing the hold does touches the folder. For any other lock, `.<name>.held` beside it, as in 2.4.1.
 */
export function holdFileOf(file: string): string {
  const dir = directoryOf(file);
  if (path.basename(dir) !== CATALOGS) return beside(file);
  return path.join(path.dirname(dir), `.${CATALOGS}.${path.basename(file)}.held`);
}

/** `.<name>.held` beside `file`: every 2.4.1 hold, and a 2.4.2 hold of a lock outside an `i18n` folder. */
const beside = (file: string): string => path.join(directoryOf(file), `.${path.basename(file)}.held`);

/** The steal hold of a hold file: `.<name>.steal.held`, so `.*.held` matches it too. */
export const stealFileOf = (held: string): string => held.replace(/\.held$/, '.steal.held');

function sleep(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** True when `pid` is a live process on this host. EPERM is another user's live process. */
export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return codeOf(error) !== 'ESRCH';
  }
}

/** True when `holder` is a process on this host that no longer exists. */
const isDead = (holder: Holder): boolean => holder.host === hostname() && !isAlive(holder.pid);

/** A holder record written beside the hold, to be linked into place: its path and its text. */
export interface Staged {
  readonly path: string;
  readonly text: string;
}

/** Writes `holder` whole to a temporary beside `held`, to be linked into place. */
export function stageHolder(held: string, holder: Holder): Staged {
  const staged = { path: `${held}.${holder.pid}.${randomUUID()}.tmp`, text: `${JSON.stringify(holder)}\n` };
  writeFileSync(staged.path, staged.text);
  return staged;
}

/**
 * Removes the staged holders beside `held` that a killed waiter or holder left: those whose pid is not alive and that
 * name this host, or name none (a process killed between creating its record and writing it leaves it empty). Another
 * host's pid cannot be probed, so its record stays. A record removed all the same (a process in another PID namespace
 * with this hostname, or one still writing its record) is written again by `claim`.
 */
function sweepStaged(held: string): void {
  const prefix = `${path.basename(held)}.`;
  let names: string[];
  try {
    names = readdirSync(path.dirname(held));
  } catch (error) {
    if (codeOf(error) === 'ENOENT') return;
    throw error;
  }
  for (const name of names) {
    if (!name.startsWith(prefix)) continue;
    const writer = writerOf(name);
    if (writer === undefined || isAlive(writer)) continue;
    const file = path.join(path.dirname(held), name);
    const holder = holderOf(file);
    if (holder === undefined || holder.host === hostname()) removeQuietly(file);
  }
}

/** Links `staged` to `file`; false when `file` exists. A record another process's sweep removed is written again. */
function claim(file: string, staged: Staged): boolean {
  try {
    linkSync(staged.path, file);
    return true;
  } catch (error) {
    if (codeOf(error) === 'EEXIST') return false;
    if (codeOf(error) !== 'ENOENT' || existsSync(staged.path)) throw error;
  }
  writeFileSync(staged.path, staged.text);
  return claim(file, staged);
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

function removeQuietly(file: string): void {
  try {
    unlinkSync(file);
  } catch (error) {
    if (codeOf(error) !== 'ENOENT') throw error;
  }
}

/**
 * Removes the hold file `held` when it still carries `dead`'s token, under the steal hold, which `staged` (the
 * waiter's own holder record) claims. A steal hold whose holder died (killed inside these few statements) is removed
 * on sight. True when it removed the hold file or a dead stealer's guard: either way the next attempt can take it at
 * once. Exported for its tests.
 */
export function steal(held: string, dead: Pick<Holder, 'token'>, staged: Staged): boolean {
  const guard = stealFileOf(held);
  if (!claim(guard, staged)) {
    const other = holderOf(guard);
    if (other === undefined || !isDead(other)) return false;
    removeQuietly(guard);
    return true;
  }
  try {
    if (holderOf(held)?.token !== dead.token) return false;
    removeQuietly(held);
    return true;
  } finally {
    removeQuietly(guard);
  }
}

/**
 * Removes what a killed 2.4.1 process left beside `file`: its staged holders, and its hold when the holder is dead, by
 * `steal`, which stages this process's record there for the steal hold. One attempt: a live 2.4.1 stealer finishes the
 * removal itself, and anything left is tried again by the next run.
 */
function sweepLegacy(file: string, me: Holder): void {
  const held = beside(file);
  if (held === holdFileOf(file)) return;
  sweepStaged(held);
  const holder = holderOf(held);
  if (holder === undefined || !isDead(holder)) return;
  const staged = stageHolder(held, me);
  try {
    steal(held, holder, staged);
  } finally {
    removeQuietly(staged.path);
  }
}

/** How a refusal describes the holder a hold or steal guard names. */
const described = (holder: Holder | undefined): string =>
  holder === undefined ? 'is present but names no holder it can read' : `is held by pid ${holder.pid} on ${holder.host}`;

/** The way out a refusal offers. */
const removal = (file: string): string => `If no gco-i18n command runs, remove ${file} and run again.`;

/**
 * Why the wait for `held` ran out, naming the file that blocks it: the hold, or, when the hold's holder is dead, the
 * steal guard that blocks its removal.
 */
function refusal(held: string, holder: Holder | undefined): string {
  const guard = stealFileOf(held);
  const stealing = holder !== undefined && isDead(holder) && existsSync(guard);
  if (!stealing) return `${held} ${described(holder)}. ${removal(held)}`;
  const stealer = holderOf(guard);
  const why =
    stealer === undefined
      ? `${guard}, a steal guard that names no holder it can read, blocks the removal of ${held}`
      : `${guard} ${described(stealer)}, which is removing ${held}`;
  return `${why}, whose holder is gone. ${removal(guard)}`;
}

/**
 * Takes the hold on `file` (a lock file's path), waiting while another live process has it.
 *
 * @throws HoldTimeout naming the hold file when it is still held after `timeoutMs`.
 */
export function takeHold(file: string, options: HoldOptions = {}): Hold {
  const held = holdFileOf(file);
  const me: Holder = { pid: process.pid, host: hostname(), token: randomUUID() };
  const deadline = Date.now() + (options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  sweepStaged(held);
  sweepLegacy(file, me);
  const staged = stageHolder(held, me);
  try {
    for (;;) {
      if (claim(held, staged)) {
        return {
          release: () => {
            if (holderOf(held)?.token === me.token) removeQuietly(held);
          },
        };
      }
      const holder = holderOf(held);
      // Retried at once only after a removal; a steal in progress elsewhere is waited on like a live holder.
      if (holder !== undefined && isDead(holder) && steal(held, holder, staged)) continue;
      if (Date.now() >= deadline) throw new HoldTimeout(refusal(held, holder));
      sleep(options.pollMs ?? DEFAULT_POLL_MS);
    }
  } finally {
    removeQuietly(staged.path);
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
