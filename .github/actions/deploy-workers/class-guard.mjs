#!/usr/bin/env node
/**
 * The class guard: no deploy loses a Durable Object class, and with it the storage of every object of that class
 * (`portfolio/how-to/durable-objects.md`). It compares the classes Cloudflare holds for this Worker with the ones its
 * wrangler config declares for the environment, before anything uploads. A class that the config leaves out, or marks
 * deleted, renamed or transferred, fails unless the dispatch said `class-change: true`. A new class passes, and so
 * does a Worker that holds no class yet. If the live classes can't be read, the deploy stops.
 *
 * It runs for every Worker, since a config that lost all its classes declares none.
 *
 * Runs in the service directory. Environment: READER_DIR (from install-wrangler-reader.sh), ENVIRONMENT, CLASS_CHANGE
 * ('true' or anything else), CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID (empty: looked up from the token), and
 * optionally CLOUDFLARE_API_BASE_URL (tests point it at a local server).
 */
import { pathToFileURL } from 'node:url';

import { DEFAULT_API_BASE, GuardError, apiErrors, cloudflareGet } from './route-guard.mjs';
import { ReaderError, findConfigFile, loadReader } from './wrangler-reader.mjs';

const PER_PAGE = 1000;
const LOSING_STATES = ['deleted', 'renamed', 'transferred'];

/** Each Durable Object class the config declares, with its state: `created` when it names none. */
export function declaredClasses(config) {
  const classes = new Map();
  for (const [name, entry] of Object.entries(config.exports ?? {})) {
    if (entry?.type === 'durable-object') classes.set(name, entry.state ?? 'created');
  }
  // A Worker that still lists `migrations` declares what they add up to; wrangler refuses both in one config.
  for (const step of config.migrations ?? []) {
    for (const name of [...(step.new_classes ?? []), ...(step.new_sqlite_classes ?? [])]) classes.set(name, 'created');
    for (const { from, to } of step.renamed_classes ?? []) classes.set(from, 'renamed').set(to, 'created');
    for (const { to } of step.transferred_classes ?? []) classes.set(to, 'created');
    for (const name of step.deleted_classes ?? []) classes.set(name, 'deleted');
  }
  return classes;
}

/** Why each class in `held` would be lost: one line per class. */
export function lostClasses(held, declared) {
  return held.flatMap((name) => {
    const state = declared.get(name);
    if (state === undefined) return [`${name} is missing from the config`];
    return LOSING_STATES.includes(state) ? [`${name} is marked ${state}`] : [];
  });
}

async function getList(url, what, api) {
  const { status, body } = await cloudflareGet(url, api);
  if (status !== 200 || body?.success !== true || !Array.isArray(body.result)) {
    throw new GuardError(`reading ${what} returned HTTP ${status}.${apiErrors(body)}`);
  }
  return body.result;
}

/** The one account the token reaches, found as wrangler finds it: `/accounts`, then `/memberships`. */
async function onlyAccount(api) {
  let ids = (await getList(`${api.base}/accounts`, 'the accounts of the token', api)).map((account) => account.id);
  if (ids.length === 0) {
    const memberships = await getList(`${api.base}/memberships`, 'the memberships of the token', api);
    ids = memberships.map((membership) => membership.account.id);
  }
  if (ids.length !== 1) {
    throw new GuardError(`the token reaches ${ids.length} accounts, so pass \`cloudflare-account-id\`.`);
  }
  return ids[0];
}

/** The classes Cloudflare holds for `script`. Throws when they can't be read. */
export async function readLiveClasses(script, accountId, api) {
  const account = accountId || (await onlyAccount(api));
  const classes = [];
  for (let page = 1; ; page += 1) {
    const url = `${api.base}/accounts/${account}/workers/durable_objects/namespaces?page=${page}&per_page=${PER_PAGE}`;
    const namespaces = await getList(url, `the Durable Object classes of ${script}`, api);
    for (const entry of namespaces) if (entry.script === script) classes.push(entry.class);
    if (namespaces.length < PER_PAGE) return classes.sort();
  }
}

/** The line to print; throws a GuardError when the deploy would lose a class it did not declare. */
export async function runClassGuard({ config, accountId, classChange, api }) {
  if (typeof config.name !== 'string') throw new GuardError('the wrangler config has no name.');
  const held = await readLiveClasses(config.name, accountId, api);
  if (held.length === 0) return `Cloudflare lists no Durable Object class for ${config.name}.`;
  const lost = lostClasses(held, declaredClasses(config));
  if (lost.length === 0) return `${config.name} keeps its Durable Object classes: ${held.join(', ')}.`;
  if (classChange) return `class change declared for ${config.name}: ${lost.join('; ')}.`;
  throw new GuardError(
    `${config.name}: ${lost.join('; ')}. The objects of a deleted class lose their storage for good. ` +
      'If you want this change, dispatch the deploy with `class-change: true`; if not, restore the class.',
  );
}

async function main() {
  const {
    READER_DIR = '',
    ENVIRONMENT,
    CLASS_CHANGE,
    CLOUDFLARE_API_TOKEN: token,
    CLOUDFLARE_ACCOUNT_ID: accountId,
    CLOUDFLARE_API_BASE_URL: baseUrl,
  } = process.env;
  if (!ENVIRONMENT) throw new GuardError('ENVIRONMENT is not set.');
  if (!token) throw new GuardError('CLOUDFLARE_API_TOKEN is not set.');
  const configPath = findConfigFile(process.cwd());
  if (configPath === undefined) throw new GuardError(`no wrangler config in ${process.cwd()}.`);
  const { read } = await loadReader(READER_DIR);
  const line = await runClassGuard({
    config: read(configPath, ENVIRONMENT),
    accountId,
    classChange: CLASS_CHANGE === 'true',
    api: { fetch: globalThis.fetch, token, base: baseUrl || DEFAULT_API_BASE },
  });
  console.log(`Class guard: ${line}`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch((error) => {
    const known = error instanceof GuardError || error instanceof ReaderError;
    const text = known ? error.message : String(error?.stack ?? error);
    for (const line of text.split('\n')) console.log(`::error::Class guard: ${line}`);
    process.exit(1);
  });
}
