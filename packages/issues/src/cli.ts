#!/usr/bin/env node
// The `issues` binary: an argument parser over the verb functions, and nothing else.

import { realpathSync } from 'node:fs';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import { flagEnabled, parseArgs } from './args.js';
import { CostLedger } from './budgets.js';
import { OWNER, PROJECT_NUMBER } from './constants.js';
import { refuse, type Logger, type VerbContext } from './context.js';
import { EXIT_OK, runGh, type ExitCode, type GhRunner } from './gh.js';
import { Resolver } from './resolve.js';
import { GLOBAL_FLAGS, removedFlagAdvice, USAGE, VERB_FLAGS, type Verb } from './usage.js';
import { add } from './verbs/add.js';
import { capture } from './verbs/capture.js';
import { park, reject } from './verbs/groom.js';
import { installScripts } from './verbs/install-scripts.js';
import { link } from './verbs/link.js';
import { log as logVerb } from './verbs/log.js';
import { ready } from './verbs/ready.js';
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
  'install-scripts': installScripts,
};

export interface MainOptions {
  argv?: readonly string[];
  gh?: GhRunner;
  log?: Logger;
  owner?: string;
  projectNumber?: number;
  today?: () => string;
  cwd?: string;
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
  const {
    argv = [],
    gh = runGh,
    log = (line = '') => console.log(line),
    owner = OWNER,
    projectNumber = PROJECT_NUMBER,
    today = () => new Date().toISOString().slice(0, 10),
    cwd = process.cwd(),
  } = options;

  const { verb, flags, unknown } = parseArgs(argv);

  if (flags['help'] !== undefined && flagEnabled(flags['help']) && (verb.length === 0 || isVerb(verb))) {
    log(USAGE);
    return EXIT_OK;
  }

  if (!isVerb(verb)) {
    return refuse({
      log,
      lines: [verb.length === 0 ? 'issues: no verb given.' : `issues: unknown verb \`${verb}\`.`, USAGE],
    });
  }

  const allowed: readonly string[] = [...VERB_FLAGS[verb], ...GLOBAL_FLAGS];
  const strays = [
    ...unknown,
    ...Object.keys(flags)
      .filter((flag) => !allowed.includes(flag))
      .map((flag) => `--${flag}`),
  ];
  if (strays.length > 0) {
    return refuse({
      log,
      lines: [`issues ${verb}: unrecognised argument(s): ${strays.join(' ')}`, ...removedFlagAdvice(strays), USAGE],
    });
  }

  const context: VerbContext = {
    flags,
    gh,
    log,
    owner,
    projectNumber,
    today,
    resolver: new Resolver(owner, projectNumber),
    ledger: new CostLedger(),
    cwd,
  };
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
