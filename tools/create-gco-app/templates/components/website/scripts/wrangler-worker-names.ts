/**
 * Reads the Worker names a `wrangler.toml` deploys to, with wrangler's own
 * config reader — the parser and the env-name defaulting `wrangler deploy
 * --env <x>` uses, so the comparison in `switch-frontend-mode.ts` grades what
 * a deploy would target.
 *
 * Three properties the switch depends on:
 *
 * - **An env is read only from a file that declares it.** wrangler throws
 *   "No environment found in configuration with name …" when asked for an env
 *   a file with an env table lacks, so asking the current file about an env
 *   only the next file has (or the reverse) would turn a legitimate config
 *   into a failure.
 * - **Warnings are hidden.** Without `hideWarnings` wrangler prints its field
 *   warnings, naming the file's temp path, around the switch's own output.
 * - **The reader proves itself first.** `unstable_readConfig` and
 *   `experimental_readRawConfig` are not stable API. A wrangler release that
 *   keeps both exports but changes what they return would read every name as
 *   `undefined`, which the diff treats as "nothing deployed" — and the switch
 *   would overwrite. `checkReaderCanary` reads a fixed file with a known
 *   answer before either real file is trusted.
 *
 * Wrangler's error for a rejected file names the path it read, relative to
 * the working directory. For a temp file that path changes on every run, so
 * each read carries a stable label that replaces it.
 */

import fs from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  compareConfigNames,
  type ComparisonResult,
  type ConfigSide,
  type VarKeys,
  type WorkerNames,
} from './worker-names.ts';

/** The two wrangler calls the check needs, behind a seam tests can replace. */
export interface WorkerNameReader {
  readonly version: string;
  /** The keys of the file's own raw `env` table. */
  readonly envKeys: (configPath: string) => string[];
  /** The effective name for the top level (`env` omitted) or one env. */
  readonly name: (configPath: string, env?: string) => unknown;
  /** The `vars` keys the file declares itself, by table (`top-level`, `[env.<name>]`). */
  readonly varKeys?: (configPath: string) => VarKeys;
}

/** wrangler cannot be loaded from the website root: an install fault. */
export class ReaderUnavailableError extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = 'ReaderUnavailableError';
  }
}

/** wrangler rejected a file; the message is wrangler's, with the path masked. */
export class ConfigRejectedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigRejectedError';
  }
}

/** The canary: a known file, and exactly what a working reader returns for it. */
export const CANARY_TOML = [
  'name = "gco-canary"',
  'main = "x.ts"',
  'compatibility_date = "2026-01-01"',
  '[env.staging]',
  '[env.production]',
  'name = "gco-canary-production"',
  '',
].join('\n');

export const CANARY_NAMES: WorkerNames = {
  topLevel: 'gco-canary',
  env: { staging: 'gco-canary-staging', production: 'gco-canary-production' },
};

const CANARY_LABEL = '<canary>';

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function wranglerVersion(manifest: string): string {
  const pkg = JSON.parse(fs.readFileSync(manifest, 'utf8')) as { version?: unknown };
  return typeof pkg.version === 'string' ? pkg.version : 'unknown version';
}

/**
 * The `package.json` of the wrangler this website installs: the first
 * `node_modules/wrangler` walking up from the website root.
 *
 * Walked by hand rather than `require.resolve('wrangler')` because pnpm's bin
 * shims — `tsx` under `pnpm mode:*` included — export a `NODE_PATH` holding
 * the store's hoisted `node_modules/.pnpm/node_modules`, and Node falls back
 * to it. A website with no wrangler of its own would then read names with
 * whichever copy the store happened to hoist.
 */
function findWranglerManifest(websiteRoot: string): string | undefined {
  return findInstalledManifest(websiteRoot, 'wrangler');
}

