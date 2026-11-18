#!/usr/bin/env tsx
/**
 * Run the acceptance files a local change selects (`acceptance/selection.ts`).
 *
 *   tsx scripts/acceptance-affected.ts [--base <ref>] [--plan]
 *
 * The change is every path that differs between the merge base of `<ref>` (default `origin/main`) and `HEAD` and the
 * working tree, untracked files included: what a pull request from this tree would carry. The script prints each
 * path with the rule that matched it and what that rule selects, then the selected files. `--plan` stops there;
 * otherwise the selected files run in their lanes at once, as `test:acceptance` runs the whole suite, and the exit
 * code is non-zero when either lane fails. A change that selects nothing runs nothing and exits 0.
 */

import { execFileSync, spawn } from 'node:child_process';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { type AcceptanceLane, PRIVATE_LANE_FILES } from '../acceptance/harness/lanes.js';
import { ACCEPTANCE_CONCURRENT_LANES_ENV } from '../acceptance/harness/live-stack-timeout.js';
import { type Selection, selectFiles } from '../acceptance/selection.js';
import { suiteFiles } from './acceptance-shards.mjs';

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const USAGE = 'usage: acceptance-affected.ts [--base <ref>] [--plan]';

interface Options {
  readonly base: string;
  readonly plan: boolean;
}

/** The options, or a usage error. */
export function parseArgs(args: readonly string[]): Options | string {
  let base = 'origin/main';
  let plan = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--plan') plan = true;
    else if (arg === '--base' && args[i + 1] !== undefined && !args[i + 1]!.startsWith('--')) base = args[++i]!;
    else return USAGE;
  }
  return { base, plan };
}

function git(cwd: string, args: readonly string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
}

/** Repository-relative paths the working tree changes against the merge base with `base`, untracked included. */
export function changedPaths(cwd: string, base: string): string[] {
  const root = git(cwd, ['rev-parse', '--show-toplevel']);
  const mergeBase = git(root, ['merge-base', base, 'HEAD']);
  const lines = (out: string) => out.split('\n').filter((line) => line !== '');
  return [
    ...new Set([
      ...lines(git(root, ['diff', '--name-only', '--no-renames', mergeBase])),
      ...lines(git(root, ['ls-files', '--others', '--exclude-standard'])),
    ]),
  ].sort();
}

/** The printed plan: each path, its rule and what it selects; then the selected files. */
export function describeSelection(selection: Selection): string {
  const lines: string[] = [];
  for (const m of selection.matches) {
    const selects =
      m.selects === 'all' ? 'everything' : m.selects.length === 0 ? 'nothing' : `${String(m.selects.length)} files`;
    lines.push(`${m.path}`, `  ${m.match ?? (m.selects === 'all' ? '(no rule)' : '(built-in)')}: ${m.reason} -> ${selects}`);
  }
  const head = selection.all ? 'every acceptance file' : `${String(selection.files.length)} acceptance files`;
  lines.push('', `selected: ${head}`, ...selection.files.map((f) => `  ${f}`));
  return `${lines.join('\n')}\n`;
}

/** The selected files split by lane; a lane with no file is left out. */
export function laneFiles(files: readonly string[]): [AcceptanceLane, string[]][] {
  const lanes: [AcceptanceLane, string[]][] = [
    ['shared', files.filter((f) => !PRIVATE_LANE_FILES.includes(f))],
    ['private', files.filter((f) => PRIVATE_LANE_FILES.includes(f))],
  ];
  return lanes.filter(([, list]) => list.length > 0);
}

/** Run one lane's script over its files; resolves to its exit code (1 for a signal). */
function runLane(lane: AcceptanceLane, files: readonly string[], laneCount: number): Promise<number> {
  return new Promise((resolve) => {
    const child = spawn('pnpm', ['run', '--silent', `test:acceptance:${lane}`, ...files], {
      cwd: PACKAGE_ROOT,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, [ACCEPTANCE_CONCURRENT_LANES_ENV]: String(laneCount) },
    });
    for (const [stream, out] of [
      [child.stdout, process.stdout],
      [child.stderr, process.stderr],
    ] as const) {
      createInterface({ input: stream }).on('line', (line) => out.write(`[${lane}] ${line}\n`));
    }
    child.on('error', (err) => {
      process.stderr.write(`[${lane}] could not start: ${err.message}\n`);
      resolve(1);
    });
    child.on('close', (code) => resolve(code ?? 1));
  });
}

async function main(args: readonly string[]): Promise<number> {
  const options = parseArgs(args);
  if (typeof options === 'string') {
    console.error(options);
    return 2;
  }
  const selection = selectFiles(changedPaths(PACKAGE_ROOT, options.base), { suite: suiteFiles(PACKAGE_ROOT) });
  process.stdout.write(`change against the merge base with ${options.base}:\n\n${describeSelection(selection)}`);
  if (options.plan) return 0;
  const lanes = laneFiles(selection.files);
  if (lanes.length === 0) {
    console.log('nothing to run');
    return 0;
  }
  const codes = await Promise.all(lanes.map(([lane, files]) => runLane(lane, files, lanes.length)));
  lanes.forEach(([lane], i) => console.log(`[${lane}] exit ${String(codes[i])}`));
  return codes.every((code) => code === 0) ? 0 : 1;
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
