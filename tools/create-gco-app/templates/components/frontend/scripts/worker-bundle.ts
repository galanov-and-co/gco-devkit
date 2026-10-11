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
 * The build scripts run it in static mode only; an SSR build makes its own Worker (`bundle-input-gate.ts`), and
 * `scripts/switch-frontend-mode.ts` adds or takes out the step. The pure parts live here and the side effects in
 * `bundle-worker.ts`, for the reason `mode-artifacts.ts` gives.
 */

/** Where the bundle lands, relative to the frontend root; the staging and production `main`. */
export const WORKER_BUNDLE = 'dist/_worker/index.js';

/** The `.assetsignore` line that keeps the bundle out of the asset upload. */
export const WORKER_BUNDLE_IGNORE = '_worker/';

/** The script that bundles the Worker. */
export const WORKER_BUNDLE_SCRIPT = 'worker:bundle';

/** Its body. */
export const WORKER_BUNDLE_COMMAND = 'tsx scripts/bundle-worker.ts';

/** The scripts that build what a deploy uploads. */
const BUILD_SCRIPTS = ['build', 'build:staging', 'build:production'] as const;

const BUNDLE_CALL = ` && pnpm ${WORKER_BUNDLE_SCRIPT}`;

type Scripts = Record<string, string | undefined>;

/**
 * `scripts` with the Worker bundled after every build (static) or not at all (SSR).
 *
 * Both directions first take out what a previous switch added, wherever it sits in the chain (an SSR switch appends
 * its gate after it), so a second switch to the same mode changes nothing.
 */
export function withWorkerBundle(mode: 'static' | 'ssr', scripts: Readonly<Scripts>): Scripts {
  const next: Scripts = {};
  for (const [name, body] of Object.entries(scripts)) {
    if (name === WORKER_BUNDLE_SCRIPT) continue;
    const isBuild = (BUILD_SCRIPTS as readonly string[]).includes(name);
    next[name] = isBuild && body !== undefined ? body.replaceAll(BUNDLE_CALL, '') : body;
  }
  if (mode === 'ssr') return next;

  if (next['build'] === undefined) {
    throw new Error(`package.json has no "build" script to run "${WORKER_BUNDLE_SCRIPT}" from.`);
  }
  for (const name of BUILD_SCRIPTS) {
    if (next[name] !== undefined) next[name] = `${next[name]}${BUNDLE_CALL}`;
  }
  next[WORKER_BUNDLE_SCRIPT] = WORKER_BUNDLE_COMMAND;
  return next;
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
