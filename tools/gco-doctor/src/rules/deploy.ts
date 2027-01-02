import { existsSync } from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { parse } from 'smol-toml';
import { parse as parseYaml } from 'yaml';

import { CLOUDFLARE_CONFIG, resolverFor, type Worker } from '../cloudflare-config.js';
import { ENVIRONMENT_CLASSES, environmentClass } from '../environments.js';
import type { Component } from '../manifest.js';
import type { Rule, RuleResult } from '../types.js';

/**
 * What a website or Worker deploys to, read off its `wrangler.toml`.
 *
 * The shared deploys run `wrangler deploy --env staging|production`, and each one's
 * route guard compares the environment's declared routes with Cloudflare's. So each
 * of the two environments declares its own routes, if any, every route in the
 * `{ pattern, zone_name }` form the guard reads, and no `*.workers.dev` host or preview
 * URL may publish the Worker, with routes or without: a Worker reached only through
 * bindings, a Durable Object host among them, declares none. `routes` is inheritable, so a top-level array
 * would hand the production hosts to staging. Other environments are not deployed by
 * the shared workflows and are not checked.
 *
 * A website's `PROD_SITE_URL` must be an origin a production route serves, so a website,
 * unlike a Worker, must declare production routes. The
 * production verify fetches it, or the `verify-url` its production caller passes, which
 * may carry the path a website serves when several share the host. Its
 * `STAGING_SITE_URL` is only a warning: a staging host may differ on purpose (gco-iam
 * routes `auth-staging.` while the shared staging name stays).
 *
 * A Worker whose component declares `deployments` in `.gco.spec.json` is a template: its own
 * `wrangler.toml` is never deployed, so it is not asked for environments. Each directory the
 * pattern matches holds a rendered deployment, deployed `--env <code>` by the shared Workers
 * deploy: its `wrangler.toml` must declare exactly one env table, named by a deploy environment
 * (`../environments.ts`), with its `name` written out, and pass the checks above for that table.
 * A pattern that matches no directory is an error.
 *
 * Wrangler picks `wrangler.json`, then `wrangler.jsonc`, before `wrangler.toml`, so either beside the file checked
 * here is an error: the deploy would use a config nobody checked.
 *
 * An SSR website deploys its `cloudflare.config.ts` instead, one build per mode (`astro build --mode <env>`, then
 * `cf deploy --prebuilt`). Its `staging` and `production` cases are read as the two environments, each resolved as
 * the build resolves it (`../cloudflare-config.ts`): each `triggers.fetch({ pattern, zone })` is a route, and
 * `workersDev` and `previewUrls` must be `false`. The checks and their findings are the same, in the file's words.
 */

const ENVIRONMENTS = ['staging', 'production'] as const;
const WRANGLER = 'wrangler.toml';
/** The config names wrangler prefers to `wrangler.toml`, in its order. */
const WRANGLER_JSON = ['wrangler.json', 'wrangler.jsonc'] as const;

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

/** A route pattern without the scheme Cloudflare allows in front of it. */
function withoutScheme(pattern: string): string {
  return pattern.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '');
}

/** The host part of a route pattern, lowercased: everything before the first `/`. */
function patternHost(pattern: string): string {
  const bare = withoutScheme(pattern);
  const slash = bare.indexOf('/');
  return (slash === -1 ? bare : bare.slice(0, slash)).toLowerCase();
}

/** A pattern's path matches `path`, each `*` standing for any run of characters. */
function pathMatches(pattern: string, requestPath: string): boolean {
  const bare = withoutScheme(pattern);
  const slash = bare.indexOf('/');
  if (slash === -1) return false;
  const source = bare
    .slice(slash)
    .split('*')
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
    .join('.*');
  return new RegExp(`^${source}$`).test(requestPath);
}

