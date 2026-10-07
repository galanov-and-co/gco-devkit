// A run's id (RFC §13): its form, and the ids in progress in this process, which agent runs and media runs share,
// so one id is never two runs at once.
import { AgentError } from './errors.js';

const RUN_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

/** Runs in progress in this process, until their final event is produced (D8, D20). */
export const inProgress = new Set<string>();

/** The id a run starts under: the one given, or a new one. Throws `invalid` for a bad id or one in progress. */
export function runIdFor(given: string | undefined): string {
  // `globalThis.crypto`, not `node:crypto`: the core imports no Node built-in outside the edge allowlist (D29).
  const runId = given ?? globalThis.crypto.randomUUID();
  if (!RUN_ID.test(runId))
    throw new AgentError('invalid', `runId '${runId}' must match ${String(RUN_ID)}`);
  if (inProgress.has(runId)) throw new AgentError('invalid', `run ${runId} is in progress`);
  return runId;
}
