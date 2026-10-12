/**
 * The static-mode Worker, bundled into the build.
 *
 * `deploy-workers` runs `wrangler deploy --env <env>` from the release tag's checkout with no install, and a Worker
 * entry that imports a package cannot be bundled there: `src/locale-router.ts` imports
 * `@galanov-and-co/i18n/routing`. So every static build bundles the entry into `dist/_worker/index.js`, the release
 * archive carries it, and the staging and production environments deploy it as it is (`main` and `no_bundle` in
 * `src/config/templates/wrangler.static.template.toml.eta`). The top-level environment keeps `main` on the source for
 * `wrangler dev`.
 *
 * Two details hold the deploy to the bundle: it sits in a directory of its own, since `no_bundle` uploads every module
 * beside `main` (at `dist/_worker.js` that was every page), and `_worker/` is in `dist/.assetsignore`, without which
 * wrangler uploads the script as a public asset too.
 *
 * Every build script runs the step in both modes, and the step decides ({@link skipReason}): an SSR build makes its own
 * Worker (`bundle-input-gate.ts`). The parts tested here live in this file and the side effects in `bundle-worker.ts`,
 * for the reason `mode-artifacts.ts` gives.
 */

import { existsSync } from 'node:fs';
import path from 'node:path';

import { detectFrontendMode } from './frontend-mode.ts';

/** Where the bundle lands, relative to the frontend root; the staging and production `main`. */
export const WORKER_BUNDLE = 'dist/_worker/index.js';

/** The `.assetsignore` line that keeps the bundle out of the asset upload. */
export const WORKER_BUNDLE_IGNORE = '_worker/';

/**
 * Why this frontend has no Worker to bundle, or `undefined` when it has one.
 *
 * No `wrangler.toml`: the frontend has not chosen a mode (`pnpm mode:static` writes it), so nothing deploys it. SSR:
 * the Worker is Astro's server build, which the step must not replace.
 */
export async function skipReason(componentDir: string): Promise<string | undefined> {
  if (!existsSync(path.join(componentDir, 'wrangler.toml'))) {
    return 'no wrangler.toml, the frontend has not chosen a mode yet';
  }
  if ((await detectFrontendMode(componentDir)) === 'ssr') {
    return 'SSR mode, the Worker is the Astro server build';
  }
  return undefined;
}

/** `.assetsignore` text with the bundle's directory listed once, the existing lines kept as they are. */
export function withBundleIgnored(text: string): string {
  const lines = text.split(/\r?\n/).map((line) => line.trim());
  if (lines.includes(WORKER_BUNDLE_IGNORE) || lines.includes(`/${WORKER_BUNDLE_IGNORE}`))
    return text;
  const separator = text === '' || text.endsWith('\n') ? '' : '\n';
  return `${text}${separator}${WORKER_BUNDLE_IGNORE}\n`;
}

/** The one script a wrangler `--outdir` holds, or an error naming what it found. */
export function bundledScript(outdirFiles: readonly string[]): string {
  const scripts = outdirFiles.filter((file) => file.endsWith('.js') || file.endsWith('.mjs'));
  const [script] = scripts;
  if (scripts.length !== 1 || script === undefined) {
    throw new Error(
      `expected wrangler to write one script, found ${scripts.length}: ${JSON.stringify([...outdirFiles].sort())}`,
    );
  }
  return script;
}
