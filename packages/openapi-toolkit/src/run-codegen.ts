/**
 * Config-driven OpenAPI codegen runner.
 *
 * Usage:
 *   pnpm openapi:codegen           — run codegen for every component that generates from a spec
 *   pnpm openapi:codegen:check     — run codegen check for the same components
 *
 * Steps:
 *   1. Pre-build @packages/openapi (lint → clean → bundle dist/*)
 *   2. Read packages/openapi/config.yaml; select components with an `api` block, and bare
 *      entries declared a later Go service (`server/<name>` or `server/<group>/<name>`) or
 *      Worker (`edge/workers/<name>`)
 *   3. Resolve components (auto-detect language, fill invocation defaults)
 *      Validate structural compliance (targets exist in Makefile / package.json)
 *   4. For each component: run the target (or check target in --check mode)
 *   5. Run client codegen (or check) for all `calls` edges
 *   6. Aggregate results; exit non-zero if any component or client codegen failed
 */

import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { parseConfig } from './config-parser.js';
import type { Config } from './config-types.js';
import { runClientCodegen, runClientCodegenCheck } from './generate-client-codegen.js';
import {
  type Consumer,
  resolveComponent,
  resolveConfigPath,
  selectSelfCodegenComponents,
  validateComponentCompliance,
} from './run-codegen-lib.js';

// The repo root is the directory the codegen is invoked FROM (`process.cwd()`),
// per the documented contract (see config-parser.ts). A previous `__dirname`-
// relative `../../..` derivation broke whenever the toolkit was not installed at
// exactly `<root>/packages/openapi-toolkit` — e.g. a symlinked / linked
// (`useLocalDeps`) install resolves `__dirname` into the *publisher's* checkout,
// pointing codegen at the wrong `packages/openapi`. `pnpm run openapi:codegen`
// always runs with `cwd` = the consuming repo root, so this is equivalent for
// the normal case and correct for linked installs too.
const REPO_ROOT = process.cwd();

const isCheck = process.argv.includes('--check');

// ---------------------------------------------------------------------------
// Step 1: Pre-build @packages/openapi
// ---------------------------------------------------------------------------

console.log('Building @packages/openapi...');
try {
  execSync('pnpm --filter @packages/openapi run build', {
    cwd: REPO_ROOT,
    stdio: 'inherit',
  });
} catch {
  console.error('ERROR: @packages/openapi build failed');
  process.exit(1);
}

// ---------------------------------------------------------------------------
// Step 2: Load config and select the self-codegen components
// ---------------------------------------------------------------------------

const configPath = resolveConfigPath(REPO_ROOT);
const openapiDir = path.join(REPO_ROOT, 'packages', 'openapi');

let fullConfig: Config;
try {
  fullConfig = parseConfig(configPath, openapiDir);
} catch (err) {
  console.error('\nFailed to load config.yaml:', err instanceof Error ? err.message : String(err));
  process.exit(1);
}

const selection = selectSelfCodegenComponents(fullConfig.components, REPO_ROOT);

if (selection.errors.length > 0) {
  console.error('\nComponent selection failed:');
  for (const err of selection.errors) {
    console.error(`  - ${err}`);
  }
  process.exit(1);
}

const rawComponents = selection.components;

console.log(
  `\nFound ${rawComponents.length} component(s) to generate: ${rawComponents.map((c) => c.name).join(', ')}`,
);

// ---------------------------------------------------------------------------
// Step 3: Resolve components and validate structural compliance
// ---------------------------------------------------------------------------

let consumers: Consumer[];
try {
  consumers = rawComponents.map((component) => resolveComponent(component, REPO_ROOT));
} catch (err) {
  console.error('\nComponent resolution failed:', err instanceof Error ? err.message : String(err));
  process.exit(1);
}

const complianceErrors = validateComponentCompliance(consumers, REPO_ROOT);

if (complianceErrors.length > 0) {
  console.error('\nComponent compliance validation failed:');
  for (const err of complianceErrors) {
    console.error(`  - ${err}`);
  }
  process.exit(1);
}

// ---------------------------------------------------------------------------
// Step 4: Run codegen (or check) for each component
// ---------------------------------------------------------------------------

interface ComponentResult {
  path: string;
  status: 'pass' | 'fail';
  error?: string;
}

const results: ComponentResult[] = [];

for (const consumer of consumers) {
  const target = isCheck ? consumer.check : consumer.target;
  const consumerDir = path.join(REPO_ROOT, consumer.path);

  if (!fs.existsSync(consumerDir)) {
    results.push({
      path: consumer.path,
      status: 'fail',
      error: `Directory not found: ${consumer.path}`,
    });
    continue;
  }

  const cmd = buildCommand(consumer.runner, target);
  console.log(`\nRunning [${consumer.path}]: ${cmd}`);

  try {
    execSync(cmd, { cwd: consumerDir, stdio: 'inherit' });
    results.push({ path: consumer.path, status: 'pass' });
  } catch (err) {
    results.push({
      path: consumer.path,
      status: 'fail',
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

// ---------------------------------------------------------------------------
// Step 5: Run client codegen (or check) for all `calls` edges
// ---------------------------------------------------------------------------

interface ClientResult {
  caller: string;
  called: string;
  status: 'pass' | 'fail';
  error?: string;
}

let clientResults: ClientResult[] = [];

{
  const hasCallsEdges = fullConfig.components.some((c) => (c.calls ?? []).length > 0);

  if (hasCallsEdges) {
    console.log('\nRunning client codegen for calls edges...');
    try {
      clientResults = isCheck
        ? await runClientCodegenCheck(fullConfig, REPO_ROOT)
        : await runClientCodegen(fullConfig, REPO_ROOT);
    } catch (err) {
      console.error('\nClient codegen failed:', err instanceof Error ? err.message : String(err));
      process.exit(1);
    }
  }
}

// ---------------------------------------------------------------------------
// Step 6: Aggregate and report
// ---------------------------------------------------------------------------

const passed = results.filter((r) => r.status === 'pass');
const failed = results.filter((r) => r.status === 'fail');

const clientPassed = clientResults.filter((r) => r.status === 'pass');
const clientFailed = clientResults.filter((r) => r.status === 'fail');

console.log('\n' + '─'.repeat(60));
console.log(`OpenAPI codegen ${isCheck ? 'check ' : ''}summary`);
console.log('─'.repeat(60));

if (results.length > 0) {
  console.log('Self-codegen:');
  for (const r of results) {
    const icon = r.status === 'pass' ? 'PASS' : 'FAIL';
    const extra = r.error ? ` — ${r.error}` : '';
    console.log(`  ${icon}  ${r.path}${extra}`);
  }
}

if (clientResults.length > 0) {
  console.log('Client codegen:');
  for (const r of clientResults) {
    const icon = r.status === 'pass' ? 'PASS' : 'FAIL';
    const extra = r.error ? ` — ${r.error}` : '';
    console.log(`  ${icon}  ${r.caller} → ${r.called}${extra}`);
  }
}

console.log('─'.repeat(60));

const totalPassed = passed.length + clientPassed.length;
const totalAll = results.length + clientResults.length;
console.log(`${totalPassed}/${totalAll} targets passed`);

if (failed.length > 0 || clientFailed.length > 0) {
  process.exit(1);
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function buildCommand(runner: string, target: string): string {
  if (runner === 'make') {
    return `make ${target}`;
  }
  return `${runner} run ${target}`;
}
