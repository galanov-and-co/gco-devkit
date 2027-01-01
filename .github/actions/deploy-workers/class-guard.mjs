#!/usr/bin/env node
/**
 * The class guard: no deploy loses a Durable Object class, and with it the storage of every object of that class
 * (`portfolio/how-to/durable-objects.md`). It compares the classes Cloudflare holds for this Worker with the ones its
 * wrangler config declares for the environment, before anything uploads. A class that the config leaves out, or marks
 * deleted, renamed or transferred, fails unless the dispatch said `class-change: true`. A new class passes.
 *
 * When Cloudflare lists no class for the Worker, or refuses the token the list (HTTP 403, as it may for a token of one
 * Worker), the config is judged alone: any class it marks deleted, renamed or transferred fails the same way. A class
 * only missing is then Cloudflare's to refuse: documented for `exports`, not for `migrations`. Any other failed read
 * stops the deploy.
 *
 * It runs for every Worker, since a config that lost all its classes declares none.
 *
 * Runs in the service directory. Environment: READER_DIR (from install-wrangler-reader.sh), ENVIRONMENT, CLASS_CHANGE
 * ('true' or anything else), CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID (empty: looked up from the token), and
 * optionally CLOUDFLARE_API_BASE_URL (tests point it at a local server). Writes the step output `checked` when it passes.
 */
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { writeOutputs } from '../step-output.mjs';
import { DEFAULT_API_BASE, EMPTY_TOKEN, GuardError, apiErrors, cloudflareGet } from './route-guard.mjs';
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

/** Why each class in `names` would be lost: one line per class. */
export function lostClasses(names, declared) {
  return names.flatMap((name) => {
    const state = declared.get(name);
    if (state === undefined) return [`${name} is missing from the config`];
    return LOSING_STATES.includes(state) ? [`${name} is marked ${state}`] : [];
  });
}

/** Cloudflare refused the token a list. */
class ListRefusedError extends GuardError {}

async function getList(url, what, api) {
  const { status, body } = await cloudflareGet(url, api);
  if (status === 403) throw new ListRefusedError(`Cloudflare refused ${what} (HTTP 403).${apiErrors(body)}`);
  if (status !== 200 || body?.success !== true || !Array.isArray(body.result)) {
    throw new GuardError(`reading ${what} returned HTTP ${status}.${apiErrors(body)}`);
  }
  return body;
}

/** The one account the token reaches, found as wrangler finds it: `/accounts`, then `/memberships`. */
async function onlyAccount(api) {
  const accounts = await getList(`${api.base}/accounts`, 'the accounts of the token', api);
  let ids = accounts.result.map((account) => account.id);
  if (ids.length === 0) {
    const memberships = await getList(`${api.base}/memberships`, 'the memberships of the token', api);
    ids = memberships.result.map((membership) => membership.account.id);
  }
  if (ids.length !== 1) {
    throw new GuardError(`the token reaches ${ids.length} accounts, so pass \`cloudflare-account-id\`.`);
  }
  return ids[0];
}

/** The classes Cloudflare lists for `script`. Throws when they can't be read. */
export async function readLiveClasses(script, accountId, api) {
  const account = accountId || (await onlyAccount(api));
  const classes = [];
  let count = 0;
  for (let page = 1; ; page += 1) {
    const url = `${api.base}/accounts/${account}/workers/durable_objects/namespaces?page=${page}&per_page=${PER_PAGE}`;
    const { result, result_info: info } = await getList(url, `the Durable Object classes of ${script}`, api);
    for (const entry of result) if (entry.script === script) classes.push(entry.class);
    count += result.length;
    // Never ask past the last page: what Cloudflare answers there is not documented.
    const more = Number.isInteger(info?.total_count) ? count < info.total_count : result.length === PER_PAGE;
    if (!more || result.length === 0) return classes.sort();
  }
}

/** The line to print; throws a GuardError when the deploy would lose a class it did not declare. */
export async function runClassGuard({ config, accountId, classChange, api }) {
  if (typeof config.name !== 'string') throw new GuardError('the wrangler config has no name.');
  const declared = declaredClasses(config);
  let held = [];
  let unlisted = `Cloudflare lists no Durable Object class for ${config.name}`;
  try {
    held = await readLiveClasses(config.name, accountId, api);
  } catch (error) {
    if (!(error instanceof ListRefusedError)) throw error;
    unlisted = error.message;
  }
  const marked = [...declared.keys()].filter((name) => LOSING_STATES.includes(declared.get(name)));
  const lost = lostClasses(held.length > 0 ? held : marked, declared);
  if (lost.length === 0) {
    return held.length > 0
      ? `${config.name} keeps its Durable Object classes: ${held.join(', ')}.`
      : `${unlisted.replace(/\.$/, '')}, and its config marks none deleted, renamed or transferred.`;
  }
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
  if (!token) throw new GuardError(EMPTY_TOKEN);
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
  writeOutputs({ checked: true });
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  main().catch((error) => {
    const known = error instanceof GuardError || error instanceof ReaderError;
    const text = known ? error.message : String(error?.stack ?? error);
    for (const line of text.split('\n')) console.log(`::error::Class guard: ${line}`);
    process.exit(1);
  });
}
