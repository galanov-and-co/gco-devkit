import { execSync } from 'node:child_process';
import { statSync } from 'node:fs';
import { join } from 'node:path';

// Increase if adding large runtime dependencies like better-auth (~2MB).
// 1536: `@galanov-and-co/i18n/workers` carries the FormatJS classes that format a language's loaded data, which took
// the scaffolded worker from 877 KB to 1224 KB (221.31 KiB compressed) on 2026-09-29, past the earlier 1024.
const MAX_BUNDLE_SIZE_KB = 1536;

try {
  execSync('npx wrangler deploy --dry-run --outdir dist', { stdio: 'pipe' });
} catch {
  console.error('Failed to build worker bundle');
  process.exit(1);
}

const bundlePath = join('dist', 'index.js');
const stats = statSync(bundlePath);
const sizeKB = Math.round(stats.size / 1024);

console.log(`Worker bundle size: ${sizeKB}KB (limit: ${MAX_BUNDLE_SIZE_KB}KB)`);

if (sizeKB > MAX_BUNDLE_SIZE_KB) {
  console.error(`Bundle size ${sizeKB}KB exceeds threshold of ${MAX_BUNDLE_SIZE_KB}KB`);
  process.exit(1);
}

console.log('Bundle size check passed');
