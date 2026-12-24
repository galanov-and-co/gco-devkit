/**
 * A name not in the task map does not compile, nor does a schedule with both `at` and `cron`. Type-checked by
 * `pnpm lint:tsc` (`tsc --noEmit --project test/tsconfig.json`), never run: an `@ts-expect-error` line whose call
 * compiles fails the check.
 */
import { createScheduler } from '../../src/index.js';

export function names(ctx: DurableObjectState): void {
  const scheduler = createScheduler(ctx, {
    remind: { run: () => undefined },
    expire: { run: () => undefined },
  });

  void scheduler.scheduleTask('remind', { ref: 'user-1', at: 0 });
  void scheduler.scheduleTask('expire', { at: 0 });
  void scheduler.cancelTask('remind', { ref: 'user-1' });
  void scheduler.cancelTask('expire');

  // @ts-expect-error -- `unknown` is not a task name
  void scheduler.scheduleTask('unknown', { ref: 'user-1', at: 0 });
  // @ts-expect-error -- `unknown` is not a task name
  void scheduler.cancelTask('unknown', { ref: 'user-1' });
  // @ts-expect-error -- a task needs `at` or `cron`
  void scheduler.scheduleTask('remind', { ref: 'user-1' });

  void scheduler.scheduleTask('remind', { ref: 'user-1', cron: 'H 3 * * *' });
  void scheduler.scheduleTask('expire', { cron: '*/5 * * * *' });
  // @ts-expect-error -- a task runs once at `at` or repeats on `cron`, never both
  void scheduler.scheduleTask('remind', { ref: 'user-1', at: 0, cron: 'H 3 * * *' });
}
