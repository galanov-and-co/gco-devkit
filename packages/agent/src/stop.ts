// The stopping routine (D27): the one way a run ends, and the core's one caller of a session's `interrupt()` and
// `kill()`. It fixes the run's end on entry, aborts our handlers' signal, interrupts every active session (its turn,
// or its attempt in flight), waits up to `timeoutMs` for them, kills what is left, then lets the run log
// `run.stopped` and finish. Later entries change nothing, except that one with `timeoutMs: 0` cuts an active wait.
import type { HarnessSession } from './contracts.js';
import type { AgentError } from './errors.js';
import type { RunOutcome } from './events.js';

export interface RunEnd {
  readonly outcome: RunOutcome;
  readonly error?: AgentError;
}

/** One active session as the routine stops it. */
export interface StopTarget {
  /** The session object of its attempt in flight or its active turn; null when it has none. */
  readonly harnessSession: HarnessSession | null;
  /** Called before `interrupt()` or `kill()`: whatever ends from now on is logged `aborted` (D6). */
  markStopped(): void;
  /** Called after `kill()`: what never confirmed is logged `aborted`, and the session is no longer active (D27). */
  killed(): void;
}

/** What the routine needs from a run. */
export interface Stoppable {
  /** The end fixed at the routine's first entry; null while the run goes on. The run's stopped flag (D27). */
  end: RunEnd | null;
  /** Aborts the signal our handlers got (RFC §14). */
  abortHandlers(): void;
  /** Every active session. */
  targets(): StopTarget[];
  /** Resolves once no session is active. */
  whenIdle(): Promise<void>;
  hasActive(): boolean;
  /** Logs `run.stopped`, closes the sessions and produces the final event. */
  finish(): Promise<void>;
  /** Resolves with the run's final event. */
  readonly finished: Promise<void>;
}

export interface StopOptions {
  readonly timeoutMs: number;
  readonly outcome: RunOutcome;
  readonly error?: AgentError;
}

/** The kill that cuts a run's active wait short. */
const cuts = new WeakMap<Stoppable, () => void>();

/** Interrupts one session: the routine at its entry, and the run for a turn that starts while the routine waits. */
export function interruptTarget(target: StopTarget): void {
  target.markStopped();
  target.harnessSession?.interrupt();
}

function killTarget(target: StopTarget): void {
  target.markStopped();
  target.harnessSession?.kill();
  target.killed();
}

function killAll(run: Stoppable): void {
  for (const target of run.targets()) killTarget(target);
}

/**
 * Stops the run, keeping the outcome and error of the end that entered first; resolves with the final event, never
 * rejects. Synchronous up to its wait: with `timeoutMs: 0` every active session is killed at the call.
 */
export async function stopRun(run: Stoppable, options: StopOptions): Promise<void> {
  if (run.end !== null) {
    // The end stands; a kill only cuts the wait, at the call (D27).
    if (options.timeoutMs === 0) cuts.get(run)?.();
    return run.finished;
  }
  run.end = { outcome: options.outcome, ...(options.error ? { error: options.error } : {}) };
  run.abortHandlers();
  if (run.hasActive() && options.timeoutMs === 0) killAll(run);
  if (run.hasActive()) {
    for (const target of run.targets()) interruptTarget(target);
    let timer: ReturnType<typeof setTimeout> | undefined;
    let cut = (): void => undefined;
    const timeout = new Promise<void>((resolve) => {
      cut = resolve;
      timer = setTimeout(resolve, options.timeoutMs);
    });
    cuts.set(run, () => {
      killAll(run);
      cut();
    });
    await Promise.race([run.whenIdle(), timeout]);
    clearTimeout(timer);
    cuts.delete(run);
    if (run.hasActive()) killAll(run);
  }
  await run.finish();
}
