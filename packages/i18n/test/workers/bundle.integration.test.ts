/**
 * What a Worker's script carries of FormatJS, read from the metafile `wrangler deploy --dry-run --metafile` writes
 * for a Worker serving `t` through `catalogFor` from `./workers`: the four FormatJS classes and never their locale
 * data, which is read through `ASSETS` at run time (D13, option B; phase-7-cldr-data.md Q2).
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';

import { formatDataSets } from '../../src/registry/format-data-sets.js';
import { WALK_TIMEOUT_MS } from '../timeouts.ts';
import { LOCALES as FULL_LOCALES } from './bundle/worker.ts';

const PACKAGE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const out = mkdtempSync(path.join(tmpdir(), 'i18n-bundle-'));
afterAll(() => rmSync(out, { recursive: true, force: true }));

const CLASSES = ['intl-numberformat', 'intl-datetimeformat', 'intl-relativetimeformat', 'intl-listformat'];
const loadsFormatData = (tag: string): boolean => formatDataSets(tag, 'workerd').length > 0;

/** The inputs of the Worker `config` names, as esbuild recorded them. */
function inputsOf(config: string): string[] {
  const metafile = path.join(out, `${config}.meta.json`);
  execFileSync(
    path.join(PACKAGE, 'node_modules', '.bin', 'wrangler'),
    ['deploy', '--dry-run', '--config', `test/workers/bundle/${config}`, '--outdir', path.join(out, config), '--metafile', metafile],
    { cwd: PACKAGE, stdio: 'pipe', env: { ...process.env, WRANGLER_SEND_METRICS: 'false' } },
  );
  return Object.keys((JSON.parse(readFileSync(metafile, 'utf8')) as { inputs: object }).inputs);
}

describe('the fixture Worker’s bundle', () => {
  it('holds the four FormatJS classes and no FormatJS locale data, for a set with a language that loads format data', () => {
    expect(FULL_LOCALES.filter(loadsFormatData)).toEqual(['ne']);
    const inputs = inputsOf('wrangler.jsonc');
    // Not vacuous: the metafile lists the Worker's own sources and every class catalogFor registers data with.
    expect(inputs).toContain('../../../src/workers/catalog-for.ts');
    for (const pkg of CLASSES) {
      expect(inputs.some((input) => input.endsWith(`/@formatjs/${pkg}/index.js`)), pkg).toBe(true);
    }
    expect(inputs.filter((input) => input.includes('/locale-data/'))).toEqual([]);
  }, WALK_TIMEOUT_MS);
});
