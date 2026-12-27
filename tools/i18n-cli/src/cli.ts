#!/usr/bin/env node
/**
 * gco-i18n <command> [--root <dir>]
 *
 *   sync [--component <name>]…
 *                            write every locale surface and the copies of the "translate": false texts; a second run
 *                            writes nothing. --component scopes the run to
 *                            the named components and the product-level files (an image's build context)
 *   check [--json] [--base <ref> [--message-file <f>]] [--class <name>]
 *                            every check class (scope shrink only with --base), or one; never calls a model
 *   preflight [--json]       the shared preflight alone (gco-doctor runs it with --json)
 *   lock import --from <lock> [--into <lock>]
 *   translate --go-ahead <id> --max-calls <n> --max-output-tokens <n> [--only <tag,…>] [--retry-disputed]
 *             [--keys <key,…> [--note <text>]] [--category <row>] [--issues-dry-run]
 *                            fill every shipped language by model under one owner go-ahead's caps (cli/translate.ts)
 *   translate --max-calls 0  the same without a model: what a transform or a copy writes; exit 1 when a text needs one
 *   bundle-inputs (--metafile <f> | --record <f>) [--base-dir <dir>] [--outdir <dir> [--max-gzip <bytes>]]
 *                            what a Worker script was built from, and its gzip size (cli/gates.ts)
 *   pseudo-scan [--wrangler-log <f> [--no-assets]] [--upload-form <f>] [--dir <dir>]…
 *                            (--no-assets requires --wrangler-log and --upload-form)
 *                            a pseudo-locale path or text in an upload or an export (cli/gates.ts)
 *
 * gco-i18n [<command>] --help | -h   the usage (the command's own where it has one) on stdout, exit 0; runs nothing
 * gco-i18n --version                 the version in package.json on stdout, exit 0
 *
 * Exit 0 when there is nothing to report, 1 when there are problems, 2 on a usage error or when a gate could not
 * check anything. A flag `parseArgs` refuses is a usage error: what was refused, then the usage, on stderr.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { CHECK_CLASSES, check, checkGitClass } from './check/index.js';
import type { CheckClass } from './check/index.js';
import { flags, HELP, UsageError } from './cli/args.js';
import { bundleInputsCommand, pseudoScanCommand } from './cli/gates.js';
import { importLock } from './lock/import.js';
import { preflight } from './preflight/index.js';
import { formatReport } from './problem.js';
import type { Problem } from './problem.js';
import { LOCK_FILE, readProduct, SPEC_FILE } from './product.js';
import { sync } from './sync/index.js';

const CHECK_USAGE = `usage: gco-i18n check [--json] [--base <ref> [--message-file <file>]] [--class ${CHECK_CLASSES.join(' | ')}] [--root <dir>]\n`;
const USAGE =
  'usage: gco-i18n sync [--component <name>]… | check [--json] [--base <ref> [--message-file <f>]] [--class <name>] | preflight [--json] | lock import --from <lock> [--into <lock>] | translate --go-ahead <id> --max-calls <n> --max-output-tokens <n> … | bundle-inputs … | pseudo-scan …  [--root <dir>]\n' +
  '       gco-i18n [<command>] --help | gco-i18n --version\n';

function report(problems: readonly Problem[], header: string, json: boolean): number {
  if (json) process.stdout.write(`${JSON.stringify({ problems }, null, 2)}\n`);
  else if (problems.length > 0) process.stderr.write(formatReport(problems, header));
  return problems.length > 0 ? 1 : 0;
}

function run(argv: readonly string[]): number {
  const { values, positionals } = flags(argv[0] === 'check' ? CHECK_USAGE : USAGE, () =>
    parseArgs({
      args: [...argv],
      allowPositionals: true,
      options: {
        root: { type: 'string', default: '.' },
        json: { type: 'boolean', default: false },
        from: { type: 'string' },
        into: { type: 'string' },
        base: { type: 'string' },
        class: { type: 'string' },
        'message-file': { type: 'string' },
        component: { type: 'string', multiple: true },
        help: HELP,
        version: { type: 'boolean', default: false },
      },
    }),
  );
  const scope = values.component;
  const root = path.resolve(values.root);
  const [command, sub] = positionals;
  const usage = command === 'check' ? CHECK_USAGE : USAGE;
  // Before anything is read or refused: --help runs no command, whatever else is on the line.
  if (values.help) {
    process.stdout.write(usage);
    return 0;
  }
  if (values.version) {
    // The tool has one version, so the flag stands alone; the commands main() dispatches refuse it as unknown.
    if (command !== undefined) {
      process.stderr.write(usage);
      return 2;
    }
    const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };
    process.stdout.write(`${manifest.version}\n`);
    return 0;
  }
  // Only sync is scoped: check and preflight judge the whole checkout, and would otherwise ignore it in silence.
  if (scope !== undefined && command !== 'sync') {
    process.stderr.write(USAGE);
    return 2;
  }
  if (command === 'lock' && sub === 'import' && values.from !== undefined) {
    const result = importLock(path.resolve(values.from), values.into === undefined ? path.join(root, LOCK_FILE) : path.resolve(values.into));
    for (const pair of result.changed) process.stdout.write(`${pair}\n`);
    for (const tag of result.skipped) process.stdout.write(`skipped ${tag}: not in the registry\n`);
    return 0;
  }
  if (command === 'check') {
    const only = values.class as CheckClass | undefined;
    // --base and --message-file are read only by scope shrink, which runs only with --base: --message-file without
    // --base, or either with another --class, would be ignored in silence.
    const scopeWithoutBase = values.base === undefined && (only === 'scope-shrink' || values['message-file'] !== undefined);
    const scopeFlags = values.base !== undefined || values['message-file'] !== undefined;
    const scopeWithoutShrink = scopeFlags && only !== undefined && only !== 'scope-shrink';
    if ((only !== undefined && !CHECK_CLASSES.includes(only)) || scopeWithoutBase || scopeWithoutShrink) {
      process.stderr.write(CHECK_USAGE);
      return 2;
    }
    const options = { base: values.base, messageFile: values['message-file'], only };
    const problems = only === 'budget' || only === 'scope-shrink' ? checkGitClass(root, only, options) : check(readProduct(root), options);
    return report(problems, 'check failed', values.json);
  }
  const product = readProduct(root);
  if (command === 'sync') {
    // An unreadable spec names no component; the Spec row reports it.
    const unknown = typeof product.spec === 'string' ? [] : (scope ?? []).filter((name) => !product.components.some((c) => c.name === name));
    if (unknown.length > 0) {
      // Every component the spec lists, in its order, the Workers gco-i18n skips among them.
      const listed = new Set([...product.components.map((c) => c.name), ...product.plainWorkers]);
      const spec = typeof product.spec === 'string' ? {} : product.spec;
      const ordered = Array.isArray(spec['components'])
        ? (spec['components'] as unknown[]).flatMap((c) => {
            const name = typeof c === 'object' && c !== null ? String((c as Record<string, unknown>)['name']) : undefined;
            return name !== undefined && listed.has(name) ? [name] : [];
          })
        : [...listed];
      const names = [...new Set(ordered)].join(', ') || 'none';
      const quoted = (list: readonly string[]): string => list.map((name) => `"${name}"`).join(', ');
      const plain = unknown.filter((name) => product.plainWorkers.includes(name));
      const absent = unknown.filter((name) => !plain.includes(name));
      const what = [
        ...(absent.length > 0 ? [`${SPEC_FILE} has no component ${quoted(absent)}`] : []),
        ...(plain.length > 0
          ? [`${quoted(plain)} ${plain.length === 1 ? 'is a Worker' : 'are Workers'} without "i18n": true in ${SPEC_FILE}, which gco-i18n skips`]
          : []),
      ].join('; ');
      process.stderr.write(`gco-i18n sync: ${what}; its components are ${names}.\n`);
      return 2;
    }
    const { problems, ready } = preflight(product, 'sync', { components: scope });
    if (ready === undefined) return report(problems, 'nothing was changed', false);
    const result = sync(product, ready, { components: scope });
    process.stdout.write(`i18n sync: ${result.written.length} written, ${result.removed.length} removed\n`);
    if (result.fromTool.length > 0) {
      process.stdout.write(`i18n sync: ${result.fromTool.join(', ')} resolve${result.fromTool.length === 1 ? 's' : ''} no FormatJS install of ${result.fromTool.length === 1 ? 'its' : 'their'} own; the data came from gco-i18n's.\n`);
    }
    for (const tag of result.dropped) {
      process.stdout.write(`i18n sync: the registry excludes ${tag}; dropped its entries from ${LOCK_FILE}. Delete i18n/${tag}.json if it is still there.\n`);
    }
    return 0;
  }
  if (command === 'preflight') return report(preflight(product, 'doctor').problems, 'nothing was changed', values.json);
  process.stderr.write(USAGE);
  return 2;
}

const STDIO = { out: (text: string) => process.stdout.write(text), err: (text: string) => process.stderr.write(text) };

/** `translate` is loaded only when run, so the other commands never load its modules. */
async function main(argv: readonly string[]): Promise<number> {
  if (argv[0] === 'bundle-inputs') return bundleInputsCommand(argv.slice(1), STDIO);
  if (argv[0] === 'pseudo-scan') return pseudoScanCommand(argv.slice(1), STDIO);
  if (argv[0] !== 'translate') return run(argv);
  const { realDeps, translateCommand } = await import('./cli/translate.js');
  return translateCommand(argv.slice(1), realDeps());
}

main(process.argv.slice(2))
  .then((code) => {
    process.exitCode = code;
    return code;
  })
  .catch((error: unknown) => {
    process.stderr.write(`gco-i18n: ${(error as Error).message}\n${error instanceof UsageError ? error.usage : ''}`);
    process.exitCode = 2;
  });
