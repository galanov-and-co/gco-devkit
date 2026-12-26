import type { PlaywrightTestConfig } from '@playwright/test';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { BRANCH_PORT, MAIN_PORT } from './servers.ts';
import { MAIN, OUTPUT, type Checks } from './settings.ts';

/** The Playwright settings of all checks. They serve this branch's build and, once `build-main` ran, the one of `main`. */
export function checksConfig({ build, serve }: Checks): PlaywrightTestConfig {
  const server = (folder: string, port: number) => ({
    command: serve,
    cwd: process.cwd(),
    port,
    env: { BUILD: folder, PORT: String(port) },
  });
  const mainBuild = join(MAIN, 'build');
  return {
    // From the project's folder, wherever the config file itself is.
    testDir: resolve('visual'),
    fullyParallel: true,
    forbidOnly: true,
    // A third gains nothing on the two cores of a CI machine.
    workers: 2,
    timeout: 60_000,
    outputDir: resolve(OUTPUT, 'run'),
    reporter: [['list'], [fileURLToPath(new URL('./report.js', import.meta.url))]],
    webServer: [
      server(build, BRANCH_PORT),
      ...(existsSync(mainBuild) ? [server(mainBuild, MAIN_PORT)] : []),
    ],
  };
}
