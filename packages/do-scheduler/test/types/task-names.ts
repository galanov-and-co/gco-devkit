/**
 * A name not in the task map does not compile. Type-checked by `pnpm lint:tsc` (`tsc --noEmit --project
 * test/tsconfig.json`), never run: an `@ts-expect-error` line whose call compiles fails the check.
 */
import { createScheduler } from '../../src/index.js';

export function names(ctx: DurableObjectState): void {
  const scheduler = createScheduler(ctx, {
    remind: { run: () => undefined },
    expire: { run: () => undefined },
  });

  void scheduler.schedule('remind', { ref: 'user-1', at: 0 });
  void scheduler.schedule('expire', { at: 0 });
  void scheduler.cancel('remind', { ref: 'user-1' });
  void scheduler.cancel('expire');

  // @ts-expect-error -- `unknown` is not a task name
  void scheduler.schedule('unknown', { ref: 'user-1', at: 0 });
  // @ts-expect-error -- `unknown` is not a task name
  void scheduler.cancel('unknown', { ref: 'user-1' });
  // @ts-expect-error -- a task that runs once needs `at`
  void scheduler.schedule('remind', { ref: 'user-1' });
}
