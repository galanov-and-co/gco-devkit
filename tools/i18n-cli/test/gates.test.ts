import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { pseudoLocalize } from '@galanov-and-co/i18n/build';
import { afterAll, describe, expect, it } from 'vitest';

import { BUNDLE_INPUTS_USAGE, PSEUDO_SCAN_USAGE } from '../src/cli/gates.js';
import { copyFixture, omitAllBut, read, readJson, runSync, writeJson } from './helpers.js';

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
    expect(result.stdout).toMatch(
      /^bundle-inputs: 1 inputs read from .*, 0 refused\nbundle-inputs: no src\/i18n\/catalog\.ts under .* names a workers entry: .*\nbundle-inputs: 1 script files in .*, 19 bytes, \d+ gzip \(budget 171269\)\n$/,
    );
  });

  it('says which entry the synced catalogFor module names, or that there is none, so a rule that is off is seen', () => {
    const root = copyFixture('web-mobile-worker');
    runSync(root);
    const dir = path.join(root, 'workers/api');
    const meta = path.join(scratch, 'entry-line-meta.json');
    writeFileSync(meta, JSON.stringify({ inputs: { 'src/index.ts': {} }, outputs: {} }));
    const line = (baseDir: string): string | undefined =>
      run('bundle-inputs', '--metafile', meta, '--root', root, '--base-dir', baseDir).stdout.split('\n')[1];

    expect(line(dir)).toBe(
      `bundle-inputs: src/i18n/catalog.ts under ${dir} names "@galanov-and-co/i18n/workers/lean": the FormatJS classes are refused as inputs`,
    );
    // Looked for under another directory (the product root here, as a run without --base-dir from there would).
    expect(line(root)).toBe(
      `bundle-inputs: no src/i18n/catalog.ts under ${root} names a workers entry: the FormatJS classes are not checked, and "@galanov-and-co/i18n/workers/lean" is refused as an input`,
    );
    const spec = readJson<{ i18n: { maxTier: number; omit: string[] } }>(root, '.gco.spec.json');
    spec.i18n.maxTier = 1;
    // az and hy are the tier-1 languages the product set keeps, so sync stays fast.
    spec.i18n.omit.push(...omitAllBut(1, 'az', 'hy'));
    writeJson(root, '.gco.spec.json', spec);
    runSync(root);
    expect(line(dir)).toBe(
      `bundle-inputs: src/i18n/catalog.ts under ${dir} names "@galanov-and-co/i18n/workers": "@galanov-and-co/i18n/workers/lean" is refused as an input`,
    );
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
    const spec = readJson<{ i18n: { maxTier: number; omit: string[] } }>(root, '.gco.spec.json');
    spec.i18n.maxTier = 1;
    // az and hy are the tier-1 languages the product set keeps, so sync stays fast.
    spec.i18n.omit.push(...omitAllBut(1, 'az', 'hy'));
    writeJson(root, '.gco.spec.json', spec);
    runSync(root);
    expect(read(root, 'workers/api/src/i18n/catalog.ts')).toContain("from '@galanov-and-co/i18n/workers';");
    expect(gate('full', [...own, ...classes])).toMatchObject({ status: 0, stderr: '' });

    // And there the other entry is the direct import: it would refuse those languages at runtime.
    const installed = 'node_modules/.pnpm/@galanov-and-co+i18n@3.1.0/node_modules/@galanov-and-co/i18n';
    mkdirSync(path.join(root, installed, 'dist/workers'), { recursive: true });
    writeFileSync(path.join(root, installed, 'package.json'), JSON.stringify({ name: '@galanov-and-co/i18n' }));
    writeFileSync(path.join(root, installed, 'dist/workers/lean.js'), 'export {};\n');
    const leanEntry = `../../${installed}/dist/workers/lean.js`;
    const directLean = gate('full-direct-lean', [...own, leanEntry]);
    expect(directLean.status).toBe(1);
    expect(directLean.stderr).toBe(
      `  ${leanEntry} is the entry without the FormatJS classes, and src/i18n/catalog.ts does not name it here, so a language this ` +
        'Worker ships may load format data, which that entry refuses at runtime: import catalogFor from the ' +
        'src/i18n/catalog.ts `gco-i18n sync` writes, never from "@galanov-and-co/i18n/workers/lean"\n',
    );

    // The same metafile read from the product root, where the input resolves to no file: refused by its installed
    // path, so the line that says the entry is refused is true of a run in the wrong directory too.
    const elsewhere = run('bundle-inputs', '--metafile', path.join(scratch, 'full-direct-lean-meta.json'), '--root', root, '--base-dir', root);
    expect(elsewhere.status).toBe(1);
    expect(elsewhere.stderr).toBe(directLean.stderr);
    expect(elsewhere.stdout).toContain('3 inputs read from');
    expect(elsewhere.stdout).toContain(', 1 refused\n');
    expect(elsewhere.stdout).toContain(`no src/i18n/catalog.ts under ${root} names a workers entry`);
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

  interface FormPart {
    readonly name: string;
    /** Without one the part is a plain field, as wrangler writes `metadata`. */
    readonly type?: string;
    readonly content: string | Uint8Array<ArrayBuffer>;
  }
  const MODULE = 'application/javascript+module';
  const SOURCE_MAP = 'application/source-map';
  const METADATA: FormPart = { name: 'metadata', content: '{"main_module":"index.js"}' };
  const mapOf = (source: string): string => JSON.stringify({ version: 3, sources: ['../src/index.ts'], sourcesContent: [source], mappings: 'AAAA' });

  /** A `wrangler deploy --dry-run --outfile` form, serialized as wrangler does it: a FormData through a Response. */
  async function uploadForm(name: string, parts: readonly FormPart[]): Promise<string> {
    const form = new FormData();
    for (const part of parts) {
      if (part.type === undefined) form.set(part.name, part.content as string);
      else form.set(part.name, new File([part.content], part.name, { type: part.type }));
    }
    const file = path.join(scratch, `${name}.form`);
    writeFileSync(file, Buffer.from(await new Response(form).arrayBuffer()));
    return file;
  }

  it('--upload-form reads the script parts and not a source-map part: a no_bundle Worker that uploads its map', async () => {
    // The gco-iam case: a doc comment spells a pseudo path, so the map's sourcesContent holds it and the script does not.
    const map: FormPart = { name: 'index.js.map', type: SOURCE_MAP, content: mapOf('/** Routes /en-XA/ away. */\nexport default {};\n') };
    const clean = await uploadForm('map-only', [METADATA, { name: 'index.js', type: MODULE, content: 'export default {};\n' }, map]);
    expect(run('pseudo-scan', '--upload-form', clean)).toEqual({
      status: 0,
      stdout: `pseudo-scan: upload form ${clean} (1 source maps not read): 2 parts, 45 bytes, 0 findings\npseudo-scan: 2 files, 45 bytes, 0 findings\n`,
      stderr: '',
    });
    // Control: the same path in the script's own part is a finding, and so is the sentinel in a part's bytes.
    const live: FormPart = { name: 'index.js', type: MODULE, content: 'export default { home: "/ar-XB/live" };\n' };
    const chunk: FormPart = { name: 'chunks/page.mjs', type: MODULE, content: Buffer.from(pseudoLocalize('Welcome', 'en-XA'), 'utf16le') };
    const red = run('pseudo-scan', '--upload-form', await uploadForm('script', [METADATA, live, chunk, map]));
    expect(red.status).toBe(1);
    expect(red.stdout).toMatch(/\(1 source maps not read\): 3 parts, \d+ bytes, 2 findings\n/);
    expect(red.stderr).toMatch(/^ {2}upload form .*: index\.js: path-in-text "\/ar-XB\/"\n {2}upload form .*: chunks\/page\.mjs: sentinel "UTF-16LE"\n$/);
  });

  it('--upload-form tells a source map by its content type, never by its name or by a line of its text', async () => {
    // A Text module named *.map (rules = [{ type = "Text", globs = ["**/*.map"] }]) is uploaded and served as data.
    const tiles = { name: './49d3735a-tiles.map', content: 'region /en-XA/ tiles\n' };
    const text = run('pseudo-scan', '--upload-form', await uploadForm('text-map', [METADATA, { ...tiles, type: 'text/plain' }]));
    expect(text.status).toBe(1);
    expect(text.stderr).toMatch(/: \.\/49d3735a-tiles\.map: path-in-text "\/en-XA\/"\n$/);
    // Control: the same part as a source map is not read.
    expect(run('pseudo-scan', '--upload-form', await uploadForm('typed-map', [METADATA, { ...tiles, type: SOURCE_MAP }]))).toMatchObject({ status: 0, stderr: '' });
    // A script that spells a source map's headers and a boundary of its own is still one part, read to its end.
    const decoy = 'const a = `\r\n------formdata-undici-000000000000\r\nContent-Type: application/source-map\r\n\r\n`;\r\nexport const b = "/en-XA/after";\n';
    const red = run('pseudo-scan', '--upload-form', await uploadForm('decoy', [METADATA, { name: 'index.js', type: MODULE, content: decoy }]));
    expect(red.stdout).toMatch(/\(0 source maps not read\): 2 parts, /);
    expect(red.stderr).toMatch(/: index\.js: path-in-text "\/en-XA\/"\n$/);
    // A module named for a pseudo-locale is a path finding, as a file in a scanned directory is.
    const named = run('pseudo-scan', '--upload-form', await uploadForm('named', [METADATA, { name: 'locales/en-XA.js', type: MODULE, content: 'export default {};\n' }]));
    expect(named.stderr).toMatch(/: locales\/en-XA\.js: path "en-XA\.js"\n$/);
  });

  it("--upload-form passes an SSR build's manifest naming the pseudo catalogs the same dry run ignored (PD-115)", async () => {
    const { log } = ssrDryRun('ssr-form', ['_i18n/ar-XB.json', '_i18n/en-XA.json']);
    const manifest = readFileSync(path.join(import.meta.dirname, 'fixtures/pseudo-scan/entrypoints.mjs'), 'utf8');
    const form = await uploadForm('ssr', [METADATA, { name: 'chunks/entrypoints_DONh-Mex.mjs', type: MODULE, content: manifest }]);
    expect(run('pseudo-scan', '--wrangler-log', log, '--upload-form', form)).toMatchObject({ status: 0, stderr: '' });
    // Control: without the dry run's log nothing is known to be ignored.
    const alone = run('pseudo-scan', '--upload-form', form);
    expect(alone.status).toBe(1);
    expect(alone.stderr).toMatch(/: chunks\/entrypoints_DONh-Mex\.mjs: path-in-text "ar-XB\.json"\n.*: chunks\/entrypoints_DONh-Mex\.mjs: path-in-text "en-XA\.json"\n$/);
  });

  it('--upload-form exits 2 on a file that is not a whole form, so a form it could not read never passes', async () => {
    const whole = await uploadForm('whole', [METADATA, { name: 'index.js', type: MODULE, content: 'export default {};\n' }]);
    expect(run('pseudo-scan', '--upload-form', whole).status).toBe(0);
    const cut = path.join(scratch, 'cut.form');
    writeFileSync(cut, readFileSync(whole).subarray(0, -10));
    const notForm = path.join(scratch, 'not-a.form');
    writeFileSync(notForm, 'export default {};\n');
    for (const file of [cut, notForm, path.join(scratch, 'absent.form')]) {
      const refused = run('pseudo-scan', '--upload-form', file);
      expect({ status: refused.status, stdout: refused.stdout }, file).toEqual({ status: 2, stdout: '' });
      expect(refused.stderr, file).toMatch(/^gco-i18n: pseudo scan: (cannot read the upload form .*|.* is not an upload form \(.*\); write it with `wrangler deploy --dry-run --outfile`\.)\n$/);
    }
  });

  /**
   * A Worker that declares no assets (gco-devkit#896): wrangler prints no "Read N files from the assets directory" line,
   * so the log has no upload list. `--no-assets`, which the action sets from wrangler's own reading of the config,
   * accepts a debug-level log without one; the script is read from the form.
   */
  const DEBUG_LOG = '🪵  Writing logs to "/home/runner/.config/.wrangler/logs/wrangler.log"\nTotal Upload: 0.16 KiB / gzip: 0.14 KiB\nNo bindings found.\n--dry-run: exiting now.\n';
  const INFO_LOG = 'Total Upload: 0.16 KiB / gzip: 0.14 KiB\nNo bindings found.\n--dry-run: exiting now.\n';

  it('--no-assets: a debug-level log without an assets line scans the script from the form', async () => {
    const log = path.join(scratch, 'no-assets-debug.log');
    writeFileSync(log, DEBUG_LOG);
    const clean = await uploadForm('no-assets-clean', [METADATA, { name: 'index.js', type: MODULE, content: 'export default {};\n' }]);
    expect(run('pseudo-scan', '--wrangler-log', log, '--no-assets', '--upload-form', clean)).toEqual({
      status: 0,
      stdout:
        'pseudo-scan: upload: the Worker declares no assets: 0 files\n' +
        `pseudo-scan: upload form ${clean} (0 source maps not read): 2 parts, 45 bytes, 0 findings\n` +
        'pseudo-scan: 2 files, 45 bytes, 0 findings\n',
      stderr: '',
    });
    const live = await uploadForm('no-assets-live', [METADATA, { name: 'index.js', type: MODULE, content: `export const m = "${pseudoLocalize('Welcome', 'en-XA')}";\n` }]);
    const red = run('pseudo-scan', '--wrangler-log', log, '--no-assets', '--upload-form', live);
    expect(red.status).toBe(1);
    expect(red.stderr).toMatch(/: index\.js: sentinel "UTF-8"\n$/);
    // Control: the same log without --no-assets is refused, as it was before.
    expect(run('pseudo-scan', '--wrangler-log', log, '--upload-form', clean).status).toBe(2);
  });

  it('--no-assets exits 2 on a log that is not debug-level, on a log that read assets, and without a form', async () => {
    const info = path.join(scratch, 'no-assets-info.log');
    writeFileSync(info, INFO_LOG);
    const form = await uploadForm('no-assets-form', [METADATA, { name: 'index.js', type: MODULE, content: 'export default {};\n' }]);
    const notDebug = run('pseudo-scan', '--wrangler-log', info, '--no-assets', '--upload-form', form);
    expect({ status: notDebug.status, stdout: notDebug.stdout }).toEqual({ status: 2, stdout: '' });
    expect(notDebug.stderr).toMatch(/is not a WRANGLER_LOG=debug log/);
    const assets = path.join(scratch, 'no-assets-read.log');
    writeFileSync(assets, `${DEBUG_LOG}✨ Read 1 file from the assets directory /w/public\n/a.txt\n`);
    const contradicted = run('pseudo-scan', '--wrangler-log', assets, '--no-assets', '--upload-form', form);
    expect({ status: contradicted.status, stdout: contradicted.stdout }).toEqual({ status: 2, stdout: '' });
    expect(contradicted.stderr).toMatch(/read an assets directory, but --no-assets says the Worker declares none/);
    const debug = path.join(scratch, 'no-assets-alone.log');
    writeFileSync(debug, DEBUG_LOG);
    // The script is read from the form: without one there is nothing to check.
    expect(run('pseudo-scan', '--wrangler-log', debug, '--no-assets')).toEqual({ status: 2, stdout: '', stderr: PSEUDO_SCAN_USAGE });
    // --no-assets describes a dry run's log; alone it is a usage error.
    expect(run('pseudo-scan', '--no-assets', '--upload-form', form)).toEqual({ status: 2, stdout: '', stderr: PSEUDO_SCAN_USAGE });
  });

  it('--no-assets exits 2 on a form without the script part: metadata alone, metadata and a map, a missing main module', async () => {
    const log = path.join(scratch, 'no-assets-script.log');
    writeFileSync(log, DEBUG_LOG);
    const map: FormPart = { name: 'index.js.map', type: SOURCE_MAP, content: mapOf('export default {};\n') };
    const forms = {
      'metadata alone': [METADATA],
      'metadata and a map': [METADATA, map],
      'a part that is not the main module': [METADATA, { name: 'other.js', type: MODULE, content: 'export default {};\n' }],
    };
    for (const [why, parts] of Object.entries(forms)) {
      const refused = run('pseudo-scan', '--wrangler-log', log, '--no-assets', '--upload-form', await uploadForm(`no-script-${parts.length}-${why.length}`, parts));
      expect({ status: refused.status, stdout: refused.stdout }, why).toEqual({ status: 2, stdout: '' });
      expect(refused.stderr, why).toMatch(/holds no part for the main module "index\.js"/);
    }
    // Without a main module named, any part that is neither metadata nor a map is the script.
    const unnamed = await uploadForm('no-main-module', [{ name: 'metadata', content: '{"bindings":[]}' }, { name: 'worker.js', type: MODULE, content: 'export default {};\n' }]);
    expect(run('pseudo-scan', '--wrangler-log', log, '--no-assets', '--upload-form', unnamed).status).toBe(0);
    const bare = await uploadForm('no-main-module-bare', [{ name: 'metadata', content: '{"bindings":[]}' }]);
    expect(run('pseudo-scan', '--wrangler-log', log, '--no-assets', '--upload-form', bare)).toMatchObject({ status: 2, stdout: '' });
    // --no-assets reads the script from the form alone: a --dir is no stand-in for it.
    const dir = path.join(scratch, 'no-assets-dir');
    mkdirSync(dir);
    writeFileSync(path.join(dir, 'README.md'), 'written by wrangler');
    expect(run('pseudo-scan', '--wrangler-log', log, '--no-assets', '--dir', dir)).toEqual({ status: 2, stdout: '', stderr: PSEUDO_SCAN_USAGE });
  });

  it('--no-assets finds a main module by its name as FormData writes it: non-ASCII, a quote, a percent sign, a line break', async () => {
    // FormData writes a part's name in UTF-8, each lone CR or LF made CRLF and then `"`, CR and LF escaped as %22, %0D
    // and %0A; `%` itself is never escaped, so `a"b.js` and `a%22b.js` share one written name. Metadata holds the name
    // as JSON. A finding names the part as written, never with a raw line break.
    const log = path.join(scratch, 'no-assets-names.log');
    writeFileSync(log, DEBUG_LOG);
    const cases: readonly (readonly [string, string])[] = [
      ['índex.js', 'índex.js'],
      ['src/日本/main.mjs', 'src/日本/main.mjs'],
      ['a"b.js', 'a%22b.js'],
      ['a%22b.js', 'a%22b.js'],
      ['a%0ab.js', 'a%0ab.js'],
      ['a%0Db.js', 'a%0Db.js'],
      ['line\nbreak.js', 'line%0D%0Abreak.js'],
      ['line\rbreak.js', 'line%0D%0Abreak.js'],
    ];
    for (const [index, [main, written]] of cases.entries()) {
      const metadata: FormPart = { name: 'metadata', content: JSON.stringify({ main_module: main }) };
      const clean = await uploadForm(`main-${index}-clean`, [metadata, { name: main, type: MODULE, content: 'export default {};\n' }]);
      expect(run('pseudo-scan', '--wrangler-log', log, '--no-assets', '--upload-form', clean), written).toMatchObject({ status: 0, stderr: '' });
      const live = await uploadForm(`main-${index}-live`, [metadata, { name: main, type: MODULE, content: `export const m = "${pseudoLocalize('Welcome', 'en-XA')}";\n` }]);
      const red = run('pseudo-scan', '--wrangler-log', log, '--no-assets', '--upload-form', live);
      expect(red.status, written).toBe(1);
      expect(red.stderr, written).toMatch(new RegExp(`^ {2}upload form [^\\n]*: ${written.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}: sentinel "UTF-8"\\n`, 'm'));
    }
    // A main module that is not in the form is still missing, however it is spelled.
    const metadata: FormPart = { name: 'metadata', content: JSON.stringify({ main_module: 'a%22b.js' }) };
    const other = await uploadForm('main-other', [metadata, { name: 'a"c.js', type: MODULE, content: 'export default {};\n' }]);
    expect(run('pseudo-scan', '--wrangler-log', log, '--no-assets', '--upload-form', other).stderr).toMatch(/holds no part for the main module "a%22b\.js"/);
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
