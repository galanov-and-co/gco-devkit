import type { PlaywrightTestConfig } from '@playwright/test';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { MAIN_BUILD, markBuild } from './own-build.ts';
import { BRANCH_PORT, MAIN_PORT } from './servers.ts';
import { OUTPUT, type Checks } from './settings.ts';

/** The Playwright settings of all checks. They serve this branch's build and, once `build-main` ran, the one of `main`. */
export function checksConfig({ build, serve }: Checks): PlaywrightTestConfig {
  if (!/\$(BUILD\b|\{BUILD\})/.test(serve))
    throw new Error(
      `"serve" in visual/checks.ts has to name the folder it serves, $BUILD: "${serve}" would serve the same build twice`,
    );
  // Before the servers start, because some list their files only once.
  markBuild(build, 'this branch');
  markBuild(MAIN_BUILD, 'main');
  const server = (folder: string, port: number) => ({
    command: serve,
    cwd: process.cwd(),
    port,
    env: { BUILD: folder, PORT: String(port) },
  });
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
    globalSetup: fileURLToPath(new URL('./own-build.js', import.meta.url)),
    webServer: [
      server(build, BRANCH_PORT),
      ...(existsSync(MAIN_BUILD) ? [server(MAIN_BUILD, MAIN_PORT)] : []),
    ],
  };
}
