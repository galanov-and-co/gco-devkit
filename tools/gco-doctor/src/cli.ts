#!/usr/bin/env node
/**
 * gco-doctor — GCO project compliance and production-readiness checker.
 *
 * Usage:
 *   gco-doctor [--root <path>]              default root: current working directory
 *   gco-doctor --rule <name>                run a single named rule
 *   gco-doctor --rule docs --docs-path <p>  validate a docs corpus at an arbitrary path
 *   gco-doctor --list                       list available rules
 */
import path from 'node:path';
import { readManifest } from './manifest.js';
import type { ProjectManifest } from './manifest.js';
import { rules, runRules } from './runner.js';
import type { RuleOptions } from './types.js';
import { formatResults } from './output.js';

async function main(): Promise<void> {
  const argv = process.argv.slice(2);

  if (argv.includes('--list')) {
    for (const rule of rules) console.log(rule.name);
    return;
  }

  let root = process.cwd();
  let ruleName: string | undefined;
  let docsPath: string | undefined;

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
    } else if (arg === '--docs-path') {
      const value = argv[i + 1];
      if (!value) {
        console.error('--docs-path requires a path argument');
        process.exit(1);
      }
      docsPath = path.resolve(value);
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
    if (ruleName === 'docs') {
      manifest = {
        name: path.basename(root),
        spec: { org: '', domain: '', components: [], databases: [] },
      };
    } else {
      console.error(err instanceof Error ? err.message : String(err));
      process.exit(1);
    }
  }

  const options: RuleOptions | undefined = docsPath !== undefined ? { docsPath } : undefined;
  const results = await runRules(root, manifest, ruleName, options);
  const { output, hasIssues } = formatResults(manifest.name, manifest, results);
  console.log(output);
  process.exit(hasIssues ? 1 : 0);
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
