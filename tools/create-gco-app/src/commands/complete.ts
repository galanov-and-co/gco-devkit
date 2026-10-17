import { findProjectRoot } from '../manifest/find.js';
import { readManifest } from '../manifest/read.js';

export const COMPLETE_SUBCOMMAND = '__complete';

const TOP_LEVEL = ['create', 'add', 'dev', 'completion', 'help'];
const COMPLETION_SHELLS = ['bash', 'zsh'];
const ADD_VERBS = ['frontend', 'worker', 'go', 'mobile', 'database', 'schema', 'binding'];
const DATABASE_TYPES = ['d1', 'postgres'];
const CREATE_FLAGS = [
  '--org',
  '--domain',
  '--frontend',
  '--worker',
  '--go',
  '--mobile',
  '--d1',
  '--postgres',
  '--no-install',
  '--no-git',
  '--no-seed-wiki',
];
const DEV_SUBCOMMANDS = ['use-local-deps', 'use-published-deps'];
const USE_LOCAL_DEPS_FLAGS = ['--devkit-path', '--dry-run', '--force'];
const USE_PUBLISHED_DEPS_FLAGS = ['--dry-run'];

/**
 * Compute completion candidates for a given args array.
 *
 * The last element of `args` is treated as the current token (possibly empty);
 * earlier elements form the positional context. The returned list is filtered
 * by the current-token prefix before being printed. Never throws.
 */
export async function computeCompletions(args: string[]): Promise<string[]> {
  try {
    const cur = args.length > 0 ? (args[args.length - 1] ?? '') : '';
    const prev = args.length > 0 ? args.slice(0, -1) : [];
    const candidates = await candidatesFor(prev, cur);
    return candidates.filter((c) => c.startsWith(cur));
  } catch {
    return [];
  }
}

async function candidatesFor(prev: string[], cur: string): Promise<string[]> {
  if (prev.length === 0) return TOP_LEVEL;

  const sub = prev[0];

  if (sub === 'create') {
    if (cur.startsWith('--')) return CREATE_FLAGS;
    return [];
  }

  if (sub === 'add') {
    const positionalIndex = prev.length - 1;
    if (positionalIndex === 0) return ADD_VERBS;
    if (positionalIndex === 1) {
      const verb = prev[1];
      if (verb === 'database') return await listAddableDatabaseTypes();
      if (verb === 'schema') return await listDatabaseNames();
      if (verb === 'binding') return await listBindableComponentNames();
      return [];
    }
    return [];
  }

  if (sub === 'completion') {
    if (prev.length === 1) return COMPLETION_SHELLS;
    return [];
  }

  if (sub === 'dev') {
    if (prev.length === 1) return DEV_SUBCOMMANDS;
    const devSub = prev[1];
    if (devSub === 'use-local-deps') {
      if (cur.startsWith('--')) return USE_LOCAL_DEPS_FLAGS;
      return [];
    }
    if (devSub === 'use-published-deps') {
      if (cur.startsWith('--')) return USE_PUBLISHED_DEPS_FLAGS;
      return [];
    }
    return [];
  }

  return [];
}

/**
 * Both types outside a project; inside one, both less `postgres` once it has its one Postgres database, and none
 * when its manifest is refused, as `add database` would refuse it.
 */
async function listAddableDatabaseTypes(): Promise<string[]> {
  let root: string;
  try {
    root = await findProjectRoot(process.cwd());
  } catch {
    return DATABASE_TYPES;
  }
  try {
    const manifest = await readManifest(root);
    return manifest.spec.databases.some((d) => d.type === 'postgres')
      ? DATABASE_TYPES.filter((t) => t !== 'postgres')
      : DATABASE_TYPES;
  } catch {
    return [];
  }
}

async function listDatabaseNames(): Promise<string[]> {
  try {
    const root = await findProjectRoot(process.cwd());
    const manifest = await readManifest(root);
    return [...new Set(manifest.spec.databases.map((d) => d.name))];
  } catch {
    return [];
  }
}

async function listBindableComponentNames(): Promise<string[]> {
  try {
    const root = await findProjectRoot(process.cwd());
    const manifest = await readManifest(root);
    return manifest.spec.components
      .filter((c) => c.type === 'worker' || c.type === 'go')
      .map((c) => c.name);
  } catch {
    return [];
  }
}

/**
 * Run the hidden completion handler and exit. Invoked directly from index.ts
 * before Commander parses argv, so option-parsing never strips intermediate
 * tokens (e.g. trailing `--`) out of the user's typed command line.
 */
export async function runCompleteAndExit(args: string[]): Promise<never> {
  const completions = await computeCompletions(args);
  for (const c of completions) {
    process.stdout.write(`${c}\n`);
  }
  process.exit(0);
}
