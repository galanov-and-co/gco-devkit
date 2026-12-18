#!/usr/bin/env node
/**
 * The version read-back (`portfolio/how-to/deploy.md`).
 *
 * 1. Reads the version the deploy step uploaded from WRANGLER_OUTPUT_FILE_PATH: the
 *    `type: "deploy"` entry of `wrangler deploy` (with the targets it published), or the
 *    `type: "version-upload"` entry of `wrangler versions upload` followed by the
 *    `type: "version-deploy"` entry of `wrangler versions deploy` (no targets: it publishes none).
 * 2. Requires `wrangler deployments status --env <env> --json` (an SSR release's
 *    `--config <WRANGLER_CONFIG>` instead) to route exactly that version at 100%. Retried briefly,
 *    because the status read can trail the deploy.
 *
 * A Build Output release (CF_BIN set: the locked `cf`) reads the version from the deploy log
 * (DEPLOY_LOG, `cf deploy` prints `Current Version ID: <id>`; it writes no output file) and requires
 * the latest deployment of `cf workers deployments list --worker <WORKER>`, run in DEPLOY_DIR, to
 * route it at 100%.
 *
 * Runs in the service directory. Environment: OUTPUT_FILE, ENVIRONMENT, WRANGLER_SPEC,
 * WRANGLER_CONFIG, CLOUDFLARE_API_TOKEN. Writes the step outputs `version-id` and `targets`.
 */

import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

export class ReadBackError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ReadBackError';
  }
}

/** A status read that did not finish in STATUS_TIMEOUT_MS. Not retried: a retry is for a status that trails the deploy. */
export class StatusHungError extends ReadBackError {
  constructor(message) {
    super(message);
    this.name = 'StatusHungError';
  }
}

/** The hard bound on one `wrangler deployments status` call. */
export const STATUS_TIMEOUT_MS = 60_000;

/**
 * Runs one status read and returns its stdout, bounded by `timeoutMs`. stderr is piped and
 * forwarded after the call, never inherited: npx leaves wrangler as a grandchild, and one that
 * outlives the kill would otherwise hold the step's own stderr open (the `wrangler tail` hang).
 */
export function runStatusCommand(command, args, timeoutMs = STATUS_TIMEOUT_MS, options = {}) {
  const label = command.endsWith('cf') ? `cf ${args.slice(0, 3).join(' ')}` : 'wrangler deployments status';
  const result = spawnSync(command, args, {
    ...options,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: timeoutMs,
  });
  if (result.stderr) process.stderr.write(result.stderr);
  if (result.error?.code === 'ETIMEDOUT') {
    throw new StatusHungError(`\`${label}\` did not finish within ${timeoutMs / 1000} s.`);
  }
  if (result.status !== 0) {
    throw new ReadBackError(`\`${label}\` exited ${result.status ?? result.signal}.`);
  }
  return result.stdout;
}

/**
 * The version the deploy step uploaded, from wrangler's ND-JSON output file: the last
 * `type: "deploy"` entry, else the last `type: "version-upload"` entry, which a later
 * `type: "version-deploy"` entry must follow (the upload alone routes no traffic).
 */
export function parseDeployEntry(text) {
  let deploy;
  let upload;
  let deployedAfterUpload = false;
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue;
    let parsed;
    try {
      parsed = JSON.parse(line);
    } catch {
      continue;
    }
    if (parsed?.type === 'deploy') deploy = parsed;
    if (parsed?.type === 'version-upload') {
      upload = parsed;
      deployedAfterUpload = false;
    }
    if (parsed?.type === 'version-deploy' && upload !== undefined) deployedAfterUpload = true;
  }
  if (deploy === undefined && upload !== undefined && !deployedAfterUpload) {
    throw new ReadBackError(
      'wrangler wrote a "version-upload" entry and no "version-deploy" after it, so the uploaded version was never deployed.',
    );
  }
  const entry = deploy ?? upload;
  if (entry === undefined) {
    throw new ReadBackError('wrangler wrote no "deploy" entry to its output file, so the uploaded version is unknown.');
  }
  if (typeof entry.version_id !== 'string' || entry.version_id === '') {
    throw new ReadBackError(`wrangler's "${entry.type}" entry carries no version_id: ${JSON.stringify(entry)}`);
  }
  return {
    versionId: entry.version_id,
    targets: Array.isArray(entry.targets) ? entry.targets.filter((t) => typeof t === 'string') : [],
  };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The version `cf deploy` uploaded: the last `Current Version ID: <id>` line of its log. */
export function parseCfDeployLog(text) {
  let id;
  for (const match of text.matchAll(/Current Version ID:\s*(\S+)/g)) id = match[1];
  if (id === undefined) throw new ReadBackError('the cf deploy log has no "Current Version ID" line, so the uploaded version is unknown.');
  if (!UUID.test(id)) throw new ReadBackError(`the cf deploy log names version "${id}", which is not a version id.`);
  return id;
}

/**
 * The latest deployment from `cf workers deployments list` output, as a status `checkStatus` reads.
 * cf prints the API result: `{ deployments: [...] }`, newest first (also accepted inside `result`, or as the bare list).
 */
