/**
 * The per-class sweep line: one `do_sweep_summary` however many objects, so a product's monitor can count trips per
 * class. `fields` are the product's own, added to the line; they can't replace the line's. It needs no Durable Object context, so a sweep in the host or in a caller Worker imports it.
 */
import { log } from './log.js';
import type { SchedulerStatus } from './types.js';

export function logSweepSummary(
  className: string,
  statuses: readonly Pick<SchedulerStatus, 'trip' | 'failedTaskCount'>[],
  fields: Readonly<Record<string, unknown>> = {},
): void {
  let tripped = 0;
  let failedTasks = 0;
  for (const status of statuses) {
    tripped += status.trip === null ? 0 : 1;
    failedTasks += status.failedTaskCount;
  }
  log('info', 'do_sweep_summary', {
    ...fields,
    class: className,
    objects: statuses.length,
    tripped,
    failedTasks,
  });
}
