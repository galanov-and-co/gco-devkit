#!/usr/bin/env tsx

import { statSync, watch } from 'node:fs';
import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createProject } from '../src/create.js';
import type { CreateOptions } from '../src/create.js';

type ComponentType = keyof CreateOptions['components'];
type ComponentsByType = Required<CreateOptions['components']>;

export interface DevScaffoldConfig {
  projectName: string;
  outDir: string;
  components: ComponentsByType;
  includeE2e: boolean;
  watch: boolean;
}

const PACKAGE_ROOT = path.resolve(import.meta.dirname, '..');
const DEV_SCAFFOLD_ROOT = path.join(PACKAGE_ROOT, '.dev-scaffold');

const DEFAULT_PROJECT_NAME = 'dev-app';
const DEFAULT_ORG = 'galanov-and-co';
const DEFAULT_DOMAIN = 'dev.local';
const DEFAULT_COMPONENTS = 'frontend:main,worker:api,backend:api,d1:main';

const COMPONENT_TYPES = new Set<ComponentType>([
  'frontend',
  'worker',
  'backend',
  'd1',
]);

export function parseDevScaffoldArgs(argv: string[]): DevScaffoldConfig {
  let projectName = DEFAULT_PROJECT_NAME;
  let componentsSpec: string | undefined;
  let outDirRaw: string | undefined;
  let includeE2e = true;
  let watchMode = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];

    switch (arg) {
      case '--':
        break;
      case '--components':
        componentsSpec = requireValue(argv, i, arg);
        i++;
        break;
      case '--project-name':
        projectName = requireValue(argv, i, arg);
        i++;
        break;
      case '--out-dir':
        outDirRaw = requireValue(argv, i, arg);
        i++;
        break;
      case '--no-e2e':
        includeE2e = false;
        break;
      case '--watch':
        watchMode = true;
        break;
      case '--help':
      case '-h':
        throw new UsageHelp(helpText());
      default:
        throw new Error(`Unknown option: ${arg}`);
    }
  }

  if (projectName.trim().length === 0) {
    throw new Error('--project-name must not be empty');
  }

  const outDir = resolveDevOutDir(projectName, outDirRaw);

  return {
    projectName,
    outDir,
    components: parseComponents(componentsSpec ?? DEFAULT_COMPONENTS),
    includeE2e,
    watch: watchMode,
  };
}

export function parseComponents(spec: string): ComponentsByType {
  const components: ComponentsByType = {
    frontend: [],
    worker: [],
    backend: [],
    d1: [],
  };

  const normalized = spec.trim();
  if (normalized === 'none') {
    return components;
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
        `Invalid component spec "${entry}". Expected <type>:<name>, e.g. worker:api.`,
      );
    }

    if (!isComponentType(type)) {
      throw new Error(
        `Invalid component type "${type}". Expected one of: ${Array.from(COMPONENT_TYPES).join(', ')}.`,
      );
    }

    components[type].push(name);
  }

  return components;
}

export function resolveDevOutDir(projectName: string, outDirRaw?: string): string {
  const outDir = outDirRaw
    ? path.resolve(PACKAGE_ROOT, outDirRaw)
    : path.join(DEV_SCAFFOLD_ROOT, projectName);

  if (!isPathInside(DEV_SCAFFOLD_ROOT, outDir)) {
    throw new Error(
      `Dev scaffold output must be inside ${path.relative(PACKAGE_ROOT, DEV_SCAFFOLD_ROOT)}.`,
    );
  }

  return outDir;
}

export async function regenerateDevScaffold(
  config: DevScaffoldConfig,
): Promise<void> {
  await rm(config.outDir, { recursive: true, force: true });
  await mkdir(path.dirname(config.outDir), { recursive: true });

  await createProject({
    projectName: config.projectName,
    org: DEFAULT_ORG,
    domain: DEFAULT_DOMAIN,
    targetDir: config.outDir,
    components: config.components,
    includeE2e: config.includeE2e,
    install: false,
    git: false,
  });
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
  await regenerateDevScaffold(config);
  console.log('Dev scaffold ready.');
}

function watchForScaffoldChanges(config: DevScaffoldConfig): void {
  const targets = [
    path.join(PACKAGE_ROOT, 'src'),
    path.join(PACKAGE_ROOT, 'templates'),
    path.join(PACKAGE_ROOT, 'dependency-sources'),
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
    const watcher = watch(target, { recursive: isDirectory(target) }, () => {
      schedule();
    });
    return watcher;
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

function isComponentType(value: string): value is ComponentType {
  return COMPONENT_TYPES.has(value as ComponentType);
}

function isPathInside(parent: string, child: string): boolean {
  const relative = path.relative(parent, child);
  return relative.length > 0 && !relative.startsWith('..') && !path.isAbsolute(relative);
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
    `  --project-name <name>   Default: ${DEFAULT_PROJECT_NAME}.`,
    '  --out-dir <path>        Must resolve inside .dev-scaffold/.',
    '  --no-e2e               Skip e2e scaffold.',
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
