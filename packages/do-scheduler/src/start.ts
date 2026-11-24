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
    // An unreadable trip still marks, so armed rows keep a wake: the call's re-arm acts as the guard allows.
    if (state.paused || state.breaker.state === 'tripped') {
      return false;
    }
    const alarm = await storage.getAlarm();
    // workerd 1.20261110.1 stores a past time as the moment it was set, so an overdue row can sit under a later alarm
    // that is already due: that alarm is left to fire.
    if ((alarm !== null && alarm <= Date.now()) || !state.table.readable()) {
      return false;
    }
    const first = earliestDueAt(storage.sql);
    return first !== null && (alarm === null || first < alarm);
  } catch (error) {
    logFailure('start', error);
    state.table.forget();
    return false;
  }
}
