import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { FRONTEND_MODE_FILE } from './frontend-mode.ts';
import { bundledScript, skipReason, withBundleIgnored } from './worker-bundle.ts';

/**
 * The re-export `pnpm mode:*` writes. A literal: `switch-frontend-mode.ts` imports `execa`, which the template tests
 * cannot load, and `frontend-mode.unit.test.ts` holds the detector to that writer.
 */
const MODE_LINE = {
  static: "export { modeConfig } from './modes/static.ts';\n",
  ssr: "export { modeConfig } from './modes/ssr-workers.ts';\n",
};

let work = '';
beforeAll(() => {
  work = mkdtempSync(path.join(os.tmpdir(), 'worker-bundle-'));
});
afterAll(() => {
  if (work) rmSync(work, { recursive: true, force: true });
});

/** A frontend root holding a `wrangler.toml` (or not) and the mode re-export the switch writes. */
function frontend(mode: 'static' | 'ssr', withWranglerToml = true): string {
  const dir = mkdtempSync(path.join(work, 'frontend-'));
  mkdirSync(path.join(dir, path.dirname(FRONTEND_MODE_FILE)), { recursive: true });
  writeFileSync(path.join(dir, FRONTEND_MODE_FILE), MODE_LINE[mode]);
  if (withWranglerToml) writeFileSync(path.join(dir, 'wrangler.toml'), 'name = "frontend"\n');
  return dir;
}

describe('skipReason', () => {
  it('bundles a static frontend', async () => {
    expect(await skipReason(frontend('static'))).toBeUndefined();
  });

  it('leaves an SSR frontend its own Worker', async () => {
    expect(await skipReason(frontend('ssr'))).toMatch(/^SSR mode/);
  });

  it('has nothing to bundle before a mode is chosen', async () => {
    expect(await skipReason(frontend('static', false))).toMatch(/^no wrangler\.toml/);
  });
});

describe('withBundleIgnored', () => {
  it('appends the bundle directory to the lines the build wrote', () => {
    expect(withBundleIgnored('**/en-XA/\n_i18n/en-XA.json\n')).toBe(
      '**/en-XA/\n_i18n/en-XA.json\n_worker/\n',
    );
  });

  it('ends an unterminated last line first', () => {
    expect(withBundleIgnored('**/en-XA/')).toBe('**/en-XA/\n_worker/\n');
  });

  it('writes the one line into an empty file', () => {
    expect(withBundleIgnored('')).toBe('_worker/\n');
  });

  it('lists it once, however it was listed', () => {
    expect(withBundleIgnored('_worker/\n')).toBe('_worker/\n');
    expect(withBundleIgnored('/_worker/\n')).toBe('/_worker/\n');
  });
});

describe('bundledScript', () => {
  it('is the one script wrangler wrote, beside its map and README', () => {
    expect(bundledScript(['README.md', 'locale-router.js', 'locale-router.js.map'])).toBe(
      'locale-router.js',
    );
  });

  it('refuses an outdir with no script or several', () => {
    expect(() => bundledScript(['README.md'])).toThrow('found 0');
    expect(() => bundledScript(['a.js', 'b.mjs'])).toThrow('found 2: ["a.js","b.mjs"]');
  });
});
