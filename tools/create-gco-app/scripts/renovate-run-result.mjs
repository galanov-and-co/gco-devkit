#!/usr/bin/env node
/**
 * Whether a Renovate run aborted because the repository changed under it.
 *
 *   node tools/create-gco-app/scripts/renovate-run-result.mjs <log file>
 *   RETRY=true node tools/create-gco-app/scripts/renovate-run-result.mjs <log file>
 *
 * `devkit-renovate.yml` runs it after each Renovate step on the JSON-lines log file Renovate writes
 * (`RENOVATE_LOG_FILE`). It reads the last `Repository finished` record and writes `aborted=true` to
 * `$GITHUB_OUTPUT` when its `result` is `repository-changed`, else `aborted=false`.
 *
 * WHY. Renovate clones once per run and pushes each branch with `--force-with-lease`, so a branch that moved after
 * the clone (a records push, a person) rejects the push `(stale info)`. Renovate then abandons the whole repository
 * with the result `repository-changed`, logged at info, and exits 0, so the job is green and what was left waits for
 * the next run. The first read warns and the workflow runs Renovate once more; the retry clones afresh. The retry read
 * (`RETRY=true`) warns when the retry aborted too; nothing more runs.
 *
 * Renovate opens the file for append, so after a retry it holds two records, the retry's last. The retry read
 * requires two: with one, the retry ended without writing its own (a crash), and the first pass's result would be
 * read as the retry's. A file that cannot be read, a file with no record, or a retry read with fewer than two fails with an
 * `::error::`, since the read did not happen; the step fails and nothing retries.
 *
 * THE LOG IS DATA. The container wrote it, and a log line can carry any text, a workflow command (`::…::`) included.
 * Every line goes through `JSON.parse`, a line that is not a JSON object is skipped, and only `msg` and `result` are
 * compared. Nothing read from the file is printed or written to `$GITHUB_OUTPUT`: every message below is fixed text.
 *
 * Node built-ins only and plain JavaScript, so the hosted runner's own Node runs it with no install.
 */

import { appendFileSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** The `msg` of the record Renovate logs once per repository run, at info, with its `result`. */
export const FINISHED = 'Repository finished';
/** The result of a run that abandoned the repository partway through. */
export const ABORT_RESULT = 'repository-changed';

const WARN_FIRST =
  '::warning::Renovate abandoned the repository (repository-changed). The run retries once.';
const WARN_RETRY =
  '::warning::The retry aborted too: Renovate abandoned the repository again (repository-changed), and nothing more runs. The next dispatch or the daily run moves what is left.';
const ERROR_UNREADABLE =
  "::error::Renovate's log file could not be read, so its result is unknown.";
const ERROR_NO_RECORD = `::error::Renovate's log file holds no ${FINISHED} record, so its result was not read.`;
const ERROR_ONE_RECORD = `::error::Renovate's log file holds one ${FINISHED} record, so the retry wrote none and its result was not read.`;
const ERROR_USAGE = '::error::usage: GITHUB_OUTPUT=<file> renovate-run-result.mjs <log file>';
const DONE_FIRST = 'Renovate finished without an abort.';
const DONE_RETRY = 'The retry finished without an abort.';

/** Every line the script prints. Nothing else may reach stdout, since the runner executes a `::` line. */
export const FIXED_LINES = [
  WARN_FIRST,
  WARN_RETRY,
  ERROR_UNREADABLE,
  ERROR_NO_RECORD,
  ERROR_ONE_RECORD,
  ERROR_USAGE,
  DONE_FIRST,
  DONE_RETRY,
];

/**
 * The `Repository finished` records of a log file's text, in order. Lines that are not a JSON object are skipped.
 * @param {string} text
 * @returns {Record<string, unknown>[]}
 */
export function finishedRecords(text) {
  const records = [];
  for (const line of text.split('\n')) {
    let value;
    try {
      value = JSON.parse(line);
    } catch {
      continue;
    }
    if (value === null || typeof value !== 'object' || Array.isArray(value)) continue;
    if (value.msg === FINISHED) records.push(value);
  }
  return records;
}

/**
 * The read: what to print, what to write to `$GITHUB_OUTPUT`, and the exit code. `text` is `undefined` for a
 * file that could not be read.
 * @param {string | undefined} text
 * @param {boolean} retry
 * @returns {{ code: number, lines: string[], output: string | undefined }}
 */
export function readRun(text, retry) {
  if (text === undefined) return { code: 1, lines: [ERROR_UNREADABLE], output: undefined };
  const records = finishedRecords(text);
  if (records.length === 0) return { code: 1, lines: [ERROR_NO_RECORD], output: undefined };
  if (retry && records.length < 2) return { code: 1, lines: [ERROR_ONE_RECORD], output: undefined };
  const aborted = records[records.length - 1].result === ABORT_RESULT;
  if (aborted)
    return { code: 0, lines: [retry ? WARN_RETRY : WARN_FIRST], output: 'aborted=true\n' };
  return { code: 0, lines: [retry ? DONE_RETRY : DONE_FIRST], output: 'aborted=false\n' };
}

function main() {
  const file = process.argv[2];
  const outputFile = process.env.GITHUB_OUTPUT;
  if (!file || !outputFile) {
    console.log(ERROR_USAGE);
    return 1;
  }
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    text = undefined;
  }
  const { code, lines, output } = readRun(text, process.env.RETRY === 'true');
  for (const line of lines) console.log(line);
  if (output !== undefined) appendFileSync(outputFile, output);
  return code;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main();
}
