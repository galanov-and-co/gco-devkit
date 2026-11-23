#!/usr/bin/env node
/**
 * Holds the merged hosted acceptance job to each file the planner selected.
 *
 * The job runs the visual and Hermes files in one vitest invocation. A path argument is a filter, so a selected file
 * that matches nothing drops out of the run while the other keeps vitest's exit code at 0. This reads the run's
 * per-file times report (`harness/reporters.ts`) and fails unless every selected file is in it with the state `passed`.
 *
 *   node scripts/acceptance-hosted-check.mjs <times.json> <visual flag> <hermes flag>
 *
 * Exit 0 when every selected file passed, 1 when one did not, 2 on a usage error or an unreadable report.
 */

import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

import { HERMES_FILE, VISUAL_FILE } from './acceptance-shards.mjs';

/** The files the planner's two flags select. A flag that is neither `true` nor `false` throws. */
export function selectedHostedFiles(visual, hermes) {
  for (const [name, flag] of [
    ['visual', visual],
    ['hermes', hermes],
  ]) {
    if (flag !== 'true' && flag !== 'false')
      throw new Error(`the ${name} flag is "${String(flag)}"`);
  }
  return [...(visual === 'true' ? [VISUAL_FILE] : []), ...(hermes === 'true' ? [HERMES_FILE] : [])];
}

/** One line per selected file that is missing from the report or did not pass; a run that selected none is a problem. */
export function hostedResultProblems(report, selected) {
  if (selected.length === 0) return ['the hosted job ran with no file selected'];
  const files = Array.isArray(report?.files) ? report.files : [];
  return selected.flatMap((file) => {
    const states = files.filter((entry) => entry?.file === file).map((entry) => entry.state);
    if (states.length === 0) return [`${file} is not in the run's report`];
    return states.every((state) => state === 'passed') ? [] : [`${file} is ${states.join(', ')}`];
  });
}

function main(args) {
  if (args.length !== 3) {
    console.error('usage: acceptance-hosted-check.mjs <times.json> <visual flag> <hermes flag>');
    return 2;
  }
  const [reportPath, visual, hermes] = args;
  let selected;
  let report;
  try {
    selected = selectedHostedFiles(visual, hermes);
    report = JSON.parse(readFileSync(reportPath, 'utf8'));
  } catch (err) {
    console.error(`::error title=Hosted acceptance::${err.message}`);
    return 2;
  }
  const problems = hostedResultProblems(report, selected);
  for (const problem of problems) console.error(`::error title=Hosted acceptance::${problem}`);
  if (problems.length === 0) console.log(`Passed: ${selected.join(', ')}`);
  return problems.length === 0 ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2));
}
