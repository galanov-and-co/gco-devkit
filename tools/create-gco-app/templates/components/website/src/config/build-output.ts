import { readFileSync } from 'node:fs';
import path from 'node:path';

/** Where an SSR build writes its Build Output; component-relative. */
export const BUILD_OUTPUT = path.join('.cloudflare', 'output', 'v1');

/** The Worker's assets in it. */
export const SSR_ASSETS = path.join(BUILD_OUTPUT, 'workers', 'default', 'assets');

/** The `--mode` the SSR build under `root` was made in, or `undefined` when it recorded none. */
export function buildOutputMode(root: string): string | undefined {
  const config = JSON.parse(readFileSync(path.join(root, BUILD_OUTPUT, 'config.json'), 'utf8')) as {
    buildContext?: { mode?: string };
  };
  return config.buildContext?.mode;
}
