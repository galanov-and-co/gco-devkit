// noinspection ES6PreferShortImport

import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-pool-workers';
import path from 'node:path';
import type { ViteUserConfig } from 'vitest/config';

interface WorkersRuntimeConfigOptions {
  projectRoot: string;
  wranglerConfigPath?: string;
}

type WorkersMigrations = Awaited<ReturnType<typeof readD1Migrations>>;

let workersMigrationsPromise: Promise<WorkersMigrations> | undefined;
const cloudflarePluginsByConfigPath = new Map<string, NonNullable<ViteUserConfig['plugins']>>();

export async function createWorkersRuntimeConfig(
  options: WorkersRuntimeConfigOptions,
): Promise<Pick<ViteUserConfig, 'plugins' | 'resolve'>> {
  const migrations = await getWorkersMigrations(options.projectRoot);
  const wranglerConfigPath = options.wranglerConfigPath ?? './wrangler.toml';

  return {
    plugins: createCloudflarePlugins(wranglerConfigPath, migrations),
    resolve: {
      alias: {
        '@': path.resolve(options.projectRoot, 'src'),
        '@tests': path.resolve(options.projectRoot, 'tests'),
      },
    },
  };
}

async function getWorkersMigrations(projectRoot: string): Promise<WorkersMigrations> {
  if (!workersMigrationsPromise) {
    workersMigrationsPromise = readD1Migrations(path.join(projectRoot, '../../d1/main/migrations'));
  }

  return workersMigrationsPromise;
}

function createCloudflarePlugins(
  wranglerConfigPath: string,
  migrations: WorkersMigrations,
): NonNullable<ViteUserConfig['plugins']> {
  const cachedPlugins = cloudflarePluginsByConfigPath.get(wranglerConfigPath);
  if (cachedPlugins) {
    return cachedPlugins;
  }

  const plugins: NonNullable<ViteUserConfig['plugins']> = [
    cloudflareTest({
      wrangler: { configPath: wranglerConfigPath },
      miniflare: {
        bindings: { TEST_MIGRATIONS: migrations },
      },
    }),
  ];

  cloudflarePluginsByConfigPath.set(wranglerConfigPath, plugins);
  return plugins;
}
