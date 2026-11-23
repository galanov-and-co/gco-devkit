/** Types for `renovate-run-result.mjs`, which CI runs under plain `node`. */

export const FINISHED: string;
export const ABORT_RESULT: string;
export const FIXED_LINES: readonly string[];

export function finishedRecords(text: string): Record<string, unknown>[];
export function readRun(
  text: string | undefined,
  retry: boolean,
): { code: number; lines: string[]; output: string | undefined };
