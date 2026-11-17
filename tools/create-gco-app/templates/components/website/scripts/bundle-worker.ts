/**
 * `pnpm worker:bundle`: bundles the static-mode Worker into `dist/_worker/index.js` after the site build, and lists
 * `_worker/` in `dist/.assetsignore`. Why, when it does nothing, and the tested parts: `./worker-bundle.ts`.
 *
 * The bundler is wrangler's own, the one a deploy from source would have run: a dry run of the top-level environment
 * (`--env=`, whose `main` is `src/locale-router.ts`) into a scratch `--outdir` under the gitignored `.wrangler/`, from
 * which the one script is copied.
 */

import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';

import { bundledScript, skipReason, WORKER_BUNDLE, withBundleIgnored } from './worker-bundle.ts';

const OUTDIR = '.wrangler/worker-bundle';
const ASSETS_IGNORE = 'dist/.assetsignore';

async function main(): Promise<void> {
  const skip = await skipReason('.');
  if (skip !== undefined) {
    console.log(`worker:bundle: ${skip}; nothing to bundle.`);
    return;
  }
  if (!existsSync('dist')) throw new Error('dist/ is missing: run the site build first.');
  // A fresh bundle directory: the top-level dry run reads `dist/` as its assets, and an earlier bundle is no input.
  rmSync(path.dirname(WORKER_BUNDLE), { recursive: true, force: true });
  rmSync(OUTDIR, { recursive: true, force: true });

  execFileSync('pnpm', ['exec', 'wrangler', 'deploy', '--dry-run', '--env=', '--outdir', OUTDIR], {
    stdio: 'inherit',
    env: { ...process.env, WRANGLER_SEND_METRICS: 'false' },
  });

  const script = bundledScript(readdirSync(OUTDIR));
  mkdirSync(path.dirname(WORKER_BUNDLE), { recursive: true });
  copyFileSync(path.join(OUTDIR, script), WORKER_BUNDLE);

  const ignore = existsSync(ASSETS_IGNORE) ? readFileSync(ASSETS_IGNORE, 'utf8') : '';
  writeFileSync(ASSETS_IGNORE, withBundleIgnored(ignore), 'utf8');
  console.log(
    `worker:bundle: ${OUTDIR}/${script} -> ${WORKER_BUNDLE}; _worker/ listed in ${ASSETS_IGNORE}`,
  );
}

main().catch((error: unknown) => {
  console.error(`worker:bundle failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