/** A pattern host matches a URL's (lowercase) hostname literally, or by suffix when it begins with `*`. */
function hostMatches(pattern: string, hostname: string): boolean {
  const routeHost = patternHost(pattern);
  return routeHost.startsWith('*') ? hostname.endsWith(routeHost.slice(1)) : routeHost === hostname;
}

function siteHost(url: string): string | undefined {
  try {
    return new URL(url).hostname;
  } catch {
    return undefined;
  }
}

interface Context {
  readonly resource: string;
  readonly text: string;
  readonly results: RuleResult[];
  /** The config file read: `wrangler.toml` unless given. */
  readonly file?: string;
}

/** A finding about a `wrangler.toml` table or key, in `cloudflare.config.ts`'s words. */
function inCloudflareConfigWords(text: string): string {
  return text
    .replace(/\[env\.(\w+)\]/g, '`$1`')
    .replaceAll('`zone_name`', '`zone`')
    .replaceAll('`{ pattern, zone_name }`', '`triggers.fetch({ pattern, zone })`')
    .replace(/`(workers_dev|preview_urls) = false`/g, (_, key: string) =>
      key === 'workers_dev' ? '`workersDev: false`' : '`previewUrls: false`',
    )
    .replace(/\b(workers_dev|preview_urls)\b/g, (key: string) => (key === 'workers_dev' ? 'workersDev' : 'previewUrls'));
}