export function cfLatestDeployment(stdout) {
  const start = stdout.search(/[[{]/);
  if (start === -1) throw new ReadBackError(`no JSON in the deployments output: ${stdout.trim()}`);
  let parsed;
  try {
    parsed = JSON.parse(stdout.slice(start));
  } catch {
    throw new ReadBackError(`the deployments output is not JSON: ${stdout.trim()}`);
  }
  const list = Array.isArray(parsed) ? parsed : (parsed?.deployments ?? parsed?.result?.deployments);
  if (!Array.isArray(list) || list.length === 0) {
    throw new ReadBackError(`the deployments list is empty: ${JSON.stringify(parsed)}`);
  }
  return list[0];
}

/** Throws unless the status routes exactly `versionId` at 100%. */
export function checkStatus(status, versionId) {
  const versions = status?.versions;
  if (!Array.isArray(versions) || versions.length === 0) {
    throw new ReadBackError(`the deployment status lists no versions: ${JSON.stringify(status)}`);
  }
  const shares = versions.map((v) => `${v.version_id} at ${v.percentage}%`).join(', ');
  if (versions.length !== 1 || versions[0].version_id !== versionId || Number(versions[0].percentage) !== 100) {
    throw new ReadBackError(`the active deployment routes ${shares}, not ${versionId} at 100%.`);
  }
}

/** The JSON object in wrangler's stdout, tolerating text around it. */
export function parseStatusOutput(stdout) {
  const start = stdout.indexOf('{');
  const end = stdout.lastIndexOf('}');
  if (start === -1 || end < start) throw new ReadBackError(`no JSON in the status output: ${stdout.trim()}`);
  try {
    return JSON.parse(stdout.slice(start, end + 1));
  } catch {
    throw new ReadBackError(`the status output is not JSON: ${stdout.trim()}`);
  }
}

/** Runs the status read until it agrees or the attempts run out. `parse` turns its stdout into a status. */
export async function readBack({ versionId, runStatus, parse = parseStatusOutput, attempts = 4, delayMs = 5000 }) {
  let last;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      checkStatus(parse(runStatus()), versionId);
      return;
    } catch (error) {
      if (!(error instanceof ReadBackError) || error instanceof StatusHungError) throw error;
      last = error;
      if (attempt < attempts) await sleep(delayMs);
    }
  }
  throw last;
}

function writeOutput(name, value) {
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${name}=${value}\n`);
}

/** The Build Output path: `cf deploy`'s log, then `cf workers deployments list`, from the deploy directory. */
async function mainCf() {
  const { CF_BIN: cf = '', DEPLOY_LOG: log = '', DEPLOY_DIR: cwd = '', WORKER: worker = '' } = process.env;
  if (cf === '' || cwd === '' || worker === '') throw new ReadBackError('CF_BIN, DEPLOY_DIR and WORKER must be set.');
  if (!existsSync(log)) throw new ReadBackError(`the cf deploy log ${log} does not exist.`);
  const versionId = parseCfDeployLog(readFileSync(log, 'utf8'));
  console.log(`Uploaded version: ${versionId}`);
  const runStatus = () => runStatusCommand(cf, ['workers', 'deployments', 'list', '--worker', worker], STATUS_TIMEOUT_MS, { cwd });
  await readBack({ versionId, runStatus, parse: cfLatestDeployment });
  console.log(`The latest deployment of ${worker} routes ${versionId} at 100%.`);
  writeOutput('version-id', versionId);
  writeOutput('targets', '');
}

async function main() {
  if ((process.env.CF_BIN ?? '') !== '') return mainCf();
  const outputFile = process.env.OUTPUT_FILE ?? '';
  const environment = process.env.ENVIRONMENT ?? '';
  const spec = process.env.WRANGLER_SPEC ?? '';
  if (!existsSync(outputFile)) throw new ReadBackError(`wrangler's output file ${outputFile} does not exist.`);
  if (environment === '' || spec === '') throw new ReadBackError('ENVIRONMENT and WRANGLER_SPEC must be set.');

  const { versionId, targets } = parseDeployEntry(readFileSync(outputFile, 'utf8'));
  console.log(`Uploaded version: ${versionId}`);
  console.log(`Targets: ${targets.join(', ') || '(none)'}`);

  // The SSR release's config (WRANGLER_CONFIG, from deploy-target.mjs) is read with --config and no --env.
  const ssrConfig = process.env.WRANGLER_CONFIG ?? '';
  const target = ssrConfig === '' ? ['--env', environment] : ['--config', ssrConfig];
  const runStatus = () => runStatusCommand('npx', ['--yes', spec, 'deployments', 'status', ...target, '--json']);
  await readBack({ versionId, runStatus });
  console.log(`The active deployment routes ${versionId} at 100%.`);
  writeOutput('version-id', versionId);
  writeOutput('targets', targets.join(', '));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch((error) => {
    const text = error instanceof ReadBackError ? error.message : String(error?.stack ?? error);
    for (const line of text.split('\n')) console.log(`::error::Version read-back: ${line}`);
    process.exit(1);
  });
}
