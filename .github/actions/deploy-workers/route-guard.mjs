#!/usr/bin/env node
/**
 * The route guard: every route declared in the checkable `zone_name` form, no pattern
 * another Worker holds, and no production route change the dispatch did not declare
 * (`portfolio/how-to/deploy.md`).
 *
 *   node route-guard.mjs pre    before the deploy
 *   node route-guard.mjs post   after it
 *
 * A Build Output release (BUILD_OUTPUT set: the release's own Build Output, which deploy-target.mjs
 * names) is read from its entry Worker's `worker.config.json` instead (`buildOutputConfig`): its
 * `fetch` triggers are the routes (`zone` is the zone name), its `domains` are custom domains and
 * refused, and its `scheduled` triggers, `workersDev` and `previewUrls` are printed. The same route
 * checks apply; `pre` then always chooses `cf`, the one `cf deploy --prebuilt --no-provision --force`
 * that writes every trigger its Build Output declares.
 *
 * Runs in the service directory. Environment: READER_DIR (from install-wrangler-reader.sh),
 * ENVIRONMENT, ROUTE_CHANGE ('true' or anything else), CLOUDFLARE_API_TOKEN, and optionally
 * CLOUDFLARE_API_BASE_URL (tests point it at a local server). wrangler.toml is read for ENVIRONMENT.
 *
 * Both modes refuse a config the guard cannot check: a `custom_domain`, a route given by
 * `zone_id` or as a bare string, and a declared pattern another script holds. A config with no
 * route passes (a Durable Object host or a binding-only Worker has no route).
 *
 * `pre` lists the live routes of every declared zone and compares those bound to this
 * script with the declared set. On production (`production` or `prod`, per
 * `../deploy-environment/environments.mjs`) a difference fails before anything uploads,
 * unless the dispatch said `route-change: true`. Elsewhere the difference is printed and
 * wrangler applies it.
 *
 * `pre` also chooses the deploy command, written as the step output `command`:
 *
 *   versions  nothing but the Worker version changes: live routes match, the live cron
 *             schedules equal the declared `triggers.crons` (when the config has the key), `workers_dev` and `preview_urls`
 *             are declared false and are off live, and the config declares nothing else only
 *             `wrangler deploy` applies (`deployOnlyFeatures` in wrangler-reader.mjs: Durable
 *             Object migrations or exports, queue consumers, workflows, containers). The deploy
 *             runs `wrangler versions upload` and `wrangler versions deploy <id>@100%`, which
 *             write no trigger, so a token with Workers Scripts Edit and only Workers Routes
 *             Read (a deploy token that cannot change routes) deploys.
 *   deploy    anything else, and always a config that declares no route. `wrangler deploy`
 *             writes every trigger, and the routes whenever the config declares any. A config
 *             that declares no route writes no route: its earlier routes stay bound. A Worker
 *             that declares any Durable Object migration takes this path on every deploy,
 *             applied or not.
 *
 * `deploy` and `cf` would write unchanged routes too, so `pre` also writes `leave-routes-out`: `true`
 * when either is chosen and the live routes match the declared ones. leave-routes-out.mjs then takes
 * them out of the config the deploy gets, and only a deploy that changes routes needs Workers Routes
 * Edit. The guard itself changes nothing and reads the declared routes, before the deploy and after.
 *
 * The schedule and workers.dev reads use the account of the declared zone and need Workers
 * Scripts Read on the Worker; `pre` makes them only when the rest already allows `versions`.
 *
 * `post` requires live to equal declared. wrangler's zone-API fallback adds routes and never
 * deletes them, so a removed route can survive the deploy; that case names the route to
 * delete. Only the declared zones are read: a route in a zone the config has dropped
 * entirely is not seen. A config that declares no route is not compared with live routes at
 * all, and `wrangler deploy` with no route publishes none, leaving the Worker's earlier
 * routes bound: both modes then say the routes were not compared, never that they match.
 */

import { appendFileSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { environmentClass, unknownEnvironment } from '../deploy-environment/environments.mjs';
import { ReaderError, effectiveConfig, findConfigFile, loadReader } from './wrangler-reader.mjs';

export class GuardError extends Error {
  constructor(message) {
    super(message);
    this.name = 'GuardError';
  }
}

/** The deploy workflows read the token by a name their caller may set; no other secret stands in for an empty one. */
export const EMPTY_TOKEN =
  'the Cloudflare token is empty: the secret the deploy names with `cloudflare-api-token-secret` has no value.';
export const DEFAULT_API_BASE = 'https://api.cloudflare.com/client/v4';

/** A hung Cloudflare API call fails the guard instead of holding the job to its timeout. */
export const FETCH_TIMEOUT_MS = 15_000;

const ROUTE_CHANGE_HELP =
  'Re-dispatch with `route-change: true`, using a CLOUDFLARE_API_TOKEN that has ' +
  'Zone › Workers Routes › Edit on the zone (the shared organization token CLOUDFLARE__CI__WORKERS_RW_TOKEN has it).';

/**
 * The Worker name and routes of one environment, as wrangler's own reader resolves them:
 * top-level routes inherit into an environment that declares none, and an
 * environment's own `routes` replace them.
 */
export function readRoutes(read, configPath, env) {
  const { name, routes } = effectiveConfig(read, configPath, env);
  return { script: name, routes };
}

/**
 * A Build Output Worker config (`workers/default/worker.config.json`) in the shape
 * `effectiveConfig` gives: routes in the `{ pattern, zone_name }` form `checkForms` reads, a
 * `custom_domain` entry per declared domain (refused there), the cron schedules, and the
 * workers.dev and preview URL flags as declared (undefined when the config leaves them out).
 */
export function buildOutputConfig(worker) {
  const triggers = Array.isArray(worker?.triggers) ? worker.triggers : [];
  const routes = [];
  for (const trigger of triggers) {
    if (trigger?.type !== 'fetch') continue;
    routes.push(trigger.zone === undefined ? { pattern: trigger.pattern } : { pattern: trigger.pattern, zone_name: trigger.zone });
  }
  for (const domain of Array.isArray(worker?.domains) ? worker.domains : []) {
    routes.push({ pattern: typeof domain === 'string' ? domain : domain?.hostname, custom_domain: true });
  }
  return {
    name: typeof worker?.name === 'string' && worker.name !== '' ? worker.name : undefined,
    routes,
    crons: triggers.filter((t) => t?.type === 'scheduled').map((t) => t.schedule),
    workersDev: worker?.workersDev,
    previewUrls: worker?.previewUrls,
    deployOnly: [],
  };
}

/** The `cf` deploy every Build Output release runs (`dry-run` aside): no provisioning, no prompt. */
export const CF_DEPLOY = 'cf deploy --prebuilt --no-provision --force';

/**
 * Live routes are read only in declared zones, so a config with no route reads none and its
 * live routes are never compared.
 */
const NOT_COMPARED = 'No route declared, so live routes were not compared.';

/**
 * Splits declared routes into the checkable `{ pattern, zone_name }` pairs and the reasons
 * the rest are refused. An empty input gives neither.
 */
export function checkForms(routes) {
  const ok = [];
  const errors = [];
  for (const route of routes) {
    if (typeof route === 'string') {
      errors.push(
        `route "${route}" is a bare string. Write it as { pattern = "${route}", zone_name = "<zone>" }: ` +
          'the guard looks zones up by name.',
      );
      continue;
    }
    if (route === null || typeof route !== 'object' || typeof route.pattern !== 'string') {
      errors.push(`route ${JSON.stringify(route)} has no pattern.`);
      continue;
    }
    if (route.custom_domain === true) {
      errors.push(
        `route "${route.pattern}" is a custom domain. Custom domains create DNS records and are ` +
          'invisible to the zone-route reads, so GCO does not use them. Use a zone route.',
      );
      continue;
    }
    if (route.zone_id !== undefined) {
      errors.push(
        `route "${route.pattern}" names its zone by zone_id. Use zone_name: the guard looks zones up by name.`,
      );
      continue;
    }
    if (typeof route.zone_name !== 'string' || route.zone_name === '') {
      errors.push(`route "${route.pattern}" has no zone_name. Add the zone it belongs to.`);
      continue;
    }
    ok.push({ pattern: route.pattern, zone_name: route.zone_name });
  }
  return { ok, errors };
}

/**
 * The live cron schedules and workers.dev state of `script`, read in `account`.
 * Returns `{ crons, workersDev, previewUrls }`.
 */
export async function readLiveTriggers(script, account, { fetch, token, base }) {
  const prefix = `${base}/accounts/${account}/workers/scripts/${encodeURIComponent(script)}`;
  const schedules = await cloudflareGet(`${prefix}/schedules`, { fetch, token });
  const list = schedules.body?.result?.schedules;
  if (schedules.status !== 200 || schedules.body?.success !== true || !Array.isArray(list)) {
    throw new GuardError(
      `reading the cron schedules of ${script} returned HTTP ${schedules.status}. ` +
        `The token needs Workers Scripts Read on ${script}.` +
        apiErrors(schedules.body),
    );
  }
  const subdomain = await cloudflareGet(`${prefix}/subdomain`, { fetch, token });
  const state = subdomain.body?.result;
  if (subdomain.status !== 200 || subdomain.body?.success !== true || typeof state?.enabled !== 'boolean') {
    throw new GuardError(
      `reading the workers.dev state of ${script} returned HTTP ${subdomain.status}. ` +
        `The token needs Workers Scripts Read on ${script}.` +
        apiErrors(subdomain.body),
    );
  }
  return {
    crons: list.map((entry) => entry?.cron).filter((cron) => typeof cron === 'string'),
    workersDev: state.enabled,
    previewUrls: state.previews_enabled === true,
  };
}

/**
 * Why `pre` cannot use `versions` before any live trigger read, or undefined when only the
 * live reads can still say. `config` is `effectiveConfig`'s answer.
 */
export function deployReason({ changed, config }) {
  if (changed) return 'routes change';
  if (config.deployOnly.length > 0) return `${config.deployOnly.join(', ')} declared`;
  if (config.workersDev !== false || config.previewUrls !== false) {
    return 'workers_dev and preview_urls are not both declared false';
  }
  return undefined;
}

/** Why the live triggers need `wrangler deploy`, or undefined when they match the config. */
export function liveReason(config, live) {
  if (live.workersDev || live.previewUrls) return 'workers.dev or preview URLs are on live';
  // No `crons` key: `wrangler deploy` would not touch the live schedules either.
  if (config.crons === undefined) return undefined;
  const declared = [...new Set(config.crons)].sort();
  const current = [...new Set(live.crons)].sort();
  if (JSON.stringify(declared) !== JSON.stringify(current)) return 'cron schedules change';
  return undefined;
}

/**
 * Compares the declared routes with the live routes of the declared zones.
 * `live` is `[{ pattern, script, zone_name }]`; `script` may be absent (a route with no Worker).
 */
export function diffRoutes(declared, live, script) {
  const declaredSet = new Set(declared.map((r) => r.pattern));
  const liveByPattern = new Map(live.map((r) => [r.pattern, r]));
  const added = [];
  const unchanged = [];
  const foreign = [];
  for (const route of declared) {
    const holder = liveByPattern.get(route.pattern);
    if (holder === undefined) added.push(route);
    else if (holder.script === script) unchanged.push(route);
    else foreign.push({ ...route, holder: holder.script ?? '(no Worker)' });
  }
  const removed = live.filter((r) => r.script === script && !declaredSet.has(r.pattern));
  return { added, removed, unchanged, foreign };
}

export async function cloudflareGet(url, { fetch, token }) {
  const response = await fetch(url, {
    headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  let body;
  try {
    body = await response.json();
  } catch {
    body = undefined;
  }
  return { status: response.status, body };
}

export function apiErrors(body) {
  const errors = body?.errors;
  return Array.isArray(errors) && errors.length > 0
    ? ` Cloudflare said: ${errors.map((e) => `${e.message} [code: ${e.code}]`).join('; ')}.`
    : '';
}

/** Every live route in `zoneName`, as `{ pattern, script, zone_name }`. */
export async function listZoneRoutes(zoneName, { fetch, token, base, accounts }) {
  const zones = await cloudflareGet(`${base}/zones?name=${encodeURIComponent(zoneName)}`, {
    fetch,
    token,
  });
  const zone = zones.body?.success === true ? zones.body.result?.[0] : undefined;
  if (zones.status !== 200 || zone?.id === undefined) {
    throw new GuardError(
      `the zone lookup for "${zoneName}" returned ${zones.status === 200 ? 'nothing' : `HTTP ${zones.status}`}. ` +
        `The token needs Zone › Zone › Read on ${zoneName}, and the zone must be in this account.` +
        apiErrors(zones.body),
    );
  }
  if (accounts !== undefined && typeof zone.account?.id === 'string') accounts.add(zone.account.id);
  const routes = await cloudflareGet(`${base}/zones/${zone.id}/workers/routes`, { fetch, token });
  if (routes.status !== 200 || routes.body?.success !== true || !Array.isArray(routes.body.result)) {
    throw new GuardError(
      `listing the Worker routes of "${zoneName}" returned HTTP ${routes.status}. ` +
        `The token needs Zone › Workers Routes › Read (Edit includes it) on ${zoneName}.` +
        apiErrors(routes.body),
    );
  }
  return routes.body.result.map((r) => ({
    pattern: r.pattern,
    script: typeof r.script === 'string' && r.script !== '' ? r.script : undefined,
    zone_name: zoneName,
  }));
}

/** Live routes across every declared zone. */
export async function listLiveRoutes(declared, options) {
  const zones = [...new Set(declared.map((r) => r.zone_name))].sort();
  const live = [];
  for (const zone of zones) live.push(...(await listZoneRoutes(zone, options)));
  return live;
}

function list(routes) {
  return routes.map((r) => `${r.pattern} (${r.zone_name})`).join(', ');
}

/**
 * The guard. Returns `{ lines, routes }` on success, with `{ command, leaveRoutesOut }` before the
 * deploy, and throws GuardError otherwise.
 * `read` is the wrangler config reader; `fetch` and `base` reach Cloudflare.
 */
export async function runGuard({
  mode,
  environment,
  routeChange,
  configPath,
  buildOutput,
  read,
  fetch,
  token,
  base,
}) {
  const environmentKind = environmentClass(environment);
  if (environmentKind === undefined) throw new GuardError(`${unknownEnvironment(environment)}.`);
  // A Build Output release's Worker config is final for its mode.
  const config =
    buildOutput !== undefined ? buildOutputConfig(buildOutput) : effectiveConfig(read, configPath, environment);
  const { name: script, routes } = config;
  const source = buildOutput !== undefined ? 'Build Output' : `--env ${environment}`;
  if (script === undefined) throw new GuardError(`${source} resolves to no Worker name.`);

  const { ok: declared, errors } = checkForms(routes);
  if (errors.length > 0) {
    throw new GuardError(
      `${script} (${source}) cannot be deployed:\n` + errors.map((e) => `  - ${e}`).join('\n'),
    );
  }

  const accounts = new Set();
  const live = await listLiveRoutes(declared, { fetch, token, base, accounts });
  const diff = diffRoutes(declared, live, script);
  const lines = [`Worker: ${script} (${source})`];
  if (declared.length > 0) lines.push(`Declared: ${list(declared)}`);
  if (diff.foreign.length > 0) {
    throw new GuardError(
      diff.foreign
        .map(
          (r) =>
            `route "${r.pattern}" in ${r.zone_name} is bound to ${r.holder}, not ${script}. ` +
            'Two Workers cannot hold one pattern: remove it from the other Worker first, or change this one.',
        )
        .join('\n'),
    );
  }
  const changed = diff.added.length > 0 || diff.removed.length > 0;
  if (diff.added.length > 0) lines.push(`To add: ${list(diff.added)}`);
  if (diff.removed.length > 0) lines.push(`To remove: ${list(diff.removed)}`);

  if (mode === 'pre') {
    const unchanged = declared.length > 0 && !changed;
    if (changed && environmentKind === 'production' && !routeChange) {
      throw new GuardError(
        `${lines.join('\n')}\nThe production routes would change, and this dispatch did not say so. ` +
          `Nothing has been uploaded. ${ROUTE_CHANGE_HELP}`,
      );
    }
    if (declared.length === 0) lines.push(NOT_COMPARED);
    else lines.push(changed ? 'The deploy applies this difference.' : 'Live routes already match.');
    if (buildOutput !== undefined) {
      if (config.crons.length > 0) lines.push(`Cron schedules: ${config.crons.join(', ')}`);
      lines.push(`workers.dev: ${config.workersDev ?? '(default)'}, preview URLs: ${config.previewUrls ?? '(default)'}`);
      lines.push(`Deploy: ${CF_DEPLOY} (writes every trigger ${unchanged ? 'but the unchanged routes' : 'the Build Output declares'}).`);
      return { lines, routes: declared, command: 'cf', leaveRoutesOut: unchanged };
    }
    let reason = deployReason({ changed, config });
    if (reason === undefined && declared.length === 0) {
      // `wrangler deploy` with no route publishes none, so it needs no Workers Routes Edit.
      reason =
        'no route declared, so no zone names the account whose cron schedules and workers.dev state would be read';
    }
    if (reason === undefined) {
      if (accounts.size !== 1) {
        throw new GuardError(
          `the declared zones belong to ${accounts.size === 0 ? 'no account the zone lookup named' : 'more than one account'}, ` +
            `so the cron schedules and workers.dev state of ${script} cannot be read.`,
        );
      }
      reason = liveReason(config, await readLiveTriggers(script, [...accounts][0], { fetch, token, base }));
    }
    const command = reason === undefined ? 'versions' : 'deploy';
    lines.push(
      command === 'versions'
        ? 'Deploy: wrangler versions upload, then versions deploy at 100% (writes no trigger).'
        : `Deploy: wrangler deploy (${reason}).`,
    );
    return { lines, routes: declared, command, leaveRoutesOut: unchanged && command === 'deploy' };
  }

  if (diff.added.length > 0) {
    throw new GuardError(
      `${lines.join('\n')}\nAfter the deploy these declared routes are not bound to ${script}: ${list(diff.added)}.`,
    );
  }
  if (diff.removed.length > 0) {
    throw new GuardError(
      `${lines.join('\n')}\nThe config no longer declares ${list(diff.removed)}, but it is still bound to ` +
        `${script}. wrangler's zone-API fallback adds routes and never deletes them. Delete it in the ` +
        'Cloudflare dashboard (the zone › Workers Routes), then re-run the deploy to confirm.',
    );
  }
  lines.push(declared.length === 0 ? NOT_COMPARED : 'Live routes match the declared routes.');
  return { lines, routes: declared };
}

function writeOutput(name, value) {
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${name}=${value}\n`);
}

async function main() {
  const mode = process.argv[2];
  if (mode !== 'pre' && mode !== 'post') throw new GuardError('usage: route-guard.mjs pre|post');
  const environment = process.env.ENVIRONMENT ?? '';
  const token = process.env.CLOUDFLARE_API_TOKEN ?? '';
  if (environment === '') throw new GuardError('ENVIRONMENT is not set.');
  if (token === '') throw new GuardError(EMPTY_TOKEN);
  const common = {
    mode,
    environment,
    routeChange: process.env.ROUTE_CHANGE === 'true',
    fetch: globalThis.fetch,
    token,
    base: process.env.CLOUDFLARE_API_BASE_URL || DEFAULT_API_BASE,
  };
  const buildOutputDir = process.env.BUILD_OUTPUT ?? '';
  let result;
  if (buildOutputDir !== '') {
    const file = path.join(buildOutputDir, 'workers', 'default', 'worker.config.json');
    result = await runGuard({ ...common, buildOutput: JSON.parse(readFileSync(file, 'utf8')) });
    console.log(`Route guard (${mode}), config read from ${file}`);
  } else {
    const configPath = findConfigFile(process.cwd());
    if (configPath === undefined) throw new GuardError(`no wrangler config in ${process.cwd()}.`);
    const { version, read } = await loadReader(process.env.READER_DIR ?? '');
    result = await runGuard({ ...common, configPath, read });
    console.log(`Route guard (${mode}), config read by wrangler ${version}`);
  }
  for (const line of result.lines) console.log(line);
  writeOutput('routes', result.routes.map((r) => r.pattern).join(', '));
  if (result.command !== undefined) {
    writeOutput('command', result.command);
    writeOutput('leave-routes-out', result.leaveRoutesOut);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch((error) => {
    const known = error instanceof GuardError || error instanceof ReaderError;
    const text = known ? error.message : String(error?.stack ?? error);
    for (const line of text.split('\n')) console.log(`::error::Route guard: ${line}`);
    process.exit(1);
  });
}
