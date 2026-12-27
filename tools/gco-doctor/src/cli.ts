#!/usr/bin/env node
/**
 * gco-doctor — GCO project compliance and production-readiness checker.
 *
 * Usage:
 *   gco-doctor [--root <path>]              default root: current working directory
 *   gco-doctor --rule <name>                run a single named rule
 *   gco-doctor --list                       list available rules
 *
 * GCO_DOCTOR_PRODUCTION=true makes an error of what only warns while a site is being built (`seo`).
 */
import path from 'node:path';

import { readManifest } from './manifest.js';
import type { ProjectManifest } from './manifest.js';
import { formatResults } from './output.js';
import { rules, runRules } from './runner.js';

async function main(): Promise<void> {
  const argv = process.argv.slice(2);

  if (argv.includes('--list')) {
    for (const rule of rules) console.log(rule.name);
    return;
  }

  let root = process.cwd();
  let ruleName: string | undefined;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--root') {
      const value = argv[i + 1];
      if (!value) {
        console.error('--root requires a path argument');
        process.exit(1);
      }
      root = path.resolve(value);
      i++;
    } else if (arg === '--rule') {
      const value = argv[i + 1];
      if (!value) {
        console.error('--rule requires a rule name');
        process.exit(1);
      }
      ruleName = value;
      i++;
    } else {
      console.error(`Unknown argument: ${arg ?? ''}`);
      process.exit(1);
    }
  }

  let manifest: ProjectManifest;
  try {
    manifest = await readManifest(root);
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }

  const results = await runRules(root, manifest, ruleName);
  const { output, hasIssues } = formatResults(manifest.name, manifest, results);
  console.log(output);
  process.exit(hasIssues ? 1 : 0);
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
