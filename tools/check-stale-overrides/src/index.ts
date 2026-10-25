#!/usr/bin/env node
/**
 * `check-stale-overrides` — the retirement checker for every suppression the
 * portfolio's dependency policy admits.
 *
 * `portfolio/rules/devops/security-scanning.md` §6 and
 * `portfolio/rules/devops/licenses.md` §6 require one for every suppression
 * mechanism. Before gco-devkit#191 this tool read the root `package.json` alone,
 * which pnpm 11 ignores: run in a real repo it printed
 * `No overrides found in package.json.` and exited 0 with a live emergency
 * override sitting in `pnpm-workspace.yaml`.
 *
 * Usage:
 *   check-stale-overrides                 report, exit 1 when something is stale
 *   check-stale-overrides --apply         remove the stale entries and re-resolve
 *   check-stale-overrides --skip-registry skip the Renovate half (offline), visibly
 *
 * Interrupt safety: the probe window rewrites pnpm-workspace.yaml in place, so
 * SIGINT/SIGTERM are handled and the tree is restored before exiting. See
 * src/rollback.ts.
 */

import { runCheck } from './check.js';
import { nodeIo } from './node-io.js';
import { printReport } from './report.js';
import { installSignalHandlers } from './rollback.js';

// Before the first probe, never after: the probe window is exactly where an
// uncaught SIGINT leaves pnpm-workspace.yaml as the stripped copy, justification
// comments and all. See src/rollback.ts for what the handler can and cannot save.
installSignalHandlers(
  {
    on: (signal, handler) => {
      process.on(signal, handler);
    },
    exit: (code) => {
      process.exit(code);
    },
  },
  (line) => {
    process.stderr.write(`${line}\n`);
  },
);

// process.cwd(), so the tool operates on the project that invokes it rather than
// its own installation directory inside node_modules.
const outcome = runCheck(
  process.cwd(),
  {
    apply: process.argv.includes('--apply'),
    skipRegistry: process.argv.includes('--skip-registry'),
  },
  nodeIo,
);

printReport(outcome.report, nodeIo);

if (outcome.exitCode === 0 && process.argv.includes('--apply')) {
  const removed = [...outcome.report.removable.overrides, ...outcome.report.removable.allowedVersions];
  if (removed.length > 0) {
    console.log('');
    console.log(`--apply: removed ${removed.join(', ')} from pnpm-workspace.yaml and re-resolved.`);
  }
}

process.exit(outcome.exitCode);
