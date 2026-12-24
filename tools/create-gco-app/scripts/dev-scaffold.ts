#!/usr/bin/env tsx

import { statSync, watch } from 'node:fs';
import { mkdir, rm } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createProject, OPENAPI_CODEGEN_PENDING_NOTICE } from '../src/create.js';
import type { CreateOptions } from '../src/create.js';
import { formatUnboundNotice } from '../src/add.js';
import { useLocalDeps } from '../src/dev/deps.js';
import { outsideAnyRepository, shellLine } from '../src/scaffold/outside-any-repository.js';

type ComponentType = keyof CreateOptions['components'];
type DatabaseType = keyof CreateOptions['databases'];
type ResourceType = ComponentType | DatabaseType;

type ComponentsByType = Required<CreateOptions['components']>;
type DatabasesByType = Required<CreateOptions['databases']>;

export interface DevScaffoldConfig {
  projectName: string;
  outDir: string;
  components: ComponentsByType;
  databases: DatabasesByType;
  watch: boolean;
  published: boolean;
}

const PACKAGE_ROOT = path.resolve(import.meta.dirname, '..');
const REPO_ROOT = path.resolve(PACKAGE_ROOT, '../..');
const SCAFFOLDED_DEV_APP = path.join(PACKAGE_ROOT, '.scaffolded-dev-app');
const execFileAsync = promisify(execFile);

const DEFAULT_PROJECT_NAME = 'dev-app';
const DEFAULT_ORG = 'galanov-and-co';
const DEFAULT_DOMAIN = 'dev.local';
const DEFAULT_COMPONENTS = 'website:main,worker:api,go:server,mobile:app,d1:main';

const COMPONENT_TYPES = new Set<ComponentType>(['website', 'worker', 'go', 'mobile']);
const DATABASE_TYPES = new Set<DatabaseType>(['d1', 'postgres']);

export function parseDevScaffoldArgs(argv: string[]): DevScaffoldConfig {
  let componentsSpec: string | undefined;
  let watchMode = false;
  let published = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];

    switch (arg) {
      case '--':
        break;
      case '--components':
        componentsSpec = requireValue(argv, i, arg);
        i++;
        break;
      case '--watch':
        watchMode = true;
        break;
      case '--published':
        published = true;
        break;
      case '--help':
      case '-h':
        throw new UsageHelp(helpText());
      default:
        throw new Error(`Unknown option: ${arg}`);
    }
  }

  const { components, databases } = parseComponents(componentsSpec ?? DEFAULT_COMPONENTS);
  return {
    projectName: DEFAULT_PROJECT_NAME,
    outDir: resolveDevOutDir(),
    components,
    databases,
    watch: watchMode,
    published,
  };
}

export function parseComponents(spec: string): { components: ComponentsByType; databases: DatabasesByType } {
  const components: ComponentsByType = { website: [], worker: [], go: [], mobile: [] };
  const databases: DatabasesByType = { d1: [], postgres: [] };

  const normalized = spec.trim();
  if (normalized === 'none') {
    return { components, databases };
  }

  if (normalized.length === 0) {
    throw new Error('--components must not be empty. Use "none" for root-only scaffold.');
  }

  for (const entry of normalized.split(',')) {
    const [rawType, rawName, extra] = entry.split(':');
    const type = rawType?.trim();
    const name = rawName?.trim();

    if (extra !== undefined || !type || !name) {
      throw new Error(
        `Invalid resource spec "${entry}". Expected <type>:<name>, e.g. worker:api.`,
      );
    }

    if (!isResourceType(type)) {
      const allTypes = [...COMPONENT_TYPES, ...DATABASE_TYPES].join(', ');
      throw new Error(
        `Invalid resource type "${type}". Expected one of: ${allTypes}.`,
      );
    }

    if (COMPONENT_TYPES.has(type as ComponentType)) {
      components[type as ComponentType].push(name);
    } else {
      databases[type as DatabaseType].push(name);
    }
  }

  return { components, databases };
}

export function resolveDevOutDir(): string {
  return SCAFFOLDED_DEV_APP;
}

export async function regenerateDevScaffold(
  config: DevScaffoldConfig,
): Promise<void> {
  await rm(config.outDir, { recursive: true, force: true });
  await mkdir(path.dirname(config.outDir), { recursive: true });

  const result = await createProject({
    projectName: config.projectName,
    org: DEFAULT_ORG,
    domain: DEFAULT_DOMAIN,
    targetDir: config.outDir,
    components: config.components,
    // Every backend serves the area of its own name.
    areas: Object.fromEntries([...config.components.worker, ...config.components.go].map((name) => [name, name])),
    databases: config.databases,
    install: false,
    git: false,
    // Never seed a throwaway dev-app into the real gco-wiki corpus — the dev
    // loop often runs with GCO_WIKI_PATH set / a wiki checkout reachable.
    seedWiki: false,
  });

  // Surface worker/go components left unbound by an ambiguous DB spec.
  const unboundNotice = formatUnboundNotice(result.unboundComponents);
  if (unboundNotice.length > 0) {
    console.warn(`\n${unboundNotice.join('\n')}\n`);
  }
  if (result.openapiCodegenPending) {
    console.warn(`\n${OPENAPI_CODEGEN_PENDING_NOTICE}\n`);
  }
}