/** The first `node_modules/<name>/package.json` walking up from `from`, by hand for the reason above. */
function findInstalledManifest(from: string, name: string): string | undefined {
  for (let dir = path.resolve(from); ; dir = path.dirname(dir)) {
    const manifest = path.join(dir, 'node_modules', name, 'package.json');
    if (fs.existsSync(manifest)) {
      return manifest;
    }
    if (dir === path.dirname(dir)) {
      return undefined;
    }
  }
}

/**
 * The newest compatibility date the installed wrangler's Workers runtime supports: the `compatibilityDate`
 * its `workerd` dependency exports. Undefined when either package does not resolve.
 */
export function installedRuntimeCompatibilityDate(websiteRoot: string): string | undefined {
  const wrangler = findWranglerManifest(websiteRoot);
  // From wrangler's real directory: under pnpm, workerd is wrangler's dependency, not the website's.
  const manifest =
    wrangler === undefined
      ? undefined
      : findInstalledManifest(path.dirname(fs.realpathSync(wrangler)), 'workerd');
  if (manifest === undefined) {
    return undefined;
  }
  try {
    const workerd = createRequire(manifest)(path.dirname(manifest)) as Record<string, unknown>;
    const date = workerd['compatibilityDate'];
    return typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : undefined;
  } catch {
    return undefined;
  }
}

/** Loads wrangler from the website root and checks both exports exist. */
export async function loadWorkerNameReader(websiteRoot: string): Promise<WorkerNameReader> {
  const manifest = findWranglerManifest(websiteRoot);
  let entry: string;
  try {
    if (manifest === undefined) {
      throw new Error('no node_modules/wrangler');
    }
    // A self-reference from inside the package resolves through its own
    // `exports`, before any NODE_PATH entry is consulted.
    entry = createRequire(manifest).resolve('wrangler');
  } catch {
    throw new ReaderUnavailableError('"wrangler" does not resolve');
  }
  let wrangler: Record<string, unknown>;
  try {
    wrangler = (await import(pathToFileURL(entry).href)) as Record<string, unknown>;
  } catch (error) {
    throw new ReaderUnavailableError(
      `importing wrangler threw: ${messageOf(error).split('\n')[0]}`,
    );
  }
  const readRawConfig = wrangler['experimental_readRawConfig'];
  const readConfig = wrangler['unstable_readConfig'];
  for (const [exportName, value] of [
    ['experimental_readRawConfig', readRawConfig],
    ['unstable_readConfig', readConfig],
  ] as const) {
    if (typeof value !== 'function') {
      throw new ReaderUnavailableError(`wrangler has no function export "${exportName}"`);
    }
  }
  const readRaw = readRawConfig as (args: { config: string }) => {
    rawConfig?: { env?: unknown; vars?: unknown };
  };
  const read = readConfig as (
    args: { config: string; env?: string },
    options: { hideWarnings: boolean },
  ) => { name?: unknown };
  return {
    version: wranglerVersion(manifest),
    envKeys: (configPath) => {
      const env = readRaw({ config: configPath }).rawConfig?.env;
      return env !== null && typeof env === 'object' ? Object.keys(env) : [];
    },
    varKeys: (configPath) => {
      const raw = readRaw({ config: configPath }).rawConfig;
      const keysOf = (table: unknown): string[] =>
        table !== null && typeof table === 'object' ? Object.keys(table) : [];
      const tables: Record<string, string[]> = { 'top-level': keysOf(raw?.vars) };
      const envs = raw?.env;
      if (envs !== null && typeof envs === 'object') {
        for (const [name, value] of Object.entries(envs as Record<string, unknown>)) {
          tables[`[env.${name}]`] = keysOf((value as { vars?: unknown } | null)?.vars);
        }
      }
      return tables;
    },
    name: (configPath, env) =>
      read(env === undefined ? { config: configPath } : { config: configPath, env }, {
        hideWarnings: true,
      }).name,
  };
}

/**
 * Every spelling wrangler may use for the file's path, longest first. wrangler
 * names the path it was given, relative to the working directory, without
 * resolving symlinks.
 */
