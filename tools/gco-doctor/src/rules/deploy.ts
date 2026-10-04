import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { parse } from 'smol-toml';
import type { Component } from '../manifest.js';
import type { Rule, RuleResult } from '../types.js';

/**
 * What a frontend or Worker deploys to, read off its `wrangler.toml`.
 *
 * The shared deploys run `wrangler deploy --env staging|production`, and each one's
 * route guard compares the environment's declared routes with Cloudflare's. So each
 * of the two environments must declare its own routes, every route in the
 * `{ pattern, zone_name }` form the guard reads, and no `*.workers.dev` host or preview
 * URL may publish the Worker beside them. `routes` is inheritable, so a top-level array
 * would hand the production hosts to staging. Other environments are not deployed by
 * the shared workflows and are not checked.
 *
 * A frontend's `PROD_SITE_URL` must be an origin a production route serves, since the
 * production verify fetches it. Its `STAGING_SITE_URL` is only a warning: a staging
 * host may differ on purpose (gco-iam routes `auth-staging.` while the shared staging
 * name stays).
 */

const ENVIRONMENTS = ['staging', 'production'] as const;
const WRANGLER = 'wrangler.toml';

type Table = Record<string, unknown>;

function isTable(value: unknown): value is Table {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The 1-based line of the first line equal to `header`, if any. */
function lineOf(text: string, header: string): number | undefined {
  const index = text.split('\n').findIndex((line) => line.trim() === header);
  return index === -1 ? undefined : index + 1;
}

/** The 1-based line of a top-level `key =`: top-level keys precede the first table header. */
function topLevelLine(text: string, key: string): number | undefined {
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.trim();
    if (line.startsWith('[')) return undefined;
    if (new RegExp(`^${key}\\s*=`).test(line)) return i + 1;
  }
  return undefined;
}

/** The host part of a route pattern: everything before the first `/`. */
function patternHost(pattern: string): string {
  const slash = pattern.indexOf('/');
  return slash === -1 ? pattern : pattern.slice(0, slash);
}

/** A pattern's path matches `path`, each `*` standing for any run of characters. */
function pathMatches(pattern: string, requestPath: string): boolean {
  const slash = pattern.indexOf('/');
  if (slash === -1) return false;
  const source = pattern
    .slice(slash)
    .split('*')
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
    .join('.*');
  return new RegExp(`^${source}$`).test(requestPath);
}

/** A pattern host matches literally, or by suffix when it begins with `*`. */
function hostMatches(pattern: string, host: string): boolean {
  const routeHost = patternHost(pattern);
  return routeHost.startsWith('*') ? host.endsWith(routeHost.slice(1)) : routeHost === host;
}

function siteHost(url: string): string | undefined {
  try {
    return new URL(url).host;
  } catch {
    return undefined;
  }
}

interface Context {
  readonly resource: string;
  readonly text: string;
  readonly results: RuleResult[];
}

function report(context: Context, message: string, action: string, line?: number, warn = false): void {
  context.results.push({
    resource: context.resource,
    file: WRANGLER,
    ...(line === undefined ? {} : { line }),
    message,
    action,
    ...(warn ? { severity: 'warn' as const } : {}),
  });
}

/**
 * The `{ pattern, zone_name }` routes of one environment, reporting every other form.
 * `route` holding one such table is read like a one-entry `routes`, as the guard does.
 */
