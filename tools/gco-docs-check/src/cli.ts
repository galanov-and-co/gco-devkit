#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { validateDocs } from './validate.js';
import type { ValidationIssue } from './types.js';

interface CliOptions {
  root: string;
  format: 'text' | 'json';
}

function parseArgs(argv: string[]): CliOptions {
  let root: string | null = null;
  let format: 'text' | 'json' = 'text';
  for (const arg of argv) {
    if (arg === '--format=json') {
      format = 'json';
    } else if (arg === '--format=text') {
      format = 'text';
    } else if (arg.startsWith('--format=')) {
      throw new Error(`Unsupported --format value: ${arg.slice('--format='.length)}. Use json or text.`);
    } else if (arg === '--help' || arg === '-h') {
      printHelp();
      process.exit(0);
    } else if (arg.startsWith('-')) {
      throw new Error(`Unknown flag: ${arg}`);
    } else if (root === null) {
      root = arg;
    } else {
      throw new Error(`Unexpected positional argument: ${arg}`);
    }
  }
  return { root: path.resolve(root ?? process.cwd()), format };
}

function printHelp(): void {
  process.stdout.write(
    [
      'gco-docs-check [path] [--format=text|json]',
      '',
      'Validates a GCO documentation corpus.',
      'Default path: current working directory.',
      '',
      'Auto-detects whether the target is the universal gco-docs corpus (planning/ disallowed)',
      'or a project-local docs corpus (planning/ allowed) by inspecting an adjacent package.json.',
      '',
      'Exit code: 0 if no errors, 1 if any errors. Warnings do not fail the run.',
      '',
    ].join('\n'),
  );
}

function detectAllowPlanning(rootDir: string): boolean {
  const pkgPath = path.join(rootDir, 'package.json');
  if (fs.existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
      if (pkg?.name === '@galanov-and-co/gco-docs') return false;
    } catch {
      // ignore parse errors; fall through
    }
  }
  return true;
}

function formatTextIssues(issues: ValidationIssue[]): string {
  if (issues.length === 0) return 'OK: no issues found.\n';
  const lines: string[] = [];
  for (const issue of issues) {
    const prefix = issue.severity === 'error' ? 'error' : 'warn';
    const where = issue.line ? `${issue.path}:${issue.line}` : issue.path || '<corpus>';
    lines.push(`${prefix}  ${where}  [${issue.code}] ${issue.message}`);
  }
  const errorCount = issues.filter((i) => i.severity === 'error').length;
  const warnCount = issues.filter((i) => i.severity === 'warn').length;
  lines.push('');
  lines.push(`Summary: ${errorCount} error(s), ${warnCount} warning(s).`);
  return lines.join('\n') + '\n';
}

async function main(): Promise<void> {
  let opts: CliOptions;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    process.stderr.write(`gco-docs-check: ${(err as Error).message}\n`);
    process.exit(2);
  }

  // The package.json detection should consider the corpus root *or* its parent.
  // For gco-docs/, the corpus root IS the package directory. For a project,
  // gco-docs-check ./docs has the package.json one level up.
  const detectionRoots = [opts.root, path.dirname(opts.root)];
  let allowPlanning = true;
  for (const candidate of detectionRoots) {
    const detected = detectAllowPlanning(candidate);
    if (detected === false) {
      allowPlanning = false;
      break;
    }
  }

  const issues = validateDocs(opts.root, { allowPlanning });

  if (opts.format === 'json') {
    process.stdout.write(JSON.stringify(issues, null, 2) + '\n');
  } else {
    process.stdout.write(formatTextIssues(issues));
  }

  const hasError = issues.some((i) => i.severity === 'error');
  process.exit(hasError ? 1 : 0);
}

main().catch((err) => {
  process.stderr.write(`gco-docs-check: unexpected error: ${(err as Error).stack ?? err}\n`);
  process.exit(2);
});