async function main(): Promise<void> {
  const config = parseDevScaffoldArgs(process.argv.slice(2));

  await runRegeneration(config);

  if (config.watch) {
    watchForScaffoldChanges(config);
  }
}

async function runRegeneration(config: DevScaffoldConfig): Promise<void> {
  console.log(`Regenerating dev scaffold at ${path.relative(PACKAGE_ROOT, config.outDir)}...`);
  if (!config.published) {
    await buildDevkitPackages();
  }
  await regenerateDevScaffold(config);
  if (!config.published) {
    const result = await useLocalDeps({
      consumerRoot: config.outDir,
      devkitRoot: REPO_ROOT,
      force: true,
    });
    console.log(`Linked ${result.linked.length} @galanov-and-co/* packages to ${REPO_ROOT}.`);
  }
  console.log(readyMessage(config));
}

/**
 * The line that ends a regeneration. The dev app is not a repository and sits inside this checkout, so a plain
 * `pnpm install` there would let lefthook's postinstall overwrite this checkout's shared hooks (gco-devkit#1037):
 * the install it names finds no repository above the dev app. It runs in a subshell, so the shell stays where the
 * operator typed it and the next command of the README and wiki recipes runs from there too.
 */
export function readyMessage(config: Pick<DevScaffoldConfig, 'outDir' | 'published'>): string {
  const install = shellLine(outsideAnyRepository(config.outDir), 'pnpm install');
  const purpose = config.published ? 'install published dependencies' : 'materialize local links';
  const dir = path.relative(process.cwd(), config.outDir) || '.';
  return `Dev scaffold ready. Run \`(cd ${dir} && ${install})\` to ${purpose}.`;
}

async function buildDevkitPackages(): Promise<void> {
  await execFileAsync(
    'pnpm',
    [
      '-r',
      '--filter',
      './packages/*',
      '--filter',
      './configs/*',
      '--filter',
      './tools/*',
      'run',
      '--if-present',
      'build',
    ],
    { cwd: REPO_ROOT },
  );
}

function watchForScaffoldChanges(config: DevScaffoldConfig): void {
  const targets = [
    path.join(PACKAGE_ROOT, 'src'),
    path.join(PACKAGE_ROOT, 'templates'),
    path.join(PACKAGE_ROOT, 'dependencies'),
    path.join(PACKAGE_ROOT, 'package.json'),
    fileURLToPath(import.meta.url),
  ];

  let timer: NodeJS.Timeout | undefined;
  let running = false;
  let pending = false;

  function schedule(): void {
    if (timer) {
      clearTimeout(timer);
    }

    timer = setTimeout(() => {
      void rerun();
    }, 250);
  }

  async function rerun(): Promise<void> {
    if (running) {
      pending = true;
      return;
    }

    running = true;
    pending = false;

    try {
      await runRegeneration(config);
    } catch (err) {
      console.error(err instanceof Error ? err.message : String(err));
    } finally {
      running = false;
      if (pending) {
        await rerun();
      }
    }
  }

  const watchers = targets.map((target) => {
    return watch(target, { recursive: isDirectory(target) }, () => {
      schedule();
    });
  });

  console.log('Watching scaffold sources. Press Ctrl+C to stop.');

  process.on('SIGINT', () => {
    for (const watcher of watchers) {
      watcher.close();
    }
    process.exit(0);
  });
}

function requireValue(argv: string[], index: number, flag: string): string {
  const value = argv[index + 1];
  if (value === undefined || value.startsWith('--')) {
    throw new Error(`Missing value for ${flag}`);
  }
  return value;
}

function isResourceType(value: string): value is ResourceType {
  return COMPONENT_TYPES.has(value as ComponentType) || DATABASE_TYPES.has(value as DatabaseType);
}

function isDirectory(target: string): boolean {
  try {
    return statSync(target).isDirectory();
  } catch {
    return false;
  }
}

function helpText(): string {
  return [
    'Usage: pnpm scaffold:dev -- [options]',
    '',
    'Options:',
    `  --components <spec>     Default: ${DEFAULT_COMPONENTS}. Use "none" for root-only scaffold.`,
    '  --published            Keep registry-backed published dependency behavior.',
    '  --watch                Regenerate on scaffold source changes.',
  ].join('\n');
}

class UsageHelp extends Error {}

const entrypoint = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (entrypoint === fileURLToPath(import.meta.url)) {
  main().catch((err: unknown) => {
    if (err instanceof UsageHelp) {
      console.log(err.message);
      process.exit(0);
    }

    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