function report(context: Context, message: string, action: string, line?: number, warn = false): void {
  const file = context.file ?? WRANGLER;
  const words = file === CLOUDFLARE_CONFIG ? inCloudflareConfigWords : (text: string) => text;
  context.results.push({
    resource: context.resource,
    file,
    ...(line === undefined ? {} : { line }),
    message: words(message),
    action: words(action),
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
  if (routes !== undefined && table['route'] !== undefined) {
    report(
      context,
      `[env.${env}] declares both \`route\` and \`routes\``,
      'Keep one: move the `route` entry into `routes`',
      line,
    );
  }
  if (routes !== undefined && !Array.isArray(routes)) {
    report(
      context,
      `[env.${env}] \`routes\` is not an array`,
      'Make `routes` an array of `{ pattern, zone_name }` tables',
      line,
    );
  }
  const entries: unknown[] = [
    // `Array.isArray` narrows to `any[]`; the elements are unchecked TOML values.
    ...(Array.isArray(routes) ? (routes as unknown[]) : []),
    ...(table['route'] === undefined ? [] : [table['route']]),
  ];
  // An environment may declare no route: a Worker reached only through bindings, a Durable Object host among them,
  // deploys with none, and the route guard passes it. `workers_dev = false` still keeps it unpublished.
  if (entries.length === 0) return patterns;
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
    if (typeof route['zone_name'] !== 'string' || route['zone_name'].trim() === '') {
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
        `[env.${env}] ${key} is ${value === undefined ? 'not set' : JSON.stringify(value)}`,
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

/** A `verify-url` read off a production caller, with the workflow file that passes it. */
interface VerifyUrl {
  readonly value: string;
  readonly file: string;
}

const PRODUCTION_DEPLOY = /\/gco-website-deploy-production\.ya?ml@/;

/**
 * The literal `verify-url` a workflow passes to the shared production deploy for this
 * website, if any. An expression (`${{ … }}`) cannot be read here and is skipped.
 */
async function callerVerifyUrl(projectRoot: string, componentPath: string): Promise<VerifyUrl | undefined> {
  const dir = path.join(projectRoot, '.github', 'workflows');
  let names: string[];
  try {
    names = (await readdir(dir)).filter((name) => /\.ya?ml$/.test(name)).sort();
  } catch {
    return undefined;
  }
  const wanted = componentPath.replace(/^\.\//, '').replace(/\/+$/, '');
  for (const name of names) {
    let doc: unknown;
    try {
      doc = parseYaml(await readFile(path.join(dir, name), 'utf-8'));
    } catch {
      continue;
    }
    const jobs = isTable(doc) && isTable(doc['jobs']) ? doc['jobs'] : {};
    for (const job of Object.values(jobs)) {
      if (!isTable(job) || typeof job['uses'] !== 'string' || !PRODUCTION_DEPLOY.test(job['uses'])) continue;
      const inputs = isTable(job['with']) ? job['with'] : {};
      // The shared deploy's own default.
      const websitePath = inputs['website-path'] ?? 'website';
      if (typeof websitePath !== 'string') continue;
      if (websitePath.replace(/^\.\//, '').replace(/\/+$/, '') !== wanted) continue;
      const value = inputs['verify-url'];
      if (typeof value === 'string' && value.trim() !== '' && !value.includes('${{')) {
        return { value: value.trim(), file: path.posix.join('.github', 'workflows', name) };
      }
    }
  }
  return undefined;
}

/**
 * `PROD_SITE_URL` must be an origin (canonical URLs and the sitemap build from it), and
 * a production route must serve its host. The production verify fetches the caller's
 * `verify-url` when one is passed, else `PROD_SITE_URL`, at its path: a URL whose path no
 * production route serves fails the verify after each upload. Several websites sharing
 * a host each serve only a path prefix, so their callers pass `verify-url` with it.
 */
function checkProdSiteUrl(
  context: Context,
  config: Record<string, unknown>,
  patterns: string[] | undefined,
  verifyUrl: VerifyUrl | undefined,
): void {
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
  // A missing [env.production] is already reported as that.
  if (patterns === undefined) return;
  const line = lineOf(context.text, '[env.production]');
  if (patterns.length === 0) {
    // A website always serves its site, so a production environment with no route is a defect: only a Worker
    // reached through bindings may declare none.
    report(
      context,
      `config.PROD_SITE_URL host ${url.hostname} is served by no [env.production] route`,
      `Add \`routes = [ { pattern = "${url.hostname}/*", zone_name = "<zone>" } ]\` to [env.production]`,
      line,
    );
    return;
  }
  const onHost = patterns.filter((pattern) => hostMatches(pattern, url.hostname));
  if (onHost.length === 0) {
    report(
      context,
      `config.PROD_SITE_URL host ${url.hostname} is served by no [env.production] route (${patterns.join(', ')})`,
      `Route ${url.hostname} in [env.production], or point config.PROD_SITE_URL at a routed host`,
      line,
    );
    return;
  }

  let target = url;
  if (verifyUrl !== undefined) {
    let parsed: URL | undefined;
    try {
      parsed = new URL(verifyUrl.value);
    } catch {
      parsed = undefined;
    }
    if (parsed?.search !== '' || parsed.hash !== '') {
      context.results.push({
        resource: context.resource,
        file: verifyUrl.file,
        message: `verify-url ${verifyUrl.value} is not an origin, or an origin and a path`,
        action: 'Pass the origin, or the origin and the path this website serves, e.g. https://example.com/admin/',
      });
      return;
    }
    target = parsed;
    if (!patterns.some((pattern) => hostMatches(pattern, parsed.hostname))) {
      report(
        context,
        `verify-url host ${target.hostname} (${verifyUrl.file}) is served by no [env.production] route (${patterns.join(', ')})`,
        `Route ${target.hostname} in [env.production], or point verify-url at a routed host`,
        line,
      );
      return;
    }
  }
  const routed = patterns.filter((pattern) => hostMatches(pattern, target.hostname));
  const requestPath = target.pathname.replace(/\/*$/, '/');
  if (!routed.some((pattern) => pathMatches(pattern, requestPath))) {
    const source = verifyUrl === undefined ? 'config.PROD_SITE_URL' : `verify-url in ${verifyUrl.file}`;
    report(
      context,
      `The production verify fetches ${target.origin}${requestPath} (${source}), which no [env.production] route serves (${routed.join(', ')})`,
      'Pass `verify-url` in the production caller with the path this website serves, e.g. https://example.com/admin/',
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

const SPEC = '.gco.spec.json';

/** A pattern `deployments` may hold: relative, `/`-separated, no empty, `.` or `..` segment, no `**`. */
function isPattern(value: unknown): value is string {
  if (typeof value !== 'string' || value === '' || value.includes('**') || value.includes('\\')) return false;
  return value.split('/').every((segment) => segment !== '' && segment !== '.' && segment !== '..');
}

/**
 * The directories under `projectRoot` the pattern matches, `*` matching within one name (no dot-names), sorted.
 * A symlink counts when it resolves to a directory, as wrangler would deploy from it, and when it resolves
 * to nothing: a dangling match is a deployment with no config, which `checkRendered` reports.
 */
async function expandPattern(projectRoot: string, pattern: string): Promise<string[]> {
  let dirs = [''];
  for (const segment of pattern.split('/')) {
    const matcher = new RegExp(
      `^${segment
        .split('*')
        .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
        .join('[^/]*')}$`,
    );
    const next: string[] = [];
    for (const dir of dirs) {
      let entries;
      try {
        entries = await readdir(path.join(projectRoot, dir), { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        if (!matcher.test(entry.name)) continue;
        if (segment.includes('*') && entry.name.startsWith('.')) continue;
        const rel = path.posix.join(dir, entry.name);
        if (!entry.isDirectory() && !(entry.isSymbolicLink() && (await linksToDirectoryOrNothing(path.join(projectRoot, rel))))) {
          continue;
        }
        next.push(rel);
      }
    }
    dirs = next;
  }
  return dirs.sort();
}

/** Whether the symlink `target` resolves to a directory, or to nothing at all (dangling). */
async function linksToDirectoryOrNothing(target: string): Promise<boolean> {
  try {
    return (await stat(target)).isDirectory();
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT';
  }
}

/** The findings for a `wrangler.json` or `wrangler.jsonc` beside the `wrangler.toml` in `dir`. */
function checkShadowed(projectRoot: string, dir: string): RuleResult[] {
  const json = WRANGLER_JSON.find((name) => existsSync(path.join(projectRoot, dir, name)));
  if (json === undefined) return [];
  return [
    {
      resource: dir,
      file: json,
      message: `wrangler deploys ${json}, not the ${WRANGLER} beside it, and only ${WRANGLER} is checked`,
      action: `Keep one: move what ${json} holds into ${WRANGLER} and remove it`,
    },
  ];
}

/** One rendered deployment: exactly one env table, a deploy environment, its name written out. */
async function checkRendered(projectRoot: string, dir: string): Promise<RuleResult[]> {
  const results: RuleResult[] = [];
  const file = path.join(projectRoot, dir, WRANGLER);
  if (!existsSync(file)) {
    results.push({
      resource: dir,
      file: WRANGLER,
      message: `No ${WRANGLER}`,
      action: 'Render this deployment again, or remove the directory',
    });
    return results;
  }
  results.push(...checkShadowed(projectRoot, dir));
  const text = await readFile(file, 'utf-8');
  const context: Context = { resource: dir, text, results };
  let top: Table;
  try {
    top = parse(text);
  } catch (error) {
    report(context, `${WRANGLER} does not parse: ${(error as Error).message.split('\n')[0]}`, 'Fix the render');
    return results;
  }
  checkTopLevelRoutes(context, top);

  const envs = isTable(top['env']) ? top['env'] : {};
  const codes = Object.keys(envs);
  if (codes.length !== 1) {
    report(
      context,
      codes.length === 0
        ? 'Declares no env table; a rendered deployment declares exactly one'
        : `Declares ${codes.length} env tables (${codes.map((code) => `[env.${code}]`).join(', ')}); a rendered deployment declares exactly one`,
      'Render one deployment per directory, with the one [env.<code>] it is deployed with',
    );
    return results;
  }
  const code = codes[0]!;
  const table = envs[code];
  const line = lineOf(text, `[env.${code}]`);
  if (environmentClass(code) === undefined) {
    report(
      context,
      `[env.${code}] is not a deploy environment (${Object.keys(ENVIRONMENT_CLASSES).join(', ')})`,
      'Name the env table by the environment the deploy is dispatched with',
      line,
    );
  }
  if (!isTable(table)) {
    report(context, `env.${code} is not a table`, `Render [env.${code}] as a table with its name and routes`, line);
    return results;
  }
  if (typeof table['name'] !== 'string' || table['name'].trim() === '') {
    report(context, `[env.${code}] writes no \`name\``, `Write the deployed Worker's name in [env.${code}]`, line);
  }
  checkRoutes(context, code, table, line);
  checkPublishedHosts(context, code, top, table, line);
  return results;
}

/** A template Worker: its pattern, its template, and each rendered deployment. */
async function checkTemplate(projectRoot: string, component: Component): Promise<RuleResult[]> {
  const pattern = component.deployments;
  if (!isPattern(pattern)) {
    return [
      {
        resource: component.path,
        file: SPEC,
        message: `deployments ${JSON.stringify(pattern)} is not a relative path pattern`,
        action: 'Name the directories the deployments render to, relative to the project root, e.g. "deploy/*/gateway"',
      },
    ];
  }
  const results: RuleResult[] = [];
  if (!existsSync(path.join(projectRoot, component.path, WRANGLER))) {
    results.push({
      resource: component.path,
      file: WRANGLER,
      message: `No ${WRANGLER}`,
      action: 'Add the template the deployments render from',
    });
  }
  const dirs = await expandPattern(projectRoot, pattern);
  if (dirs.length === 0) {
    results.push({
      resource: component.path,
      file: SPEC,
      message: `No rendered deployment matches deployments "${pattern}"`,
      action: 'Render and commit the deployments, or remove `deployments` from the component',
    });
  }
  for (const dir of dirs) results.push(...(await checkRendered(projectRoot, dir)));
  return results;
}

/** A top-level `route` or `routes` is inherited by every environment. */
function checkTopLevelRoutes(context: Context, top: Table): void {
  for (const key of ['route', 'routes']) {
    if (top[key] !== undefined) {
      report(
        context,
        `Top-level \`${key}\` is inherited by every environment, so staging would claim the production hosts`,
        `Move \`${key}\` into [env.staging] and [env.production] as \`routes\``,
        topLevelLine(context.text, key),
      );
    }
  }
}

async function checkComponent(projectRoot: string, component: Component): Promise<RuleResult[]> {
  const results: RuleResult[] = [];
  if (component.deployments !== undefined) {
    if (component.type === 'worker') return checkTemplate(projectRoot, component);
    results.push({
      resource: component.path,
      file: SPEC,
      message: `\`deployments\` is declared on a ${component.type}; only a worker renders its deployments`,
      action: 'Remove `deployments` from the component',
    });
  }
  const componentDir = path.join(projectRoot, component.path);
  const file = path.join(componentDir, WRANGLER);
  if (!existsSync(file) && component.type === 'website' && existsSync(path.join(componentDir, CLOUDFLARE_CONFIG))) {
    return checkCloudflareConfig(projectRoot, component, componentDir, results);
  }
  if (!existsSync(file)) {
    const json = WRANGLER_JSON.find((name) => existsSync(path.join(componentDir, name)));
    if (json) {
      results.push({
        resource: component.path,
        file: json,
        message: `${json} is not checked; the deploy rule reads ${WRANGLER}`,
        action: `Check its routes by hand, or move the config to ${WRANGLER}`,
        severity: 'warn',
      });
    } else if (component.type === 'website') {
      results.push({
        resource: component.path,
        file: WRANGLER,
        message: `No ${WRANGLER} or ${CLOUDFLARE_CONFIG}: the website has not chosen a mode yet`,
        action: 'Run `pnpm mode:static` or `pnpm mode:ssr` to write one, then commit everything the switch changed',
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

  results.push(...checkShadowed(projectRoot, component.path));
  const text = await readFile(file, 'utf-8');
  const context: Context = { resource: component.path, text, results };
  let top: Table;
  try {
    top = parse(text);
  } catch (error) {
    report(context, `${WRANGLER} does not parse: ${(error as Error).message.split('\n')[0]}`, 'Fix the TOML syntax');
    return results;
  }

  checkTopLevelRoutes(context, top);

  const envs = isTable(top['env']) ? top['env'] : {};
  // An environment with no table has no entry: it is reported once, as missing.
  const patterns: Partial<Record<string, string[]>> = {};
  for (const env of ENVIRONMENTS) {
    const table = envs[env];
    const line = lineOf(text, `[env.${env}]`);
    if (!isTable(table)) {
      report(context, `No [env.${env}]`, `Declare [env.${env}] with its own name and routes`);
      continue;
    }
    patterns[env] = checkRoutes(context, env, table, line);
    checkPublishedHosts(context, env, top, table, line);
  }

  if (component.type === 'website') {
    const config = await siteUrls(componentDir);
    if (config) {
      const verifyUrl = await callerVerifyUrl(projectRoot, component.path);
      checkProdSiteUrl(context, config, patterns['production'], verifyUrl);
      checkStagingSiteUrl(context, config, patterns['staging'] ?? []);
    }
  }
  return results;
}

/** A resolved mode's `worker` as the `wrangler.toml` env table the checks read. */
function asEnvTable(worker: Worker): Table {
  const triggers = Array.isArray(worker['triggers']) ? (worker['triggers'] as unknown[]) : [];
  return {
    workers_dev: worker['workersDev'],
    preview_urls: worker['previewUrls'],
    routes: triggers
      .filter((trigger) => isTable(trigger) && trigger['type'] === 'fetch')
      .map((trigger) => {
        const { pattern, zone } = trigger as Table;
        return { pattern, ...(zone === undefined ? {} : { zone_name: zone }) };
      }),
  };
}

async function checkCloudflareConfig(
  projectRoot: string,
  component: Component,
  componentDir: string,
  results: RuleResult[],
): Promise<RuleResult[]> {
  const configPath = path.join(componentDir, CLOUDFLARE_CONFIG);
  const context: Context = {
    resource: component.path,
    text: await readFile(configPath, 'utf-8'),
    results,
    file: CLOUDFLARE_CONFIG,
  };
  const patterns: Partial<Record<string, string[]>> = {};
  try {
    const resolve = await resolverFor(componentDir);
    for (const env of ENVIRONMENTS) {
      const table = asEnvTable(await resolve(configPath, env));
      patterns[env] = checkRoutes(context, env, table);
      checkPublishedHosts(context, env, {}, table);
    }
  } catch (error) {
    report(
      context,
      `${CLOUDFLARE_CONFIG} does not resolve: ${(error instanceof Error ? error.message : String(error)).split('\n')[0]}`,
      'Fix the file until `astro build --mode staging` and `--mode production` build',
    );
    return results;
  }
  const config = await siteUrls(componentDir);
  if (config) {
    const verifyUrl = await callerVerifyUrl(projectRoot, component.path);
    checkProdSiteUrl(context, config, patterns['production'], verifyUrl);
    checkStagingSiteUrl(context, config, patterns['staging'] ?? []);
  }
  return results;
}

export const deployRule: Rule = {
  name: 'deploy',
  async run(projectRoot, manifest) {
    const results: RuleResult[] = [];
    for (const component of manifest.spec.components) {
      if (component.type !== 'website' && component.type !== 'worker') continue;
      results.push(...(await checkComponent(projectRoot, component)));
    }
    return results;
  },
};
