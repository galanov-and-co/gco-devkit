/**
 * Repeating tasks' times. `cron-parser` parses every expression; the package adds only two rules of its own: an
 * expression has exactly five fields, in UTC, so a task runs at most once a minute, and `H` is always seeded with the
 * object's id, the task and its ref, so each object gets its own time, the same on every parse.
 */
// The parser's module alone, without the root's crontab-file parser and its `fs` loads (cron-parser.d.ts).
import { CronExpressionParser } from 'cron-parser/dist/CronExpressionParser.js';

/** The seed `H` takes for one task row: the same object, task and ref give the same text on every wake. */
export function hashSeed(objectId: string, task: string, ref: string): string {
  return JSON.stringify([objectId, task, ref]);
}

/**
 * The first time `expression` matches strictly after `after` (Unix ms), in UTC. Throws a `TypeError` for an
 * expression without exactly five fields (a seconds field, or a predefined `@daily`) or one the parser refuses.
 */
export function nextMatch(expression: string, seed: string, after: number): number {
  const fields = expression.trim().split(/\s+/).length;
  if (fields !== 5) {
    throw new TypeError(
      `do-scheduler: \`cron\` must have five fields (minute hour day-of-month month day-of-week), got ${String(fields)} in "${expression}"`,
    );
  }
  try {
    return CronExpressionParser.parse(expression, { currentDate: after, tz: 'UTC', hashSeed: seed })
      .next()
      .getTime();
  } catch (error) {
    throw new TypeError(
      `do-scheduler: \`cron\` "${expression}" does not parse: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
