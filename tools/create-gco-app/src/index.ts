#!/usr/bin/env tsx

import { program } from 'commander';
import { registerCreate } from './commands/create.js';
import { registerAdd } from './commands/add.js';
import { registerDev } from './commands/dev.js';
import { registerCompletion } from './commands/completion.js';
import { COMPLETE_SUBCOMMAND, runCompleteAndExit } from './commands/complete.js';
import { registerHelp } from './commands/help.js';
import packageJson from '../package.json' with { type: 'json' };

// Intercept the hidden __complete subcommand before Commander parses argv,
// otherwise Commander would consume tokens like `--` and option-shaped args
// that the shell stubs pass through verbatim.
if (process.argv[2] === COMPLETE_SUBCOMMAND) {
  void runCompleteAndExit(process.argv.slice(3));
} else {
  program.name('create-gco-app').description('Scaffold generator CLI for gco projects').version(packageJson.version);

  registerCreate(program);
  registerAdd(program);
  registerDev(program);
  registerCompletion(program);
  registerHelp(program);

  program.parse();
}