function checkRoutes(context: Context, env: string, table: Table, line?: number): string[] {
  const patterns: string[] = [];
  const routes = table['routes'];
  if (routes !== undefined && !Array.isArray(routes)) {
    report(
      context,
      `[env.${env}] \`routes\` is not an array`,
      'Make `routes` an array of `{ pattern, zone_name }` tables',
      line,
    );
  }
  const entries: unknown[] = [
    ...(Array.isArray(routes) ? routes : []),
    ...(table['route'] === undefined ? [] : [table['route']]),
  ];
  if (entries.length === 0) {
    if (routes === undefined || Array.isArray(routes)) {
      report(
        context,
        `[env.${env}] declares no routes`,
        `Add \`routes = [ { pattern = "<host>/*", zone_name = "<zone>" } ]\` to [env.${env}]`,
        line,
      );
    }
    return patterns;
  }
  for (const route of entries) {
    if (typeof route === 'string') {
      report(
        context,
        `[env.${env}] route "${route}" is a bare string`,
        `Write it as \`{ pattern = "${route}", zone_name = "<zone>" }\``,
        line,
      );
      continue;
    }
    if (!isTable(route)) {
      report(
        context,
        `[env.${env}] has a route that is not a table`,
        'Write each route as `{ pattern, zone_name }`',
        line,
      );
      continue;
    }
    const pattern = typeof route['pattern'] === 'string' ? route['pattern'] : undefined;
    const name = pattern ?? '(no pattern)';
    if (route['custom_domain'] === true) {
      report(
        context,
        `[env.${env}] route ${name} is a custom domain`,
        'Use a zone route `{ pattern, zone_name }`: the deploys manage routes, not custom domains',
        line,
      );
    }
    if (route['zone_id'] !== undefined) {
      report(
        context,
        `[env.${env}] route ${name} uses \`zone_id\``,
        'Name the zone with `zone_name` instead',
        line,
      );
    }
    if (pattern === undefined) {
      report(
        context,
        `[env.${env}] has a route with no string \`pattern\``,
        'Give the route a `pattern`',
        line,
      );
    }
    if (typeof route['zone_name'] !== 'string') {
      report(
        context,
        `[env.${env}] route ${name} has no \`zone_name\``,
        'Add the `zone_name` that owns the host',
        line,
      );
    }
    if (pattern !== undefined) patterns.push(pattern);
  }
  return patterns;
}

/** `workers_dev` and `preview_urls` must resolve to `false`: the env's value, else the top level's. */
function checkPublishedHosts(context: Context, env: string, top: Table, table: Table, line?: number): void {
  for (const key of ['workers_dev', 'preview_urls']) {
    const value = table[key] ?? top[key];
    if (value !== false) {
      report(
        context,
        `[env.${env}] ${key} is ${value === undefined ? 'not set' : String(value)}`,
        `Set \`${key} = false\` in [env.${env}]: otherwise wrangler can publish the Worker beside its routes`,
        line,
      );
    }
  }
}

async function siteUrls(componentDir: string): Promise<Record<string, unknown> | undefined> {
  try {
    const pkg = JSON.parse(await readFile(path.join(componentDir, 'package.json'), 'utf-8')) as {
      config?: unknown;
    };
    return isTable(pkg.config) ? pkg.config : {};
  } catch {
    return undefined;
  }
}

function packageResult(context: Context, message: string, action: string): void {
  context.results.push({ resource: context.resource, file: 'package.json', message, action });
}

/**
 * `PROD_SITE_URL` is the origin the production verify fetches at `/`: it must be an
 * origin (the deploy refuses anything else before the upload) and a production route
 * must serve its host. A host served only under a path prefix, as several frontends
 * sharing one host are, leaves `/` unserved, and the verify fails after the upload:
 * a warning, since no route layout of such a frontend can satisfy it.
 */
function checkProdSiteUrl(context: Context, config: Record<string, unknown>, patterns: string[]): void {
  const value = config['PROD_SITE_URL'];
  const action = "Set config.PROD_SITE_URL to the site's origin, which the production verify fetches";
  if (typeof value !== 'string') {
    packageResult(context, 'config.PROD_SITE_URL is not set', action);
    return;
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    packageResult(context, `config.PROD_SITE_URL ${value} is not a URL`, action);
    return;
  }
  if (url.pathname !== '/' || url.search !== '' || url.hash !== '') {
    packageResult(context, `config.PROD_SITE_URL ${value} is not an origin`, action);
    return;
  }
  if (patterns.length === 0) return;
  const line = lineOf(context.text, '[env.production]');
  const onHost = patterns.filter((pattern) => hostMatches(pattern, url.host));
  if (onHost.length === 0) {
    report(
      context,
      `config.PROD_SITE_URL host ${url.host} is served by no [env.production] route (${patterns.join(', ')})`,
      `Route ${url.host} in [env.production], or point config.PROD_SITE_URL at a routed host`,
      line,
    );
  } else if (!onHost.some((pattern) => pathMatches(pattern, '/'))) {
    report(
      context,
      `The production verify fetches ${url.origin}/, which no [env.production] route serves (${onHost.join(', ')})`,
      'Expect the verify to fail after each production upload until it can check a path',
      line,
      true,
    );
  }
}

