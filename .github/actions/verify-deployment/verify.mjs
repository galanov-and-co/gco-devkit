#!/usr/bin/env node
/**
 * Verifies a deployed site. Every check runs,
 * a table is printed, and the run fails at the end if any check failed.
 *
 * The site URL is an origin, or an origin and a path when several frontends share a host and
 * none serves its `/` (https://example.com/admin/). Every request below is made under that path,
 * except the www redirect, which is a zone rule and is checked at the host.
 *
 * 1. Status: GET <site-url>/ follows redirects to a 200, retried for 60 s.
 * 2. Indexing: on production no `noindex` in X-Robots-Tag or <meta name="robots">;
 *    on any other environment `noindex` is required.
 * 3. www redirect (opt-in): https://www.<host>/verify-path?q=1 answers 301 or 308 with
 *    Location https://<host>/verify-path?q=1.
 * 4. Version probe (when a version id is given and the Worker has a `main`): `wrangler tail
 *    --format json --version-id <id>` runs while a request marked `x-deploy-check: <marker>`
 *    goes to <site-url><probe path> every 5 s (the probe path is under the site URL's path); a tail event carrying the marker passes, 60 s without
 *    one fails. The JSON tail prints nothing when it connects, so probing starts with the
 *    tail and the resend covers the connection race. The tail runs in its own process group
 *    and the whole group is killed afterwards: `npx` leaves wrangler as a grandchild, which
 *    would otherwise outlive the probe and hold this process open on its output pipe.
 *    A Build Output release (deployed by cf) is probed with `cf observability tail --worker <name>`
 *    filtered to the version (`cfTailArgs`), from the locked cf (CF_BIN) in an empty directory
 *    outside the checkout (PROBE_DIR; default `$RUNNER_TEMP/gco-cf-probe`, or a fresh one under
 *    the system temp directory when RUNNER_TEMP is unset). It streams Workers Logs, where the
 *    website writes one `deploy_check` line with the marker of a request marked in this script's
 *    form, digits-digits (`src/utils/deploy-check.ts` in create-gco-app's website template). An
 *    invocation log shows the marker too, in the request headers, so a website without that line
 *    passes while its invocation logs are on. The Build Output's Worker config must turn
 *    observability and Workers Logs on, else the probe fails before any tail with that reason
 *    (`cfProbeBlocker`).
 * 5. Project hook: <service-path>/scripts/verify-deploy.sh, run with $1 = site URL and
 *    DEPLOY_ENVIRONMENT set. The Cloudflare token is removed from its environment. It is killed
 *    after 3 minutes, the figure the deploy jobs' timeout-minutes are derived from.
 */

import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { writeOutputs } from '../step-output.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));

export const HOOK = 'scripts/verify-deploy.sh';

