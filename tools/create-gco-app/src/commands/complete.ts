import { findProjectRoot } from '../manifest/find.js';
import { readManifest } from '../manifest/read.js';
import { BINDING_KIND_NAMES } from '../manifest/bindings.js';

export const COMPLETE_SUBCOMMAND = '__complete';

const TOP_LEVEL = ['create', 'add', 'dev', 'completion', 'help'];
const COMPLETION_SHELLS = ['bash', 'zsh'];
const ADD_VERBS = ['website', 'worker', 'go', 'mobile', 'database', 'schema', 'binding', 'durable-object', 'i18n'];
const DATABASE_TYPES = ['d1', 'postgres'];
const ADD_SCHEMA_FLAGS = ['--type'];
const ADD_WEBSITE_FLAGS = ['--domain'];
const ADD_WORKER_FLAGS = ['--area', '--internal', '--i18n'];
const ADD_GO_FLAGS = ['--area', '--internal'];
const ADD_DURABLE_OBJECT_FLAGS = ['--class'];
const CREATE_FLAGS = [
  '--org',
  '--domain',
  '--website',
  '--website-domain',
  '--worker',
  '--durable-object',
  '--go',
  '--area',
  '--internal',
  '--mobile',
  '--d1',
  '--postgres',
  '--i18n',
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
    // `--type <d1|postgres>` belongs to add schema and may sit anywhere after `add`, as `--type d1` or `--type=d1`
    // (which bash splits into `--type`, `=`, `d1`); it is never a positional.
    const { positional, typed } = withoutTypeFlag(prev);
    const verb = positional[1];
    // `add durable-object <host> [--class <Class>]`: the class is a new name, so nothing completes it.
    if (verb === 'durable-object') {
      if (prev.at(-1) === '--class') return [];
      if (cur.startsWith('--')) return prev.includes('--class') ? [] : ADD_DURABLE_OBJECT_FLAGS;
      return positional.length === 2 ? await listHostNames() : [];
    }
    const takesType = verb === undefined || verb === 'schema';
    if (prev.at(-1) === '--type' || (prev.at(-1) === '=' && prev.at(-2) === '--type')) {
      return takesType ? DATABASE_TYPES : [];
    }
    if (cur.startsWith('--type=')) return takesType ? DATABASE_TYPES.map((t) => `--type=${t}`) : [];
    if (cur.startsWith('--')) {
      if (verb === 'website' && !typed) return prev.includes('--domain') ? [] : ADD_WEBSITE_FLAGS;
      if ((verb === 'worker' || verb === 'go') && !typed) {
        const flags = verb === 'worker' ? ADD_WORKER_FLAGS : ADD_GO_FLAGS;
        const addressed = prev.includes('--area') || prev.includes('--internal');
        return addressed ? flags.filter((flag) => flag !== '--area' && flag !== '--internal') : flags;
      }
      return takesType && !typed ? ADD_SCHEMA_FLAGS : [];
    }
    const positionalIndex = positional.length - 1;
    if (positionalIndex === 0) return ADD_VERBS;
    if (positionalIndex === 1) {
      if (verb === 'database') return await listAddableDatabaseTypes();
      if (verb === 'schema') return await listDatabaseNames();
      if (verb === 'binding') return await listBindableComponentNames();
      if (verb === 'i18n') return await listWorkerNames();
      return [];
    }
    if (verb === 'binding') return await listBindingCandidates(positional.slice(2));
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
 * Both types, less `postgres` inside a project that already has its one Postgres database. Outside a project, or when
 * its manifest does not read, both types are offered: `add database` then names what is wrong.
 */
async function listAddableDatabaseTypes(): Promise<string[]> {
  try {
    const root = await findProjectRoot(process.cwd());
    const manifest = await readManifest(root);
    return manifest.spec.databases.some((d) => d.type === 'postgres')
      ? DATABASE_TYPES.filter((t) => t !== 'postgres')
      : DATABASE_TYPES;
  } catch {
    return DATABASE_TYPES;
  }
}

/** The tokens with every `--type` flag and its value removed, and whether one was there. */
function withoutTypeFlag(tokens: string[]): { positional: string[]; typed: boolean } {
  const positional: string[] = [];
  let typed = false;
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!;
    if (token === '--type') {
      typed = true;
      i += tokens[i + 1] === '=' ? 2 : 1;
    } else if (token.startsWith('--type=')) {
      typed = true;
    } else {
      positional.push(token);
    }
  }
  return { positional, typed };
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

/** The workers: `add i18n` gives one the part, or the pieces it lacks. */
async function listWorkerNames(): Promise<string[]> {
  try {
    const root = await findProjectRoot(process.cwd());
    const manifest = await readManifest(root);
    return manifest.spec.components.filter((c) => c.type === 'worker').map((c) => c.name);
  } catch {
    return [];
  }
}

/** The hosts: `add durable-object` adds a class to one, or re-renders it. */
async function listHostNames(): Promise<string[]> {
  try {
    const root = await findProjectRoot(process.cwd());
    const manifest = await readManifest(root);
    return manifest.spec.components.filter((c) => c.type === 'worker' && c.role === 'durable-object').map((c) => c.name);
  } catch {
    return [];
  }
}

/**
 * The next token of `add binding <component> …`: a worker takes a binding kind, then a D1 database, a host and its
 * class, or an HTTP worker; a Go service takes its Postgres database alone.
 */
async function listBindingCandidates(after: string[]): Promise<string[]> {
  try {
    const root = await findProjectRoot(process.cwd());
    const { spec } = await readManifest(root);
    const [componentName, kind, to] = after;
    const component = spec.components.find((c) => c.name === componentName);
    if (component?.type === 'worker') {
      if (after.length === 1) return [...BINDING_KIND_NAMES];
      const others = spec.components.filter((c) => c.type === 'worker' && c.name !== componentName);
      if (after.length === 2 && kind === 'd1') return spec.databases.filter((d) => d.type === 'd1').map((d) => d.name);
      if (after.length === 2 && kind === 'durable-object') return others.filter((c) => c.role === 'durable-object').map((c) => c.name);
      if (after.length === 2 && kind === 'worker') return others.filter((c) => (c.role ?? 'http') === 'http').map((c) => c.name);
      if (after.length === 3 && kind === 'durable-object') return [...(others.find((c) => c.name === to)?.classes ?? [])];
    }
    if (component?.type === 'go' && after.length === 1) {
      return spec.databases.filter((d) => d.type === 'postgres').map((d) => d.name);
    }
    return [];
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
