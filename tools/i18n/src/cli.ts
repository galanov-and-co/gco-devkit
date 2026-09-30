#!/usr/bin/env node
/**
 * gco-i18n <command> [--root <dir>]
 *
 *   sync                     write every locale surface; a second run writes nothing
 *   check [--json]           every check class; never calls a model
 *   preflight [--json]       the shared preflight alone (gco-doctor runs it with --json)
 *   lock import --from <lock> [--into <lock>]
 *   translate --go-ahead <id> --max-calls <n> --max-output-tokens <n> [--only <tag,…>] [--category <row>] [--issues-dry-run]
 *                            fill every shipped language by model under one owner go-ahead's caps (cli/translate.ts)
 *
 * Exit 0 when there is nothing to report, 1 when there are problems, 2 on a usage error.
 */
import path from 'node:path';
import { parseArgs } from 'node:util';

import { check } from './check/index.js';
import { importLock } from './lock/import.js';
import { preflight } from './preflight/index.js';
import { formatReport } from './problem.js';
import type { Problem } from './problem.js';
import { LOCK_FILE, readProduct } from './product.js';
import { sync } from './sync/index.js';

const USAGE =
  'usage: gco-i18n sync | check [--json] | preflight [--json] | lock import --from <lock> [--into <lock>] | translate --go-ahead <id> --max-calls <n> --max-output-tokens <n> …  [--root <dir>]\n';

function report(problems: readonly Problem[], header: string, json: boolean): number {
  if (json) process.stdout.write(`${JSON.stringify({ problems }, null, 2)}\n`);
  else if (problems.length > 0) process.stderr.write(formatReport(problems, header));
  return problems.length > 0 ? 1 : 0;
}

function run(argv: readonly string[]): number {
  const { values, positionals } = parseArgs({
    args: [...argv],
    allowPositionals: true,
    options: {
      root: { type: 'string', default: '.' },
      json: { type: 'boolean', default: false },
      from: { type: 'string' },
      into: { type: 'string' },
    },
  });
  const root = path.resolve(values.root);
  const [command, sub] = positionals;
  if (command === 'lock' && sub === 'import' && values.from !== undefined) {
    const result = importLock(path.resolve(values.from), values.into === undefined ? path.join(root, LOCK_FILE) : path.resolve(values.into));
    for (const pair of result.changed) process.stdout.write(`${pair}\n`);
    return 0;
  }
  const product = readProduct(root);
  if (command === 'sync') {
    const { problems, ready } = preflight(product, 'sync');
    if (ready === undefined) return report(problems, 'nothing was changed', false);
    const result = sync(product, ready);
    process.stdout.write(`i18n sync: ${result.written.length} written, ${result.removed.length} removed\n`);
    return 0;
  }
  if (command === 'check') return report(check(product), 'check failed', values.json);
  if (command === 'preflight') return report(preflight(product, 'doctor').problems, 'nothing was changed', values.json);
  process.stderr.write(USAGE);
  return 2;
}

/** `translate` is loaded only when run, so the other commands never load its modules. */
async function main(argv: readonly string[]): Promise<number> {
  if (argv[0] !== 'translate') return run(argv);
  const { realDeps, translateCommand } = await import('./cli/translate.js');
  return translateCommand(argv.slice(1), realDeps());
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    process.stderr.write(`gco-i18n: ${(error as Error).message}\n`);
    process.exitCode = 2;
  },
);
