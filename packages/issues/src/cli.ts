#!/usr/bin/env node
// The `issues` binary: an argument parser over the verb functions, and nothing else.

import { realpathSync } from 'node:fs';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import { flagEnabled, parseArgs } from './args.js';
import { createVerbContext, refuse, type VerbContext, type VerbContextOptions } from './context.js';
import { EXIT_CANNOT_RUN, EXIT_OK, type ExitCode } from './gh.js';
import { loadSchema, SchemaError } from './schema/load.js';
import type { IssueSchema } from './schema/types.js';
import { GLOBAL_FLAGS, removedFlagAdvice, usage, VERB_FLAGS, type Verb } from './usage.js';
import { add } from './verbs/add.js';
import { capture } from './verbs/capture.js';
import { park, reject } from './verbs/groom.js';
import { installScripts } from './verbs/install-scripts.js';
import { link } from './verbs/link.js';
import { list } from './verbs/list.js';
import { log as logVerb } from './verbs/log.js';
import { ready } from './verbs/ready.js';
import { schema } from './verbs/schema.js';
import { set } from './verbs/set.js';
import { start } from './verbs/start.js';

export const VERBS: Record<Verb, (context: VerbContext) => Promise<ExitCode>> = {
  capture,
  set,
  park,
  reject,
  ready,
  start,
  log: logVerb,
  add,
  link,
  list,
  'install-scripts': installScripts,
  schema,
};

/** `main`'s options: a command line, plus anything `createVerbContext` accepts except flags. */
export interface MainOptions extends Omit<VerbContextOptions, 'flags'> {
  argv?: readonly string[];
}

function isVerb(name: string): name is Verb {
  return Object.hasOwn(VERBS, name);
}

/**
 * Parse, dispatch, and return the exit code.
 *
 * Every dependency is an option so the tests drive every verb against a `gh` double; a real
 * run passes only `argv`. `argv` defaults to empty rather than to `process.argv` so a verb is
 * only ever selected by a caller that asked for one.
 */
export async function main(options: MainOptions = {}): Promise<ExitCode> {
  const { argv = [], ...rest } = options;
  const log = rest.log ?? ((line = '') => console.log(line));

  const { verb, flags, unknown } = parseArgs(argv);

  // The schema first: the usage text renders its value lists from it, and no verb can act on
  // a vocabulary it cannot read.
  let schema: IssueSchema;
  try {
    schema = rest.schema ?? loadSchema();
  } catch (error) {
    if (!(error instanceof SchemaError)) throw error;
    log(error.message);
    return EXIT_CANNOT_RUN;
  }
  const usageText = usage(schema);

  if (flags['help'] !== undefined && flagEnabled(flags['help']) && (verb.length === 0 || isVerb(verb))) {
    log(usageText);
    return EXIT_OK;
  }

  if (!isVerb(verb)) {
    return refuse({
      log,
      lines: [verb.length === 0 ? 'issues: no verb given.' : `issues: unknown verb \`${verb}\`.`, usageText],
    });
  }

  // `schema` alone takes positional words — its subcommand — and refuses strays itself.
  const positionals = verb === 'schema' ? unknown : [];
  const allowed: readonly string[] = [...VERB_FLAGS[verb], ...GLOBAL_FLAGS];
  const strays = [
    ...(verb === 'schema' ? [] : unknown),
    ...Object.keys(flags)
      .filter((flag) => !allowed.includes(flag))
      .map((flag) => `--${flag}`),
  ];
  if (strays.length > 0) {
    return refuse({
      log,
      lines: [`issues ${verb}: unrecognised argument(s): ${strays.join(' ')}`, ...removedFlagAdvice(strays), usageText],
    });
  }

  const context = createVerbContext({ ...rest, schema, log, flags, positionals });
  const code = await VERBS[verb](context);
  if (flags['verbose'] !== undefined && flagEnabled(flags['verbose'])) {
    for (const line of context.ledger.summary()) log(line);
  }
  return code;
}

/** `main`, with its code set as the process exit code — what the binary runs. */
export async function runCli(options: MainOptions = {}): Promise<ExitCode> {
  const code = await main(options);
  process.exitCode = code;
  return code;
}

/** Whether this module is the process entry point — `node dist/cli.js`, or a bin shim to it. */
function isEntryPoint(): boolean {
  const invoked = process.argv[1];
  if (invoked === undefined) return false;
  try {
    return realpathSync(invoked) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isEntryPoint()) {
  await runCli({ argv: process.argv.slice(2) });
}
