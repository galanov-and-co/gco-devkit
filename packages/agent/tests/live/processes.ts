// The test process's descendants (D3): `ps` listings, `kill -0`, the contract suite's `vendorPid()`, and the capture
// of each vendor pid to the file `AGENT_LIVE_PIDS` names (Phase 9 E2): the Claude CLI's through `vendorTracker()`,
// each Codex app-server's where it is spawned (codex-transport.ts's recording transport, and codex-mock's own). Pi
// runs in this process and has no vendor process, so no line.
import { spawnSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';

export interface ProcessEntry {
  readonly pid: number;
  readonly ppid: number;
  /** When it started, as `ps -o lstart=` prints it in the C locale: with the command, what tells a recycled pid. */
  readonly lstart: string;
  readonly command: string;
}

/** `lstart`'s width in the C locale, e.g. `Sun Oct  4 20:11:00 2026`. */
const LSTART_WIDTH = 24;

/** One `ps` call; with no `ps` to run, a plain error rather than a read of its missing output. */
function ps(args: string[], env?: NodeJS.ProcessEnv): { status: number | null; stdout: string } {
  const out = spawnSync('ps', args, { encoding: 'utf8', ...(env ? { env } : {}) });
  // `stdout` is typed `string`, but it is null when `ps` could not be spawned.
  const stdout = out.stdout as string | null;
  if (out.error !== undefined || stdout === null)
    throw new Error('ps not found (install procps)', { cause: out.error });
  return { status: out.status, stdout };
}

/** Every process, from `ps -axo pid,ppid,lstart,command` in the C locale. */
export function listProcesses(): ProcessEntry[] {
  const out = ps(['-axo', 'pid=,ppid=,lstart=,command=', '-ww'], { ...process.env, LC_ALL: 'C' });
  return out.stdout.split('\n').flatMap((line): ProcessEntry[] => {
    // `lstart` is `Sun Oct  4 20:11:00 2026`; `ps` may pad the column after it.
    const match = /^\s*(\d+)\s+(\d+)\s+(\w{3} \w{3} [ \d]\d \d\d:\d\d:\d\d \d{4})\s+(.*)$/.exec(
      line,
    );
    if (match === null) return [];
    const [, pid, ppid, lstart, command] = match;
    return [{ pid: Number(pid), ppid: Number(ppid), lstart: lstart!, command: command! }];
  });
}

/** The entries whose pid still runs the same command from the same start: a recycled pid is another process. */
export function stillRunning(entries: readonly ProcessEntry[]): ProcessEntry[] {
  const now = new Map(listProcesses().map((entry) => [entry.pid, entry]));
  return entries.filter((entry) => {
    const current = now.get(entry.pid);
    return current?.command === entry.command && current.lstart === entry.lstart;
  });
}

/**
 * The entries whose pid still runs from the same start, whatever its command line now says: a shell that `exec`s its
 * last command keeps its pid and start and changes its command line. A recycled pid starts at another time.
 */
export function survivors(entries: readonly ProcessEntry[]): ProcessEntry[] {
  const now = new Map(listProcesses().map((entry) => [entry.pid, entry]));
  return entries.filter((entry) => now.get(entry.pid)?.lstart === entry.lstart);
}

/** The descendants of `root` (default: this process). */
export function descendants(root: number = process.pid): ProcessEntry[] {
  const all = listProcesses();
  const found: ProcessEntry[] = [];
  const parents = new Set([root]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const entry of all) {
      if (parents.has(entry.ppid) && !parents.has(entry.pid)) {
        parents.add(entry.pid);
        found.push(entry);
        grew = true;
      }
    }
  }
  return found;
}

/**
 * The descendants of `root` whose command line ends with `command`: a shell's `-c` argument, and any wrapper's argv
 * that passes it on. Under Linux's Codex sandbox the command runs in its own pid namespace, where its `$$` is not
 * this host's pid, so a test finds the shell here instead.
 */
export function runningCommand(root: number, command: string): ProcessEntry[] {
  return descendants(root).filter((entry) => entry.command.endsWith(command));
}

/** The entries none of whose children is listed: the shell that runs the command, not a wrapper around it. */
export function innermost(entries: readonly ProcessEntry[]): ProcessEntry[] {
  return entries.filter((entry) => !entries.some((child) => child.ppid === entry.pid));
}

/** Whether `pid` answers `kill -0`. */
export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Polls `check` every 100 ms until it holds or `ms` passes; returns whether it held. */
export async function until(check: () => boolean, ms: number): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (check()) return true;
    await pause(100);
  }
  return check();
}

/**
 * Waits until every listed process has exited, for a teardown about to remove a folder they write to. One still
 * running after `ms` is killed if its pid still runs the listed command from the listed start (a recycled pid is left
 * alone), then given 2 s to go. Returns those still running at `ms`.
 */
export async function untilExited(
  entries: readonly ProcessEntry[],
  ms: number,
): Promise<ProcessEntry[]> {
  const running = () => entries.filter((entry) => alive(entry.pid));
  for (let waited = 0; running().length > 0 && waited < ms; waited += 50) await pause(50);
  const late = running();
  if (late.length === 0) return [];
  for (const entry of stillRunning(late)) process.kill(entry.pid, 'SIGKILL');
  for (let waited = 0; running().length > 0 && waited < 2_000; waited += 50) await pause(50);
  return late;
}

export type CaptureResult =
  { readonly appended: true } | { readonly appended: false; readonly reason: 'exited' | 'no file' };

/**
 * Appends `pid<TAB>start-time<TAB>command` to the file `AGENT_LIVE_PIDS` names, read in one `ps` call in the C locale.
 * A pid whose `ps` exits non-zero or prints no start time or no command has exited, and nothing is written.
 */
export function appendCaptured(pid: number): CaptureResult {
  const file = process.env['AGENT_LIVE_PIDS'];
  if (file === undefined || file === '') return { appended: false, reason: 'no file' };
  const out = ps(['-ww', '-o', 'lstart=', '-o', 'command=', '-p', String(pid)], {
    ...process.env,
    LC_ALL: 'C',
  });
  const text = out.stdout.replace(/\n$/, '');
  const lstart = text.slice(0, LSTART_WIDTH).trim();
  const command = text.slice(LSTART_WIDTH).trim();
  if (out.status !== 0 || lstart === '' || command === '')
    return { appended: false, reason: 'exited' };
  appendFileSync(file, `${String(pid)}\t${lstart}\t${command}\n`);
  return { appended: true };
}

/** The vendor processes that appeared under this process since `vendorTracker()` was called (a case's start). */
export interface VendorTracker {
  pids(): number[];
}

export function vendorTracker(vendorCommand: string): VendorTracker {
  const matching = () => descendants().filter((entry) => entry.command.includes(vendorCommand));
  const before = new Set(matching().map((entry) => entry.pid));
  const captured = new Set<number>();
  return {
    pids: () => {
      const fresh = matching()
        .map((entry) => entry.pid)
        .filter((pid) => !before.has(pid));
      for (const pid of fresh) {
        if (captured.has(pid)) continue;
        captured.add(pid);
        appendCaptured(pid);
      }
      return fresh;
    },
  };
}
