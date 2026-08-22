/**
 * Crash safety for the probe window.
 *
 * The checker proves an override load-bearing by REMOVING it and re-resolving,
 * so between `backup()` and `restore()` the pnpm-workspace.yaml on disk is a
 * stripped copy: no `overrides` key, no entries, and none of the justification
 * comments that `portfolio/rules/devops/security-scanning.md` §6 requires every
 * suppression to carry. Interrupt the run inside that window and the developer
 * is left with the stripped file plus the `.override-check-backup` copies.
 *
 * `SIGINT` and `SIGTERM` both default to TERMINATING the process, and that
 * default is the whole danger: it fires from the kernel, mid-instruction, with
 * no chance for the `finally` that would have restored the file.
 *
 * INSTALLING A HANDLER IS THE FIX. It replaces the default disposition, the
 * process survives the signal, and the run's own `restore` puts the tree back on
 * the way out. Measured on this box (node 24, darwin 25.5): with a handler
 * installed, a `SIGINT` delivered while the run sits inside `execFileSync` is
 * swallowed outright — it does not kill the process and the JS callback below is
 * never invoked, at +0 ms, +250 ms or at all.
 *
 * So be precise about what the callback below is for. `runCheck` is synchronous
 * from end to end, so today a signal either arrives during that block (swallowed,
 * per the measurement above) or after `process.exit`. The callback is defence in
 * depth for the day the run gains an `await` and the loop starts turning inside
 * the probe window; it is not the mechanism that makes a developer's Ctrl-C safe
 * right now. Claiming otherwise would be claiming an untested path.
 *
 * The cost of that trade, stated plainly: Ctrl-C no longer stops a run in flight.
 * The run finishes — bounded by the 300 s `pnpm` timeout per probe — and exits
 * normally. A killable-but-destructive checker was the worse of the two.
 *
 * `SIGKILL` and power loss cannot be caught by anything, so the OTHER half of
 * this is in `check.ts`: a run that finds a `.override-check-backup` on startup
 * knows the previous run died inside the window, restores from it, and says so.
 * That recovery needs no signal to be delivered and no handler to run.
 */

/** What a rollback must do: put the managed files back, then clean up. */
type Rollback = () => void;

let armed: Rollback | null = null;

/** Arm the rollback. Called immediately after the backup copies are written. */
export function armRollback(rollback: Rollback): void {
  armed = rollback;
}

/** Disarm. Called once the run's own restore/cleanup has completed. */
export function disarmRollback(): void {
  armed = null;
}

/** For tests and assertions: is a probe window currently open? */
export function isArmed(): boolean {
  return armed !== null;
}

/**
 * Run the armed rollback, if any, exactly once. Returns whether one ran, so the
 * caller can say "restored" rather than guessing.
 */
export function runArmedRollback(): boolean {
  const rollback = armed;
  // Disarm FIRST: a second Ctrl-C while the rollback is running must not start
  // a second one on top of it.
  armed = null;
  if (rollback === null) return false;
  rollback();
  return true;
}

/** The conventional 128 + signal number exit codes. */
export const SIGNAL_EXIT_CODES = { SIGINT: 130, SIGTERM: 143 } as const;

export type HandledSignal = keyof typeof SIGNAL_EXIT_CODES;

/** The slice of `process` the installer needs, so the wiring is unit-testable. */
export interface SignalTarget {
  on(signal: HandledSignal, handler: () => void): void;
  exit(code: number): void;
}

/**
 * Install the handlers. Must be called BEFORE the first probe, since a handler
 * installed later cannot replace a disposition that has already fired.
 */
export function installSignalHandlers(target: SignalTarget, warn: (line: string) => void): void {
  for (const signal of Object.keys(SIGNAL_EXIT_CODES) as HandledSignal[]) {
    target.on(signal, () => {
      let restored: boolean;
      try {
        restored = runArmedRollback();
      } catch (error) {
        // Fail loudly and point at the backups: a rollback that throws leaves
        // the stripped file on disk, and silence there is the worst outcome.
        warn(
          `check-stale-overrides: ${signal} received and the rollback ITSELF failed ` +
            `(${error instanceof Error ? error.message : String(error)}). ` +
            'pnpm-workspace.yaml may still be the stripped probe copy — restore it by hand ' +
            'from the *.override-check-backup file beside it.',
        );
        target.exit(2);
        return;
      }
      warn(
        restored
          ? `check-stale-overrides: ${signal} received — restored pnpm-workspace.yaml and the ` +
              'lockfiles from backup, removed the backups, exiting.'
          : `check-stale-overrides: ${signal} received — no probe was in flight, or it had ` +
              'already completed and restored the tree. Nothing to undo; exiting.',
      );
      target.exit(SIGNAL_EXIT_CODES[signal]);
    });
  }
}
