/**
 * `pnpm worker:bundle`: bundles the static-mode Worker into `dist/_worker/index.js` after the site build, and lists
 * `_worker/` in `dist/.assetsignore`. Why, and the pure parts: `./worker-bundle.ts`.
 *
 * The bundler is wrangler's own, the one a deploy from source would have run: a dry run of the top-level environment
 * (whose `main` is `src/locale-router.ts`) into a scratch `--outdir` under the gitignored `.wrangler/`, from which the
 * one script is copied. `CLOUDFLARE_ENV` is dropped for that run: `deploy:staging` sets it for the build, and it would
 * select the environment that deploys this bundle.
 *
 * A frontend with no `wrangler.toml` has not chosen a mode (`pnpm mode:static` writes it), so nothing deploys it and
 * there is no Worker to bundle: the step says so and succeeds.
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

import { bundledScript, WORKER_BUNDLE, withBundleIgnored } from './worker-bundle.ts';

const OUTDIR = '.wrangler/worker-bundle';
const ASSETS_IGNORE = 'dist/.assetsignore';

function main(): void {
  if (!existsSync('wrangler.toml')) {
    console.log(
      'worker:bundle: no wrangler.toml, the frontend has not chosen a mode yet; nothing to bundle.',
    );
    return;
  }
  if (!existsSync('dist')) throw new Error('dist/ is missing: run the site build first.');
  // A fresh bundle directory: the top-level dry run reads `dist/` as its assets, and an earlier bundle is no input.
  rmSync(path.dirname(WORKER_BUNDLE), { recursive: true, force: true });
  rmSync(OUTDIR, { recursive: true, force: true });

  const env = { ...process.env };
  delete env['CLOUDFLARE_ENV'];
  execFileSync('pnpm', ['exec', 'wrangler', 'deploy', '--dry-run', '--env=', '--outdir', OUTDIR], {
    stdio: 'inherit',
    env,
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

try {
  main();
} catch (error) {
  console.error(`worker:bundle failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
