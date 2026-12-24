/**
 * Which website mode this project is currently in, for a build-tooling script
 * that has to behave differently in each.
 *
 * `src/config/frontend-mode.ts` is a one-line re-export and has exactly ONE
 * writer — `scripts/switch-frontend-mode.ts`, which `pnpm mode:static` and
 * `pnpm mode:ssr` invoke. Reading that line back is therefore reading the mode
 * itself rather than guessing at it, and `frontend-mode.unit.test.ts` holds the
 * two halves together by asserting this parser against that writer's own output
 * — so a change to the re-export's wording fails here instead of silently
 * making every caller read `static`.
 *
 * Importing `src/config/frontend-mode.ts` instead would be the obvious move and
 * is wrong: in SSR mode it pulls in `@astrojs/cloudflare`, an adapter that only
 * exists after `pnpm mode:ssr` has installed it, so the import is a hard failure
 * in exactly one of the two modes this function exists to tell apart.
 *
 * WHY A SCRIPT CARES. Under `output: 'server'` the scaffold's pages carry no
 * `prerender` export, so `astro build` emits no HTML into `dist/` at all — a
 * build-artifact check finds an empty tree and passes for free. A gate that
 * cannot see anything must say so rather than report success.
 */

import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

/** The two modes `pnpm mode:static` / `pnpm mode:ssr` switch between. */
export type FrontendMode = 'static' | 'ssr';

/** The file that names the active mode. Component-relative. */
export const FRONTEND_MODE_FILE = 'src/config/frontend-mode.ts';

/**
 * The mode a `frontend-mode.ts` source names.
 *
 * Throws rather than defaulting: a script that silently assumed `static` on an
 * unreadable re-export would run an artifact check against an SSR build's empty
 * `dist/` and report a clean sweep.
 */
export function parseFrontendMode(source: string): FrontendMode {
  if (source.includes('./modes/static.ts')) return 'static';
  if (source.includes('./modes/ssr-workers.ts')) return 'ssr';
  throw new Error(
    `${FRONTEND_MODE_FILE} re-exports neither './modes/static.ts' nor './modes/ssr-workers.ts', ` +
      `so the website mode cannot be determined. It is written by \`pnpm mode:static\` / ` +
      `\`pnpm mode:ssr\` and is not hand-edited. Got: ${JSON.stringify(source.trim())}`,
  );
}

/** The line `pnpm mode:static` / `pnpm mode:ssr` write to {@link FRONTEND_MODE_FILE} for `mode`. */
export function buildFrontendModeContent(mode: FrontendMode): string {
  if (mode === 'static') {
    return `export { modeConfig } from './modes/static.ts';\n`;
  }
  return `export { modeConfig } from './modes/ssr-workers.ts';\n`;
}

/** The mode this component is in. */
export async function detectFrontendMode(componentDir: string): Promise<FrontendMode> {
  return parseFrontendMode(await readFile(path.join(componentDir, FRONTEND_MODE_FILE), 'utf-8'));
}

/** The config file each mode's switch writes at the website root; the other mode's is deleted. */
export const MODE_CONFIG_FILES = { static: 'wrangler.toml', ssr: 'cloudflare.config.ts' } as const;

/**
 * Whether a mode has been chosen: `pnpm mode:static` or `pnpm mode:ssr` wrote its config file. A fresh scaffold has
 * neither, and nothing deploys it.
 */
export function modeChosen(componentDir: string): boolean {
  return Object.values(MODE_CONFIG_FILES).some((file) => existsSync(path.join(componentDir, file)));
}
