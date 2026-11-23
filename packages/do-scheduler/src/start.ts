/**
 * The object's start, awaited inside `blockConcurrencyWhile` after its migrations. It clears a trip recorded under
 * another version, then reports whether the alarm should be re-armed by the next call. It sets no alarm, because an
 * alarm-woken constructor can read null with its alarm about to run, and never throws, because a throw there resets
 * the object.
 */
import type { Breaker } from './breaker.js';
import { logFailure } from './errors.js';
import { earliestDueAt } from './queries.js';
import type { TaskTable } from './table.js';

export async function startFindsRearm(
  storage: DurableObjectStorage,
  state: { table: TaskTable; breaker: Breaker; paused: boolean },
): Promise<boolean> {
  try {
    if (state.breaker.state === 'tripped') {
      state.breaker.clearIfOtherVersion();
    }
    // An unreadable trip still marks: the re-arm then sets the retry, so armed rows keep a wake.
    if (state.paused || state.breaker.state === 'tripped') {
      return false;
    }
    if ((await storage.getAlarm()) !== null) {
      return false;
    }
    return state.table.readable() && earliestDueAt(storage.sql) !== null;
  } catch (error) {
    logFailure('start', error);
    state.table.forget();
    return false;
  }
}
