// The Worker's build: `gco-i18n sync` writes the locale modules and builds the catalogs and format data into
// `public/_i18n/`, a wrangler dry run bundles the script into `dist/`, and the bundle-input gate refuses a script
// built from a catalog or FormatJS locale data, which the Worker reads through ASSETS. `public/` is then copied to
// `dist/assets/`, the directory the staging and production environments serve: a release ships `dist/` alone.
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

// The script's gzip budget: the template Worker measured + 20% (233,597 B gzip on 2026-10-02). Raise it with the
// measurement that justifies it.
const MAX_GZIP = 280316;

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

function build() {
  const root = productRoot();
  const synced = run('pnpm', ['exec', 'gco-i18n', 'sync', '--root', root]);
  if (synced !== 0) return synced;
  // A fresh dist/: wrangler keeps an earlier run's files there, and the gate would read the copied catalogs as script.
  rmSync('dist', { recursive: true, force: true });
  const scratch = mkdtempSync(join(tmpdir(), 'worker-build-'));
  try {
    const metafile = join(scratch, 'meta.json');
    // The top-level environment: staging and production deploy this bundle (`no_bundle`, `main = dist/index.js`).
    const bundled = run('pnpm', [
      'exec',
      'wrangler',
      'deploy',
      '--dry-run',
      '--env=',
      '--outdir',
      'dist',
      `--metafile=${metafile}`,
    ]);
    if (bundled !== 0) return bundled;
    const gated = run('pnpm', [
      'exec',
      'gco-i18n',
      'bundle-inputs',
      '--root',
      root,
      '--metafile',
      metafile,
      '--outdir',
      'dist',
      '--max-gzip',
      String(MAX_GZIP),
    ]);
    if (gated !== 0) return gated;
    cpSync('public', 'dist/assets', { recursive: true });
    return 0;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

process.exitCode = build();
