import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { pseudoLocalize } from '@galanov-and-co/i18n/build';
import { afterAll, describe, expect, it } from 'vitest';

import { BUNDLE_INPUTS_USAGE, PSEUDO_SCAN_USAGE } from '../src/cli/gates.js';
import { copyFixture, read, readJson, runSync, writeJson } from './helpers.js';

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

  it("refuses the FormatJS classes in a Worker whose synced catalogFor module names the lean entry, and names the fix", () => {
    const root = copyFixture('web-mobile-worker');
    runSync(root);
    const dir = path.join(root, 'workers/api');
    const formatJs = (name: string): string => `../../node_modules/.pnpm/@formatjs+${name}@1.0.0/node_modules/@formatjs/${name}/index.js`;
    const classes = ['intl-datetimeformat', 'intl-listformat', 'intl-numberformat', 'intl-relativetimeformat'].map(formatJs);
    const gate = (name: string, inputs: readonly string[]): ReturnType<typeof run> => {
      const meta = path.join(scratch, `${name}-meta.json`);
      writeFileSync(meta, JSON.stringify({ inputs: Object.fromEntries(inputs.map((input) => [input, {}])), outputs: {} }));
      return run('bundle-inputs', '--metafile', meta, '--root', root, '--base-dir', dir);
    };
    const own = ['src/index.ts', 'src/i18n/catalog.ts'];

    // en, fr and ru load no format data in workerd: sync named the lean entry, so a class is a direct import of ./workers.
    expect(read(root, 'workers/api/src/i18n/catalog.ts')).toContain("from '@galanov-and-co/i18n/workers/lean';");
    const direct = gate('lean-direct', [...own, ...classes]);
    expect(direct.status).toBe(1);
    expect(direct.stderr.split('\n').filter((line) => line !== '')).toEqual(
      classes.map(
        (input) =>
          `  ${input} is a FormatJS class, and no language this Worker ships loads format data: import catalogFor from the ` +
          'src/i18n/catalog.ts `gco-i18n sync` writes, never from "@galanov-and-co/i18n/workers"',
      ),
    );
    expect(gate('lean', own)).toMatchObject({ status: 0, stderr: '' });

    // A frontend's server on Workers by the same rule, from the record its build writes.
    expect(read(root, 'frontend/src/i18n/catalog.ts')).toContain("from '@galanov-and-co/i18n/workers/lean';");
    const record = path.join(scratch, 'lean-frontend-record.json');
    writeFileSync(record, JSON.stringify({ environment: 'ssr', inputs: [...own, ...classes].map((input) => path.join(root, 'frontend', input)) }));
    const server = run('bundle-inputs', '--record', record, '--root', root, '--base-dir', path.join(root, 'frontend'));
    expect(server.status).toBe(1);
    expect(server.stderr.match(/ is a FormatJS class, and no language this Worker ships loads format data: /g)).toHaveLength(classes.length);

    // Tier 1 ships languages that do: sync names ./workers, and the classes belong in the script.
    const spec = readJson<{ i18n: { maxTier: number } }>(root, '.gco.spec.json');
    spec.i18n.maxTier = 1;
    writeJson(root, '.gco.spec.json', spec);
    runSync(root);
    expect(read(root, 'workers/api/src/i18n/catalog.ts')).toContain("from '@galanov-and-co/i18n/workers';");
    expect(gate('full', [...own, ...classes])).toMatchObject({ status: 0, stderr: '' });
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

  /**
   * An Astro SSR frontend's production dry run (decisions.md PD-115): the upload holds the real catalogs, `.assetsignore`
   * keeps the pseudo ones back, and the outdir's entrypoint chunk carries the server manifest, which names every
   * `public/` file. `ignore` is what the log reports ignored.
   */
  function ssrDryRun(name: string, ignore: readonly string[]): { log: string; out: string } {
    const assets = path.join(scratch, name, 'client');
    const out = path.join(scratch, name, 'outdir');
    const files = ['.assetsignore', '_headers', '_i18n/en.json', '_i18n/en-XA.json', '_i18n/ar-XB.json'];
    mkdirSync(path.join(assets, '_i18n'), { recursive: true });
    mkdirSync(path.join(out, 'chunks'), { recursive: true });
    for (const file of files) writeFileSync(path.join(assets, file), '{}');
    copyFileSync(path.join(import.meta.dirname, 'fixtures/pseudo-scan/entrypoints.mjs'), path.join(out, 'chunks/entrypoints_DONh-Mex.mjs'));
    const log = path.join(scratch, name, 'wrangler.log');
    const listing = ['/.assetsignore', '/_headers', '/_i18n', ...files.slice(2).map((file) => `/${file}`)];
    writeFileSync(
      log,
      [
        `✨ Read ${listing.length} files from the assets directory ${assets}`,
        ...listing,
        ...['.assetsignore', '_headers', ...ignore].map((file) => `Ignoring asset: ${file}`),
        'Total Upload: 1 KiB / gzip: 1 KiB',
        '',
      ].join('\n'),
    );
    return { log, out };
  }

  it("passes an SSR build's manifest naming the pseudo catalogs the same dry run ignored (PD-115)", () => {
    const { log, out } = ssrDryRun('ssr', ['_i18n/ar-XB.json', '_i18n/en-XA.json']);
    const green = run('pseudo-scan', '--wrangler-log', log, '--dir', out);
    expect(green).toMatchObject({ status: 0, stderr: '' });
    expect(green.stdout).toMatch(/\(4 ignored\): 1 files, 2 bytes, 0 findings\n.*outdir: 1 files, \d+ bytes, 0 findings\n/);
    // Without the dry run's log nothing is known to be ignored, so the manifest's names stay findings.
    const alone = run('pseudo-scan', '--dir', out);
    expect(alone.status).toBe(1);
    expect(alone.stderr).toBe(
      `  ${out}: chunks/entrypoints_DONh-Mex.mjs: path-in-text "ar-XB.json"\n  ${out}: chunks/entrypoints_DONh-Mex.mjs: path-in-text "en-XA.json"\n`,
    );
  });

  it('refuses a manifest naming a pseudo catalog that was uploaded, and the upload itself', () => {
    const { log, out } = ssrDryRun('ssr-uploaded', ['_i18n/ar-XB.json']);
    const red = run('pseudo-scan', '--wrangler-log', log, '--dir', out);
    expect(red.status).toBe(1);
    expect(red.stderr).toMatch(/: _i18n\/en-XA\.json: path "en-XA\.json"\n/);
    expect(red.stderr).toMatch(/outdir: chunks\/entrypoints_DONh-Mex\.mjs: path-in-text "en-XA\.json"\n$/);
    expect(red.stderr).not.toContain('ar-XB');
  });

  it('keeps a link without its trailing slash to a pseudo page, at the root and under a base', () => {
    // The listing and the "Ignoring asset:" lines in the order wrangler 4.124.0 prints them for pages kept back by
    // `**/en-XA/`: it logs each page's folder below the pseudo one (`en-XA/about`) as ignored too.
    const assets = path.join(scratch, 'pages', 'client');
    const out = path.join(scratch, 'pages', 'outdir');
    const pages = ['en-XA/index.html', 'en-XA/about/index.html', 'main/en-XA/index.html', 'main/en-XA/about/index.html'];
    for (const file of ['.assetsignore', 'index.html', ...pages]) {
      mkdirSync(path.dirname(path.join(assets, file)), { recursive: true });
      writeFileSync(path.join(assets, file), 'x');
    }
    const listing = ['/.assetsignore', '/en-XA', '/index.html', '/main', '/main/en-XA', '/main/en-XA/about', '/main/en-XA/index.html'];
    listing.push('/main/en-XA/about/index.html', '/en-XA/about', '/en-XA/index.html', '/en-XA/about/index.html');
    const ignored = ['.assetsignore', 'main/en-XA/about', 'main/en-XA/index.html', 'main/en-XA/about/index.html'];
    ignored.push('en-XA/about', 'en-XA/index.html', 'en-XA/about/index.html');
    const log = path.join(scratch, 'pages', 'wrangler.log');
    writeFileSync(
      log,
      [`✨ Read ${listing.length} files from the assets directory ${assets}`, ...listing, ...ignored.map((f) => `Ignoring asset: ${f}`), ''].join('\n'),
    );
    mkdirSync(out);
    writeFileSync(path.join(out, 'manifest.mjs'), `export const assets = ${JSON.stringify(pages.map((page) => `/${page}`))};\n`);
    writeFileSync(path.join(out, 'link-root.mjs'), 'export const about = "/en-XA/about";\n');
    writeFileSync(path.join(out, 'link-based.mjs'), 'export const about = "/main/en-XA/about";\n');
    const red = run('pseudo-scan', '--wrangler-log', log, '--dir', out);
    expect(red.status).toBe(1);
    expect(red.stdout).toContain(`upload from ${assets} (5 ignored): 1 files, 1 bytes, 0 findings\n`);
    expect(red.stderr).toBe(`  ${out}: link-based.mjs: path-in-text "/en-XA/"\n  ${out}: link-root.mjs: path-in-text "/en-XA/"\n`);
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
