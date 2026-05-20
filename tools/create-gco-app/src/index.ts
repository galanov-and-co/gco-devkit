#!/usr/bin/env tsx

import { program } from 'commander';
import { registerCreate } from './commands/create.js';
import { registerAdd } from './commands/add.js';
import { registerDev } from './commands/dev.js';
import packageJson from '../package.json' with { type: 'json' };

program.name('create-gco-app').description('Scaffold generator CLI for gco projects').version(packageJson.version);

registerCreate(program);
registerAdd(program);
registerDev(program);

program.parse();