/** An origin, optionally followed by a path; no query or fragment. */
export const SITE_URL = /^https?:\/\/[^/?#]+(\/[^?#]*)?$/;
export const MARKER_HEADER = 'x-deploy-check';

/** Every request this script makes is bounded: a hung connection fails its check instead of the job. */
export const FETCH_TIMEOUT_MS = 15_000;

const CF_LINE_HINT =
  "With invocation logs off, the website must write the `deploy_check` line (create-gco-app's src/utils/deploy-check.ts).";

/** `o.tailTarget`: the config arguments the tail ran with (`configFor`); a static Worker's are `--env <env>`. */
function tailFailureHint(o) {
  if (o.cfWorker !== undefined) {
    return (
      `Failing command: \`cf observability tail ${cfTailArgs(o.cfWorker, o.versionId).slice(2).join(' ')}\`. ` +
      'It needs Worker metadata access for the token and Workers Logs on for the Worker.'
    );
  }
  const target = (o.tailTarget ?? ['--env', o.environment]).join(' ');
  return (
    `Failing command: \`wrangler tail ${target} --version-id ${o.versionId}\`. ` +
    'A Cloudflare authentication error (code 10000) in its output means the API refused the token for it.'
  );
}

/**
 * The project hook's whole environment: PATH, HOME, the GITHUB_* run context and
 * DEPLOY_ENVIRONMENT. An allowlist, so no deploy credential reaches a project script: a
 * GITHUB_* name carrying TOKEN or SECRET is dropped too.
 */
export function hookEnv(source, environment) {
  const env = {};
  for (const [key, value] of Object.entries(source)) {
    if (value === undefined) continue;
    const allowed = key === 'PATH' || key === 'HOME' || key.startsWith('GITHUB_');
    if (allowed && !/TOKEN|SECRET/i.test(key)) env[key] = value;
  }
  env.DEPLOY_ENVIRONMENT = environment;
  return env;
}

/** The `cf` arguments that stream the invocation events of one version of `worker`. */
export function cfTailArgs(worker, versionId) {
  const filters = {
    filterCombination: 'and',
    filters: [{ key: '$workers.scriptVersion.id', type: 'string', operation: 'eq', value: versionId }],
  };
  return ['observability', 'tail', '--worker', worker, '--filters', JSON.stringify(filters)];
}

/** The marker of one run. The website logs no other form, so a run by hand sends digits too. */
export function runMarker(env) {
  return `${env.GITHUB_RUN_ID ?? process.pid}-${env.GITHUB_RUN_ATTEMPT ?? Date.now()}`;
}

/** Why `cf observability tail` cannot see the probe for this Build Output Worker config, or undefined. */
export function cfProbeBlocker(worker) {
  const observability = worker?.observability;
  if (observability?.enabled !== true) {
    return 'the Worker config does not turn observability on, so Workers Logs record no request for the tail';
  }
  if (observability.logs?.enabled === false) {
    return 'the Worker config turns Workers Logs off, so the tail sees no log line';
  }
  return undefined;
}

/** Spawns a command in its own process group, so `stopTree` can reach its descendants. */
export function spawnDetached(command, args, options = {}) {
  return spawn(command, args, { ...options, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
}

function signalTree(child, signal) {
  try {
    process.kill(-child.pid, signal);
  } catch {
    try {
      child.kill(signal);
    } catch {
      // Already gone.
    }
  }
}

/** SIGINT to the child's process group, a grace period, then SIGKILL to whatever is left. */
async function stopTree(child, exit, d) {
  signalTree(child, 'SIGINT');
  await Promise.race([exit, d.sleep(5000)]);
  signalTree(child, 'SIGKILL');
  child.stdout?.destroy();
  child.stderr?.destroy();
}

/** Whether a response's headers or HTML ask robots not to index. */
export function hasNoindex(headers, body) {
  const header = headers.get('x-robots-tag') ?? '';
  if (/noindex/i.test(header)) return true;
  for (const tag of body.match(/<meta\b[^>]*>/gi) ?? []) {
    if (/\bname\s*=\s*["']?robots["']?/i.test(tag) && /\bcontent\s*=\s*["'][^"']*noindex/i.test(tag)) {
      return true;
    }
  }
  return false;
}

async function checkStatus(o, d) {
  const url = `${o.siteUrl}/`;
  const deadline = d.now() + d.statusDeadlineMs;
  let last = 'no response';
  for (;;) {
    try {
      const response = await d.fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
      const body = await response.text();
      if (response.status === 200) {
        return { row: { result: 'pass', detail: `${url} answered 200` }, response, body };
      }
      last = `HTTP ${response.status}`;
    } catch (error) {
      last = String(error?.cause?.message ?? error?.message ?? error);
    }
    if (d.now() >= deadline) {
      return { row: { result: 'fail', detail: `${url} gave ${last} for ${d.statusDeadlineMs / 1000} s` } };
    }
    await d.sleep(d.statusIntervalMs);
  }
}

function checkIndexing(o, status) {
  if (status.response === undefined) return { result: 'skip', detail: 'no 200 response to read' };
  const noindex = hasNoindex(status.response.headers, status.body);
  if (o.environment === 'production') {
    return noindex
      ? { result: 'fail', detail: 'production asks robots not to index (X-Robots-Tag or meta robots)' }
      : { result: 'pass', detail: 'no noindex on production' };
  }
  return noindex
    ? { result: 'pass', detail: `noindex present on ${o.environment}` }
    : { result: 'fail', detail: `${o.environment} must carry noindex (X-Robots-Tag or meta robots)` };
}

async function checkWww(o, d) {
  if (!o.expectWwwRedirect) return { result: 'skip', detail: 'expect-www-redirect is false' };
  const host = new URL(o.siteUrl).host;
  const from = `https://www.${host}/verify-path?q=1`;
  const want = `https://${host}/verify-path?q=1`;
  try {
    const response = await d.fetch(from, { redirect: 'manual', signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    const location = response.headers.get('location');
    if ((response.status === 301 || response.status === 308) && location === want) {
      return { result: 'pass', detail: `${from} -> ${response.status} ${want}` };
    }
    return {
      result: 'fail',
      detail: `${from} answered ${response.status} ${location ?? '(no Location)'}; expected 301 or 308 to ${want}`,
    };
  } catch (error) {
    return { result: 'fail', detail: `${from} failed: ${error?.cause?.message ?? error?.message ?? error}` };
  }
}

async function checkVersion(o, d) {
  if (o.versionId === '') return { result: 'skip', detail: 'no version-id given' };
  if (!o.hasMain) return { result: 'skip', detail: 'the Worker has no main, so static assets never invoke it' };
  if (o.probeBlocker !== undefined) return { result: 'fail', detail: `version probe impossible: ${o.probeBlocker}` };

  const child = d.spawnTail(o.versionId);
  let stdout = '';
  let stderr = '';
  let exited;
  child.stdout?.on('data', (chunk) => (stdout += chunk));
  child.stderr?.on('data', (chunk) => (stderr += chunk));
  const exit = new Promise((resolve) => {
    child.on('exit', (code, signal) => {
      exited = code ?? signal;
      resolve();
    });
    child.on('error', (error) => {
      stderr += String(error);
      exited ??= 'spawn error';
      resolve();
    });
  });

  const url = `${o.siteUrl}${o.versionProbePath}`;
  const deadline = d.now() + d.tailTimeoutMs;
  let sent = 0;
  let nextSend = d.now();
  try {
    for (;;) {
      if (stdout.includes(o.marker)) {
        return { result: 'pass', detail: `version ${o.versionId} answered ${url} (${sent} request(s) sent)` };
      }
      if (exited !== undefined) {
        const tail = stderr.trim().split('\n').slice(-3).join(' / ') || '(no output)';
        const tool = o.cfWorker !== undefined ? 'cf observability tail' : 'wrangler tail';
        return { result: 'fail', detail: `${tool} exited ${exited} before the marker arrived: ${tail}. ${tailFailureHint(o)}` };
      }
      if (d.now() >= deadline) {
        return {
          result: 'fail',
          detail: `no tail event from version ${o.versionId} carried the marker within ${d.tailTimeoutMs / 1000} s (${sent} request(s) sent to ${url})${o.cfWorker === undefined ? '' : `. ${CF_LINE_HINT}`}`,
        };
      }
      if (d.now() >= nextSend) {
        sent += 1;
        nextSend = d.now() + d.probeIntervalMs;
        d.fetch(url, {
          headers: { [MARKER_HEADER]: o.marker },
          redirect: 'manual',
          signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        })
          .then((r) => r.arrayBuffer())
          .catch(() => {});
      }
      await Promise.race([d.sleep(d.pollMs), exit]);
    }
  } finally {
    await stopTree(child, exit, d);
  }
}

function checkHook(o, d) {
  const hook = path.join(o.servicePath, HOOK);
  if (!existsSync(hook)) return { result: 'skip', detail: `no ${HOOK}` };
  const result = d.runHook(hook, [o.siteUrl], { cwd: o.servicePath, env: hookEnv(process.env, o.environment) });
  return result.status === 0
    ? { result: 'pass', detail: `${HOOK} exited 0` }
    : { result: 'fail', detail: `${HOOK} exited ${result.status ?? result.signal}` };
}

export const DEFAULT_DEPS = {
  fetch: (...args) => globalThis.fetch(...args),
  sleep: (ms) => sleep(ms),
  now: () => Date.now(),
  runHook: (file, args, options) => spawnSync('bash', [file, ...args], { ...options, stdio: 'inherit', timeout: 180_000 }),
  spawnTail: () => {
    throw new Error('no tail command configured');
  },
  statusDeadlineMs: 60_000,
  statusIntervalMs: 5_000,
  tailTimeoutMs: 60_000,
  probeIntervalMs: 5_000,
  pollMs: 250,
};

/** Runs every check and returns the rows; never throws for a failed check. */
export async function runChecks(options, deps = {}) {
  const d = { ...DEFAULT_DEPS, ...deps };
  const o = {
    expectWwwRedirect: false,
    versionId: '',
    versionProbePath: '/',
    hasMain: false,
    ...options,
    siteUrl: options.siteUrl.replace(/\/+$/, ''),
  };
  const status = await checkStatus(o, d);
  return [
    { check: 'Status', ...status.row },
    { check: 'Indexing', ...checkIndexing(o, status) },
    { check: 'www redirect', ...(await checkWww(o, d)) },
    { check: 'Version probe', ...(await checkVersion(o, d)) },
    { check: 'Project hook', ...checkHook(o, d) },
  ];
}

export function renderTable(rows) {
  const lines = ['| Check | Result | Detail |', '|---|---|---|'];
  for (const row of rows) lines.push(`| ${row.check} | ${row.result} | ${row.detail.replaceAll('|', '\\|')} |`);
  return lines.join('\n');
}

/**
 * The config the deploy read (`../deploy-workers/deploy-target.mjs`). A Build Output release's
 * entry Worker config gives `{ hasMain, target, cfWorker, probeBlocker }`: a Worker with a bundle
 * (`manifest.mainModule`) is probed by name. Otherwise wrangler.toml with `--env`: returns
 * `{ hasMain, target }`, `target` being the wrangler arguments `tail` takes.
 */
export async function configFor(servicePath, environment, readerDir) {
  const { effectiveConfig, findConfigFile, loadReader } = await import(
    pathToFileURL(path.join(HERE, '..', 'deploy-workers', 'wrangler-reader.mjs')).href
  );
  const { deployTarget, readBuildOutput } = await import(
    pathToFileURL(path.join(HERE, '..', 'deploy-workers', 'deploy-target.mjs')).href
  );
  const chosen = deployTarget(servicePath, environment);
  if (chosen.layout === 'cf') {
    const { worker } = readBuildOutput(path.join(servicePath, chosen.config));
    return {
      hasMain: typeof worker?.manifest?.mainModule === 'string',
      target: ['--worker', chosen.worker],
      cfWorker: chosen.worker,
      probeBlocker: cfProbeBlocker(worker),
    };
  }
  const target = ['--env', environment];
  const configPath = findConfigFile(servicePath);
  if (configPath === undefined) return { hasMain: false, target };
  const { read } = await loadReader(readerDir);
  return { hasMain: effectiveConfig(read, configPath, environment).hasMain, target };
}

/** `node verify.mjs target`: writes the step output `layout` the deploy chose, so the action installs the right tool. */
async function writeLayout() {
  const { deployTarget } = await import(pathToFileURL(path.join(HERE, '..', 'deploy-workers', 'deploy-target.mjs')).href);
  const { layout } = deployTarget(path.resolve(process.env.SERVICE_PATH || '.'), process.env.ENVIRONMENT ?? '');
  console.log(`Deploy layout: ${layout}`);
  writeOutputs({ layout });
}

async function main() {
  if (process.argv[2] === 'target') return writeLayout();
  const env = process.env;
  const siteUrl = env.SITE_URL ?? '';
  const environment = env.ENVIRONMENT ?? '';
  if (!SITE_URL.test(siteUrl)) throw new Error(`SITE_URL "${siteUrl}" is not an origin, or an origin and a path.`);
  if (environment === '') throw new Error('ENVIRONMENT is not set.');
  const servicePath = path.resolve(env.SERVICE_PATH || '.');
  const versionId = env.VERSION_ID ?? '';
  const probePath = env.VERSION_PROBE_PATH || '/';
  const { hasMain, target, cfWorker, probeBlocker } =
    versionId === ''
      ? { hasMain: false, target: ['--env', environment] }
      : await configFor(servicePath, environment, env.READER_DIR ?? '');
  // cf runs in an empty directory of its own outside the checkout: no cloudflare.config.ts or .env
  // there or above it changes what it loads.
  let probeDir = env.PROBE_DIR ?? '';
  if (cfWorker !== undefined) {
    if (probeDir === '') {
      probeDir = env.RUNNER_TEMP ? path.join(env.RUNNER_TEMP, 'gco-cf-probe') : mkdtempSync(path.join(tmpdir(), 'gco-cf-probe-'));
    }
    if ((env.CF_BIN ?? '') === '') throw new Error('CF_BIN is not set: a Build Output release is probed with the locked cf.');
    const { checkDeployDir } = await import(pathToFileURL(path.join(HERE, '..', 'deploy-workers', 'deploy-target.mjs')).href);
    checkDeployDir(probeDir, env.GITHUB_WORKSPACE);
    mkdirSync(probeDir, { recursive: true });
  }

  const rows = await runChecks(
    {
      siteUrl,
      environment,
      expectWwwRedirect: env.EXPECT_WWW_REDIRECT === 'true',
      versionId,
      versionProbePath: probePath.startsWith('/') ? probePath : `/${probePath}`,
      servicePath,
      hasMain,
      tailTarget: target,
      cfWorker,
      probeBlocker,
      marker: runMarker(env),
    },
    {
      spawnTail: (id) =>
        cfWorker !== undefined
          ? spawnDetached(env.CF_BIN ?? '', cfTailArgs(cfWorker, id), {
              cwd: probeDir,
              env: { ...process.env, CF_SEND_TELEMETRY: 'false', CLOUDFLARE_DEPENDENCIES_INSTRUMENTATION: 'false' },
            })
          : spawnDetached(
              'npx',
              ['--yes', env.WRANGLER_SPEC ?? '', 'tail', ...target, '--format', 'json', '--version-id', id],
              { cwd: servicePath, env: process.env },
            ),
    },
  );
  const table = renderTable(rows);
  console.log(table);
  if (env.GITHUB_STEP_SUMMARY) {
    appendFileSync(env.GITHUB_STEP_SUMMARY, `## Deployment verification (${environment})\n\n${siteUrl}\n\n${table}\n`);
  }
  const failed = rows.filter((r) => r.result === 'fail');
  for (const row of failed) console.log(`::error::Verify ${row.check}: ${row.detail}`);
  writeOutputs({ checked: true });
  // Exit explicitly: a handle left by a check must not turn a finished verification into a hang.
  process.exit(failed.length > 0 ? 1 : 0);
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  main().catch((error) => {
    console.log(`::error::Verify: ${error?.message ?? error}`);
    process.exit(1);
  });
}
