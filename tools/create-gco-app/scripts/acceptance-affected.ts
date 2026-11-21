#!/usr/bin/env tsx
/**
 * Run the acceptance files a local change selects (`acceptance/selection.ts`).
 *
 *   tsx scripts/acceptance-affected.ts [--base <ref>] [--plan]
 *
 * The change is every path that differs between the merge base of `<ref>` (default `origin/main`) and `HEAD` and the
 * working tree, untracked files included: what a pull request from this tree would carry. The script prints each
 * path with the rule that matched it and what that rule selects, then the selected files. A root-template path selects
 * by the scaffold's emitted change, the scaffold list at the merge base against the working tree's: each emitted path
 * is printed with its class. A working-tree list not rewritten after a root edit gives an empty emitted change, which
 * selects everything; `acceptance:inventory:write` rewrites it. Locally the plan is advisory, and CI decides. `--plan` stops there;
 * otherwise the selected files run in their lanes at once, as `test:acceptance` runs the whole suite, and the exit
 * code is non-zero when either lane fails. A change that selects nothing runs nothing and exits 0.
 */

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { type AcceptanceLane, PRIVATE_LANE_FILES } from '../acceptance/harness/lanes.js';
import {
  PACKAGE,
  readScaffoldList,
  SCAFFOLD_LIST,
  type ScaffoldLists,
  type Selection,
  selectFiles,
} from '../acceptance/selection.js';
import { runLane } from './acceptance-lane-run.js';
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

/** The merge base of `base` and `HEAD`, and the repository root. */
function mergeBaseOf(cwd: string, base: string): { root: string; mergeBase: string } {
  const root = git(cwd, ['rev-parse', '--show-toplevel']);
  return { root, mergeBase: git(root, ['merge-base', base, 'HEAD']) };
}

/** Repository-relative paths the working tree changes against the merge base with `base`, untracked included. */
export function changedPaths(cwd: string, base: string): string[] {
  const { root, mergeBase } = mergeBaseOf(cwd, base);
  const lines = (out: string) => out.split('\n').filter((line) => line !== '');
  return [
    ...new Set([
      ...lines(git(root, ['diff', '--name-only', '--no-renames', mergeBase])),
      ...lines(git(root, ['ls-files', '--others', '--exclude-standard'])),
    ]),
  ].sort();
}

/** The scaffold lists at the merge base with `base` and in the working tree. */
export function scaffoldLists(cwd: string, base: string): ScaffoldLists {
  const { root, mergeBase } = mergeBaseOf(cwd, base);
  const file = `${PACKAGE}/${SCAFFOLD_LIST}`;
  return {
    base: readScaffoldList(`the merge base ${mergeBase}`, () =>
      execFileSync('git', ['show', `${mergeBase}:${file}`], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }),
    ),
    head: readScaffoldList('the working tree', () => readFileSync(path.join(root, file), 'utf8')),
  };
}

/** The printed plan: each path, its rule and what it selects; each emitted path and its class; then the selected files. */
export function describeSelection(selection: Selection): string {
  const lines: string[] = [];
  for (const m of selection.matches) {
    const selects =
      m.selects === 'all'
        ? 'everything'
        : m.selects === 'output'
          ? 'by the scaffold output'
          : m.selects.length === 0
            ? 'nothing'
            : `${String(m.selects.length)} files`;
    lines.push(`${m.path}`, `  ${m.match ?? (m.selects === 'all' ? '(no rule)' : '(built-in)')}: ${m.reason} -> ${selects}`);
  }
  if (selection.output !== undefined) {
    lines.push('', `scaffold output: ${selection.output.reason}`);
    for (const e of selection.output.emitted) {
      lines.push(`  ${e.path}: ${e.leaf ? 'root leaf file -> the cross-cutting set' : 'everything'}`);
    }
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

async function main(args: readonly string[]): Promise<number> {
  const options = parseArgs(args);
  if (typeof options === 'string') {
    console.error(options);
    return 2;
  }
  const selection = selectFiles(changedPaths(PACKAGE_ROOT, options.base), {
    suite: suiteFiles(PACKAGE_ROOT),
    lists: () => scaffoldLists(PACKAGE_ROOT, options.base),
  });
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
