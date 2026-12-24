/**
 * Cloudflare's spend limit, as `setAlarm()` and SQL report it: a plain error with this message. The scheduler turns it
 * into a typed `SpendLimitError` and logs it once, so a host can tell a blocked account from a failing store.
 */
import { errorFields, log } from './log.js';

export const SPEND_CAP_MESSAGE = "Exceeded the account's spending cap for Durable Objects";

export class SpendLimitError extends Error {
  override readonly name = 'SpendLimitError';

  /** `operation` is the scheduler step the block stopped, such as `schedule_task` or `start`. */
  constructor(
    readonly operation: string,
    options?: ErrorOptions,
  ) {
    super(SPEND_CAP_MESSAGE, options);
  }
}

function isSpendCap(error: unknown): boolean {
  return error instanceof Error && error.message.includes(SPEND_CAP_MESSAGE);
}

/** The typed error for a spend-cap failure, logged once; `undefined` for any other failure. */
function typed(operation: string, error: unknown): SpendLimitError | undefined {
  if (error instanceof SpendLimitError) {
    return error;
  }
  if (!isSpendCap(error)) {
    return undefined;
  }
  const limit = new SpendLimitError(operation, { cause: error });
  log('error', 'scheduler_spend_limit', { operation, ...errorFields(limit) });
  return limit;
}

/** For a step that must not throw: a spend-cap failure is logged typed, any other as `scheduler_run_failed`. */
export function logFailure(operation: string, error: unknown): void {
  if (typed(operation, error) === undefined) {
    log('error', 'scheduler_run_failed', { operation, ...errorFields(error) });
  }
}

/** For a caller's call: runs `step`, and a spend-cap failure leaves it as a logged `SpendLimitError`. */
export async function typedFailures<R>(operation: string, step: () => Promise<R>): Promise<R> {
  try {
    return await step();
  } catch (error) {
    throw typed(operation, error) ?? error;
  }
}
