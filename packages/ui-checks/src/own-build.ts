import type { FullConfig } from '@playwright/test';
import { existsSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { basePath, SETTINGS_FILE, type Side } from './settings.ts';

/** A file in each build that says whose it is. Two servers of the same build would compare it with itself. */
const MARKER = 'ui-checks-build.txt';

/** A build and the server that has to serve it. */
export interface Served {
  owner: 'main' | 'this branch';
  side: Side;
  port: number;
}

/**
 * Writes the marker into the build and, where that holds more than the files of the site, into the first folders below it
 * that have some: a build for Cloudflare Workers keeps them in a folder of its own.
 */
export function markBuild(build: string, owner: Served['owner']): void {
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
export default async function proveOwnBuilds({
  metadata,
}: Pick<FullConfig, 'metadata'>): Promise<void> {
  for (const served of metadata['served'] as Served[]) await proveOwnBuild(served);
}

async function proveOwnBuild({ owner, side, port }: Served): Promise<void> {
  const base = `${basePath(side.checks)}/`;
  const response = await fetch(`http://127.0.0.1:${port}${base}${MARKER}`);
  const served = response.ok ? (await response.text()).trim() : '';
  if (served === owner) return;
  if (['main', 'this branch'].includes(served))
    throw new Error(
      `The server for the build of ${owner} serves the build of ${served}: "serve" has to serve the folder in $BUILD`,
    );
  const advice =
    owner === 'main'
      ? `main has to be served from ${base}, its own base path: add --base $BASE to "serve" in ${SETTINGS_FILE}`
      : `it has to serve it from "base" in ${SETTINGS_FILE}, now ${base}, which the command gets as $BASE`;
  throw new Error(
    `The server for the build of ${owner} doesn't serve the file ${MARKER} in it, so nothing shows that it serves the folder in $BUILD: ${advice}`,
  );
}
