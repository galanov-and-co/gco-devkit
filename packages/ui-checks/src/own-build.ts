import { existsSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { BRANCH_PORT, MAIN_PORT } from './servers.ts';
import { MAIN } from './settings.ts';

/** A file in each build that says whose it is. Two servers of the same build would compare it with itself. */
const MARKER = 'ui-checks-build.txt';

export const MAIN_BUILD = join(MAIN, 'build');

/**
 * Writes the marker into the build and, where that holds more than the files of the site, into the first folders below it
 * that have some: a build for Cloudflare Workers keeps them in a folder of its own.
 */
export function markBuild(build: string, owner: 'main' | 'this branch'): void {
  if (!existsSync(build)) return;
  const mark = (folder: string) => {
    writeFileSync(join(folder, MARKER), owner);
    const entries = readdirSync(folder, { withFileTypes: true });
    if (entries.some(({ name }) => /\.(html|ico|svg|png|css|xml)$/.test(name))) return;
    for (const entry of entries) if (entry.isDirectory()) mark(join(folder, entry.name));
  };
  mark(build);
}

/** Playwright runs this before the tests, once the servers are up. */
export default async function proveOwnBuilds(): Promise<void> {
  await proveOwnBuild(BRANCH_PORT, 'this branch');
  if (existsSync(MAIN_BUILD)) await proveOwnBuild(MAIN_PORT, 'main');
}

async function proveOwnBuild(port: number, owner: string): Promise<void> {
  const response = await fetch(`http://127.0.0.1:${port}/${MARKER}`);
  const served = response.ok ? (await response.text()).trim() : '';
  if (served === owner) return;
  throw new Error(
    ['main', 'this branch'].includes(served)
      ? `The server for the build of ${owner} serves the build of ${served}: "serve" has to serve the folder in $BUILD`
      : `The server for the build of ${owner} doesn't serve the file ${MARKER} in it, so nothing shows that it serves the folder in $BUILD. It has to serve it from /, without a base path`,
  );
}
