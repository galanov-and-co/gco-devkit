import type { PlaywrightTestConfig } from '@playwright/test';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { markBuild, type Served } from './own-build.ts';
import { BRANCH_PORT, MAIN_PORT } from './servers.ts';
import { basePath, branchSide, MAIN, mainSide, OUTPUT, type Checks } from './settings.ts';

/** The Playwright settings of all checks. They serve this branch's build and, once `build-main` ran, the one of `main`. */
export function checksConfig(checks: Checks): PlaywrightTestConfig {
  const { serve } = checks;
  if (!/\$(BUILD\b|\{BUILD\})/.test(serve))
    throw new Error(
      `"serve" in visual/checks.ts has to name the folder it serves, $BUILD: "${serve}" would serve the same build twice`,
    );
  const main = existsSync(join(MAIN, 'commit')) ? mainSide() : undefined;
  const served: Served[] = [
    { owner: 'this branch', side: branchSide(checks), port: BRANCH_PORT },
    ...(main ? [{ owner: 'main' as const, side: main, port: MAIN_PORT }] : []),
  ];
  // Before the servers start, because some list their files only once.
  for (const { owner, side } of served) markBuild(side.build, owner);
  return {
    // From the project's folder, wherever the config file itself is.
    testDir: resolve('visual'),
    fullyParallel: true,
    forbidOnly: true,
    // A third gains nothing on the two cores of a CI machine.
    workers: 2,
    timeout: 60_000,
    outputDir: resolve(OUTPUT, 'run'),
    reporter: [
      ['list'],
      ...['./page-report.js', './report.js'].map((file): [string] => [
        fileURLToPath(new URL(file, import.meta.url)),
      ]),
    ],
    globalSetup: fileURLToPath(new URL('./own-build.js', import.meta.url)),
    // Chromium otherwise repaints only part of a picture after a late change, and rounded corners come out in two ways.
    use: { launchOptions: { args: ['--disable-partial-raster'] } },
    metadata: { served },
    webServer: served.map(({ side, port }) => ({
      command: serve,
      cwd: process.cwd(),
      port,
      env: { BUILD: side.build, PORT: String(port), BASE: basePath(side.checks) || '/' },
    })),
  };
}
