import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { pseudoLocalize } from '@galanov-and-co/i18n/build';
import { afterAll, describe, expect, it } from 'vitest';

import { BUNDLE_INPUTS_USAGE, PSEUDO_SCAN_USAGE } from '../src/cli/gates.js';

const CLI = path.join(import.meta.dirname, '..', 'dist', 'cli.js');
const run = (...args: string[]): { status: number | null; stdout: string; stderr: string } => {
  const result = spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
};

const scratch = realpathSync(mkdtempSync(path.join(tmpdir(), 'i18n-gates-cli-')));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** A product with one Worker, its esbuild metafile and a dry-run outdir holding a script of `script`. */
function worker(name: string, inputs: readonly string[], script = 'export default {};\n'): { root: string; meta: string; out: string } {
  const root = path.join(scratch, name);
  const dir = path.join(root, 'edge/workers/api');
  const out = path.join(scratch, `${name}-out`);
  mkdirSync(dir, { recursive: true });
  mkdirSync(out);
  const meta = path.join(scratch, `${name}-meta.json`);
  writeFileSync(meta, JSON.stringify({ inputs: Object.fromEntries(inputs.map((input) => [input, {}])), outputs: {} }));
  writeFileSync(path.join(out, 'index.js'), script);
  writeFileSync(path.join(out, 'README.md'), 'written by wrangler');
  return { root, meta, out };
}

describe('gco-i18n bundle-inputs', () => {
  it('exits 0 on clean inputs within the default Worker budget', () => {
    const { root, meta, out } = worker('clean', ['src/index.ts']);
    const result = run('bundle-inputs', '--metafile', meta, '--root', root, '--base-dir', path.join(root, 'edge/workers/api'), '--outdir', out);
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(/^bundle-inputs: 1 inputs read from .*, 0 refused\nbundle-inputs: 1 script files in .*, 19 bytes, \d+ gzip \(budget 171269\)\n$/);
  });

  it('exits 1 naming a catalog import, and a script over --max-gzip', () => {
    const { root, meta, out } = worker('catalog', ['src/index.ts', '../../../i18n/fr.json']);
    const base = ['--metafile', meta, '--root', root, '--base-dir', path.join(root, 'edge/workers/api')];
    const refused = run('bundle-inputs', ...base);
    expect(refused.status).toBe(1);
    expect(refused.stderr).toMatch(/^ {2}\.\.\/\.\.\/\.\.\/i18n\/fr\.json is under the product's i18n\//);
    const over = run('bundle-inputs', '--metafile', meta, '--root', path.join(scratch, 'elsewhere'), '--outdir', out, '--max-gzip', '1');
    expect(over.status).toBe(1);
    expect(over.stderr).toMatch(/the script is \d+ bytes gzip, over its budget of 1\n$/);
  });

  it('exits 2 when it cannot check: usage, or a record that is not there', () => {
    expect(run('bundle-inputs')).toEqual({ status: 2, stdout: '', stderr: BUNDLE_INPUTS_USAGE });
    expect(run('bundle-inputs', '--metafile', 'a', '--record', 'b')).toMatchObject({ status: 2, stderr: BUNDLE_INPUTS_USAGE });
    expect(run('bundle-inputs', '--metafile', 'a', '--max-gzip', '10')).toMatchObject({ status: 2, stderr: BUNDLE_INPUTS_USAGE });
    expect(run('bundle-inputs', '--metafile', 'a', '--outdir', 'o', '--max-gzip', '0')).toMatchObject({ status: 2, stderr: BUNDLE_INPUTS_USAGE });
    const missing = run('bundle-inputs', '--record', path.join(scratch, 'absent.json'));
    expect(missing.status).toBe(2);
    expect(missing.stderr).toMatch(/^gco-i18n: .*cannot read the bundle-inputs record/);
  });
});

describe('gco-i18n pseudo-scan', () => {
  it('exits 0 over clean files, 1 naming a sentinel or a pseudo path', () => {
    const dir = path.join(scratch, 'export');
    mkdirSync(path.join(dir, '_expo'), { recursive: true });
    writeFileSync(path.join(dir, '_expo/a.js'), 'export const m = "Bienvenue";');
    expect(run('pseudo-scan', '--dir', dir)).toEqual({
      status: 0,
      stdout: `pseudo-scan: ${dir}: 1 files, 29 bytes, 0 findings\npseudo-scan: 1 files, 29 bytes, 0 findings\n`,
      stderr: '',
    });
    writeFileSync(path.join(dir, '_expo/b.hbc'), Buffer.from(pseudoLocalize('Welcome', 'en-XA'), 'utf16le'));
    mkdirSync(path.join(dir, 'ar-XB'));
    writeFileSync(path.join(dir, 'ar-XB/index.html'), '<p></p>');
    const red = run('pseudo-scan', '--dir', dir);
    expect(red.status).toBe(1);
    expect(red.stderr).toBe(`  ${dir}: _expo/b.hbc: sentinel "UTF-16LE"\n  ${dir}: ar-XB/index.html: path "ar-XB"\n`);
  });

  it('exits 2 when it cannot check: no source, an empty directory, a log without the upload list', () => {
    expect(run('pseudo-scan')).toEqual({ status: 2, stdout: '', stderr: PSEUDO_SCAN_USAGE });
    const empty = path.join(scratch, 'empty');
    mkdirSync(empty);
    expect(run('pseudo-scan', '--dir', empty)).toMatchObject({ status: 2, stderr: 'pseudo-scan: nothing to scan, so nothing was checked\n' });
    const log = path.join(scratch, 'info.log');
    writeFileSync(log, 'Total Upload: 1 KiB / gzip: 1 KiB\n');
    const noList = run('pseudo-scan', '--wrangler-log', log);
    expect(noList.status).toBe(2);
    expect(noList.stderr).toMatch(/WRANGLER_LOG=debug/);
  });
});