/** A `STAGING_SITE_URL` host no staging route serves: a warning, since a staging host may differ on purpose. */
function checkStagingSiteUrl(context: Context, config: Record<string, unknown>, patterns: string[]): void {
  const value = config['STAGING_SITE_URL'];
  const host = typeof value === 'string' ? siteHost(value) : undefined;
  if (host === undefined || patterns.length === 0) return;
  if (!patterns.some((pattern) => hostMatches(pattern, host))) {
    report(
      context,
      `config.STAGING_SITE_URL host ${host} is served by no [env.staging] route (${patterns.join(', ')})`,
      `Route ${host} in [env.staging], or point config.STAGING_SITE_URL at a routed host`,
      lineOf(context.text, '[env.staging]'),
      true,
    );
  }
}

async function checkComponent(projectRoot: string, component: Component): Promise<RuleResult[]> {
  const results: RuleResult[] = [];
  const componentDir = path.join(projectRoot, component.path);
  const file = path.join(componentDir, WRANGLER);
  if (!existsSync(file)) {
    const json = ['wrangler.json', 'wrangler.jsonc'].find((name) => existsSync(path.join(componentDir, name)));
    if (json) {
      results.push({
        resource: component.path,
        file: json,
        message: `${json} is not checked; the deploy rule reads ${WRANGLER}`,
        action: `Check its routes by hand, or move the config to ${WRANGLER}`,
        severity: 'warn',
      });
    } else if (component.type === 'frontend') {
      results.push({
        resource: component.path,
        file: WRANGLER,
        message: `No ${WRANGLER}: the frontend has not chosen a mode yet`,
        action: 'Run `pnpm mode:static` or `pnpm mode:ssr` to write it, then commit it',
        severity: 'warn',
      });
    } else {
      results.push({
        resource: component.path,
        file: WRANGLER,
        message: `No ${WRANGLER}`,
        action: 'Add the Worker config the deploys read',
      });
    }
    return results;
  }

  const text = await readFile(file, 'utf-8');
  const context: Context = { resource: component.path, text, results };
  let top: Table;
  try {
    top = parse(text) as Table;
  } catch (error) {
    report(context, `${WRANGLER} does not parse: ${(error as Error).message.split('\n')[0]}`, 'Fix the TOML syntax');
    return results;
  }

  for (const key of ['route', 'routes']) {
    if (top[key] !== undefined) {
      report(
        context,
        `Top-level \`${key}\` is inherited by every environment, so staging would claim the production hosts`,
        `Move \`${key}\` into [env.staging] and [env.production] as \`routes\``,
        topLevelLine(text, key),
      );
    }
  }

  const envs = isTable(top['env']) ? top['env'] : {};
  const patterns: Record<string, string[]> = {};
  for (const env of ENVIRONMENTS) {
    const table = envs[env];
    const line = lineOf(text, `[env.${env}]`);
    if (!isTable(table)) {
      report(context, `No [env.${env}]`, `Declare [env.${env}] with its own name and routes`);
      patterns[env] = [];
      continue;
    }
    patterns[env] = checkRoutes(context, env, table, line);
    checkPublishedHosts(context, env, top, table, line);
  }

  if (component.type === 'frontend') {
    const config = await siteUrls(componentDir);
    if (config) {
      checkProdSiteUrl(context, config, patterns['production'] ?? []);
      checkStagingSiteUrl(context, config, patterns['staging'] ?? []);
    }
  }
  return results;
}

export const deployRule: Rule = {
  name: 'deploy',
  async run(projectRoot, manifest) {
    const results: RuleResult[] = [];
    for (const component of manifest.spec.components) {
      if (component.type !== 'frontend' && component.type !== 'worker') continue;
      results.push(...(await checkComponent(projectRoot, component)));
    }
    return results;
  },
};
