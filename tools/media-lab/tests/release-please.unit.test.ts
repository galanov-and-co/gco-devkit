import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * `tools/media-lab` is `private: true`. `pnpm publish` refuses a private
 * manifest with `EPRIVATE`, so registering it with release-please would turn the
 * release workflow red on `main` at every version bump. Absence is the design,
 * and absence is invisible unless something asserts it.
 */
const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..', '..');
const PACKAGE_PATH = 'tools/media-lab';

const files = [
  path.join(REPO_ROOT, '.github', 'release-please-config.json'),
  path.join(REPO_ROOT, '.release-please-manifest.json'),
];

describe('release-please registration', () => {
  it.each(files)('%s exists and registers other packages', (file) => {
    const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'));
    expect(parsed).toBeTypeOf('object');
    // Guards the assertions below against a file that has become unreadable or
    // empty, which would otherwise pass vacuously.
    expect(registeredPaths(parsed).length).toBeGreaterThan(0);
  });

  it.each(files)('%s does not register tools/media-lab', (file) => {
    const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'));
    expect(registeredPaths(parsed)).not.toContain(PACKAGE_PATH);
    expect(readFileSync(file, 'utf8')).not.toContain('media-lab');
  });
});

function registeredPaths(parsed: unknown): string[] {
  if (typeof parsed !== 'object' || parsed === null) return [];
  const record = parsed as Record<string, unknown>;
  const packages = record['packages'];
  // release-please-config.json nests the entries under `packages`; the manifest
  // is a flat path → version map.
  const entries = typeof packages === 'object' && packages !== null ? packages : record;
  return Object.keys(entries as Record<string, unknown>).filter((key) => !key.startsWith('$'));
}
