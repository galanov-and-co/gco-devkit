/** `status()`: reads the alarm, the failed rows, the rows being retried and the trip. It writes nothing and never runs the daily step. */
import type { Breaker } from './breaker.js';
import { FAILED_LOG_LIMIT } from './failed.js';
import { OBJECT_WIDE_REF, failedTasks, retryingTasks } from './queries.js';
import type { TaskTable } from './table.js';
import type { SchedulerStatus } from './types.js';

export async function readStatus(
  storage: DurableObjectStorage,
  state: { table: TaskTable; breaker: Breaker; paused: boolean },
): Promise<SchedulerStatus> {
  const nextAlarm = await storage.getAlarm();
  // `exists()`, not `readable()`: a read may run a table upgrade, which writes.
  const exists = state.table.exists();
  const failed = exists ? failedTasks(storage.sql, FAILED_LOG_LIMIT) : { count: 0, oldest: [] };
  const retrying = exists ? retryingTasks(storage.sql, FAILED_LOG_LIMIT) : [];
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
    retryingTasks: retrying.map((task) => ({
      ...task,
      ref: task.ref === OBJECT_WIDE_REF ? undefined : task.ref,
    })),
  };
}
