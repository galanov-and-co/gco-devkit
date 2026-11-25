/** `status()`: reads the alarm, the failed rows and the trip. It writes nothing and never runs the daily step. */
import type { Breaker } from './breaker.js';
import { FAILED_LOG_LIMIT } from './failed.js';
import { OBJECT_WIDE_REF, failedTasks } from './queries.js';
import type { TaskTable } from './table.js';
import type { SchedulerStatus } from './types.js';

export async function readStatus(
  storage: DurableObjectStorage,
  state: { table: TaskTable; breaker: Breaker; paused: boolean },
): Promise<SchedulerStatus> {
  const nextAlarm = await storage.getAlarm();
  // `exists()`, not `readable()`: the first read in a wake may run a table upgrade, which writes.
  const failed = state.table.exists()
    ? failedTasks(storage.sql, FAILED_LOG_LIMIT)
    : { count: 0, oldest: [] };
  return {
    nextAlarm,
    paused: state.paused,
    trip: state.breaker.trip,
    failedTaskCount: failed.count,
    failedTasks: failed.oldest.map((task) => ({
      task: task.task,
      ref: task.ref === OBJECT_WIDE_REF ? undefined : task.ref,
      failedAt: task.failedAt,
    })),
  };
}
