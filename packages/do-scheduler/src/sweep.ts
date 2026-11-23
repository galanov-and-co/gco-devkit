/**
 * The per-class sweep line: one `do_sweep_summary` however many objects, so a product's monitor can count trips per
 * class. Pure, with no Durable Object context, so a sweep in the host or in a caller Worker imports it.
 */
import { log } from './log.js';
import type { SchedulerStatus } from './types.js';

export function logSweepSummary(
  className: string,
  statuses: readonly Pick<SchedulerStatus, 'trip' | 'failedTaskCount'>[],
): void {
  let tripped = 0;
  let failedTasks = 0;
  for (const status of statuses) {
    tripped += status.trip === null ? 0 : 1;
    failedTasks += status.failedTaskCount;
  }
  log('info', 'do_sweep_summary', {
    class: className,
    objects: statuses.length,
    tripped,
    failedTasks,
  });
}
