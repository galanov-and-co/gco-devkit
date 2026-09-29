/**
 * The Worker's script carries the FormatJS classes and never their locale data (D13, option B; phase-7-cldr-data.md
 * Q2): a Worker serving `t` through `catalogFor`, built by `wrangler deploy --dry-run --metafile`, whose bundle
 * inputs are read from the metafile. The data is read through `ASSETS` at run time instead.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, describe, expect, it } from 'vitest';
import { WALK_TIMEOUT_MS } from '../timeouts.ts';

const PACKAGE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const out = mkdtempSync(path.join(tmpdir(), 'i18n-bundle-'));
afterAll(() => rmSync(out, { recursive: true, force: true }));

describe('the fixture Worker’s bundle', () => {
  it('holds the four FormatJS classes and no FormatJS locale data', () => {
    const metafile = path.join(out, 'meta.json');
    execFileSync(
      path.join(PACKAGE, 'node_modules', '.bin', 'wrangler'),
      ['deploy', '--dry-run', '--config', 'test/workers/bundle/wrangler.jsonc', '--outdir', path.join(out, 'dist'), '--metafile', metafile],
      { cwd: PACKAGE, stdio: 'pipe', env: { ...process.env, WRANGLER_SEND_METRICS: 'false' } },
    );
    const inputs = Object.keys((JSON.parse(readFileSync(metafile, 'utf8')) as { inputs: object }).inputs);
    // Not vacuous: the metafile lists the Worker's own sources and every class catalogFor registers data with.
    expect(inputs).toContain('../../../src/workers/catalog-for.ts');
    for (const pkg of ['intl-numberformat', 'intl-datetimeformat', 'intl-relativetimeformat', 'intl-listformat']) {
      expect(inputs.some((input) => input.endsWith(`/@formatjs/${pkg}/index.js`)), pkg).toBe(true);
    }
    expect(inputs.filter((input) => /\/locale-data\//.test(input))).toEqual([]);
  }, WALK_TIMEOUT_MS);
});
