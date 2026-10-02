// The Worker's build, in three steps `build` in package.json runs in order, so the bundle-input gate is in the
// script `gco-doctor` reads:
//   1. `node ./scripts/build.js bundle`: `gco-i18n sync` writes the locale modules and builds the catalogs and format
//      data into `public/_i18n/`, and a wrangler dry run bundles the script into `dist/`, writing its metafile to
//      `.wrangler/build/meta.json`.
//   2. `pnpm run i18n:bundle-inputs`: the bundle-input gate refuses a script built from a catalog or FormatJS locale
//      data, which the Worker reads through ASSETS, and one over the gzip budget. The budget is the template Worker
//      measured + 20% (233,597 B gzip on 2026-10-02); raise it with the measurement that justifies it.
//   3. `node ./scripts/build.js assets`: `public/` is copied to `dist/assets/`, the directory the staging and
//      production environments serve. It runs after the gate, which would read the copied catalogs as script. A
//      release ships `dist/` alone.
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';

/** Where the dry run writes its metafile and `i18n:bundle-inputs` reads it. */
const METAFILE = '.wrangler/build/meta.json';

/** The product root: the nearest directory up from here holding `.gco.spec.json`. */
function productRoot() {
  for (let dir = process.cwd(); ; dir = dirname(dir)) {
    if (existsSync(join(dir, '.gco.spec.json'))) return dir;
    if (dirname(dir) === dir)
      throw new Error('No .gco.spec.json above the Worker: run the build inside the product.');
  }
}

/** Runs one step; a failure names the step and ends the build with its exit code. */
function run(command, args) {
  try {
    execFileSync(command, args, { stdio: 'inherit' });
    return 0;
  } catch (error) {
    console.error(`Worker build failed at: ${command} ${args.join(' ')}`);
    return typeof error.status === 'number' && error.status !== 0 ? error.status : 1;
  }
}

function bundle() {
  const root = productRoot();
  const synced = run('pnpm', ['exec', 'gco-i18n', 'sync', '--root', root]);
  if (synced !== 0) return synced;
  // A fresh dist/: wrangler keeps an earlier run's files there, and the gate would read the copied catalogs as script.
  rmSync('dist', { recursive: true, force: true });
  rmSync(METAFILE, { force: true });
  mkdirSync(dirname(METAFILE), { recursive: true });
  // The top-level environment: staging and production deploy this bundle (`no_bundle`, `main = dist/index.js`).
  return run('pnpm', [
    'exec',
    'wrangler',
    'deploy',
    '--dry-run',
    '--env=',
    '--outdir',
    'dist',
    `--metafile=${METAFILE}`,
  ]);
}

function assets() {
  cpSync('public', 'dist/assets', { recursive: true });
  return 0;
}

const STEPS = { bundle, assets };
const step = STEPS[process.argv[2]];
if (step === undefined) {
  console.error(
    'usage: node ./scripts/build.js (bundle | assets); `pnpm build` runs both, with the gate between',
  );
  process.exitCode = 2;
} else {
  process.exitCode = step();
}