function pathSpellings(configPath: string): string[] {
  const absolute = path.resolve(configPath);
  return [absolute, path.relative(process.cwd(), absolute)]
    .filter(Boolean)
    .sort((a, b) => b.length - a.length);
}

function maskPath(message: string, configPath: string, label: string): string {
  let masked = message;
  for (const spelling of pathSpellings(configPath)) {
    masked = masked.replaceAll(spelling, label);
  }
  return masked;
}

function asName(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

/**
 * The effective Worker name of the top level and of every env the file
 * declares. Throws `ConfigRejectedError` when wrangler rejects the file.
 */
export function readWorkerNames(
  reader: WorkerNameReader,
  configPath: string,
  label: string,
): WorkerNames {
  try {
    const topLevel = asName(reader.name(configPath));
    const env: Record<string, string | undefined> = {};
    for (const key of reader.envKeys(configPath)) {
      env[key] = asName(reader.name(configPath, key));
    }
    return { topLevel, env };
  } catch (error) {
    throw new ConfigRejectedError(maskPath(messageOf(error), configPath, label));
  }
}

function sameNames(a: WorkerNames, b: WorkerNames): boolean {
  const keys = (names: WorkerNames) => Object.keys(names.env).sort();
  return (
    a.topLevel === b.topLevel &&
    JSON.stringify(keys(a)) === JSON.stringify(keys(b)) &&
    keys(a).every((key) => a.env[key] === b.env[key])
  );
}

/** Reads the canary in `dir`. `undefined` = the reader answered correctly. */
export async function checkReaderCanary(
  reader: WorkerNameReader,
  dir: string,
): Promise<Extract<ComparisonResult, { kind: 'reader-fault' }> | undefined> {
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, 'wrangler.toml');
  await writeFile(file, CANARY_TOML, 'utf8');
  let actual: WorkerNames;
  try {
    actual = readWorkerNames(reader, file, CANARY_LABEL);
  } catch (error) {
    return {
      kind: 'reader-fault',
      expected: CANARY_NAMES,
      error: messageOf(error),
      version: reader.version,
    };
  }
  return sameNames(actual, CANARY_NAMES)
    ? undefined
    : { kind: 'reader-fault', expected: CANARY_NAMES, actual, version: reader.version };
}

/** One `wrangler.toml` as a side of `compareConfigNames`, its rejections naming `label`. */
export function wranglerSide(
  reader: WorkerNameReader,
  configPath: string,
  label: string,
): ConfigSide {
  return {
    // Promises that reject on a throw: `compareConfigNames` awaits each side.
    names: () => new Promise((resolve) => resolve(readWorkerNames(reader, configPath, label))),
    ...(reader.varKeys === undefined
      ? {}
      : { varKeys: () => new Promise((resolve) => resolve(reader.varKeys!(configPath))) }),
  };
}

/**
 * Proves the reader, then reads the next file (written under `tmpDir`), then
 * the current one. The next file is read first so a template fault is
 * reported before a choice the flag could make. The caller owns `tmpDir`.
 */
export async function compareWorkerNames(options: {
  reader: WorkerNameReader;
  nextText: string;
  nextLabel: string;
  currentPath: string;
  tmpDir: string;
}): Promise<ComparisonResult> {
  const { reader, nextText, nextLabel, currentPath, tmpDir } = options;
  const fault = await checkReaderCanary(reader, path.join(tmpDir, 'canary'));
  if (fault !== undefined) {
    return fault;
  }
  const nextPath = path.join(tmpDir, 'next', 'wrangler.toml');
  await mkdir(path.dirname(nextPath), { recursive: true });
  await writeFile(nextPath, nextText, 'utf8');
  return compareConfigNames({
    next: wranglerSide(reader, nextPath, nextLabel),
    current: wranglerSide(reader, currentPath, 'wrangler.toml'),
  });
}
