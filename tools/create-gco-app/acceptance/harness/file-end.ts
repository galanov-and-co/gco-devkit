/**
 * What `setup.ts` does when a test file ends, in an order that always releases the engine.
 *
 * The prune ends the file's turn on the Docker engine ({@link pruneAcceptanceBuilder}): it empties
 * and stops the run's builder, so the next file starts on an empty builder and other runs see the
 * engine free. It runs in a `finally`, so a failed ledger write, reap or cleanup still releases the
 * engine, and it runs after the reap, so no surviving child is still building on the builder. Then
 * the process's turn is released ({@link releaseTurn}), even when the prune failed.
 *
 * A leaf module: it imports nothing from the harness barrel.
 */

import { BUILDX_BUILDER_ENV, pruneAcceptanceBuilder, releaseTurn } from './build-cache.js';

export interface FileEndSteps {
  /** Writes the file's ledger part. */
  readonly flush: () => void;
  /** Kills the child process groups still live. */
  readonly reap: () => void;
  /** Removes the file's temp dirs. */
  readonly cleanup: () => Promise<void>;
  readonly prune?: (builder: string | undefined) => Promise<unknown>;
  readonly release?: () => void;
  readonly env?: NodeJS.ProcessEnv;
}

/** Runs the steps in order; the prune always runs last, and an earlier step's error is rethrown. */
export async function endFile(steps: FileEndSteps): Promise<void> {
  const prune = steps.prune ?? ((builder) => pruneAcceptanceBuilder(builder));
  const env = steps.env ?? process.env;
  const release = steps.release ?? releaseTurn;
  try {
    steps.flush();
  } finally {
    try {
      // Reap BEFORE cleanup: a surviving child still writing into a scaffold dir
      // races `fs.rm` into an ENOTEMPTY, which reads as a flaky teardown rather
      // than the leaked process it is.
      steps.reap();
      await steps.cleanup();
    } finally {
      try {
        await prune(env[BUILDX_BUILDER_ENV]);
      } finally {
        release();
      }
    }
  }
}
