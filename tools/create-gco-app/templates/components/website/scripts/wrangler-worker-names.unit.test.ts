// @vitest-environment node
//
// wrangler bundles esbuild, which refuses jsdom's TextEncoder at import; the
// switch runs it under plain Node, and so does this test.

import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  CANARY_NAMES,
  checkReaderCanary,
  compareWorkerNames,
  ConfigRejectedError,
  installedRuntimeCompatibilityDate,
  loadWorkerNameReader,
  readWorkerNames,
  ReaderUnavailableError,
  type WorkerNameReader,
} from './wrangler-worker-names.ts';

const WEBSITE_ROOT = path.resolve(import.meta.dirname, '..');

const HEAD = 'main = "x.ts"\ncompatibility_date = "2026-01-01"\n';
const TEMPLATE_SHAPE =
  `name = "top"\n${HEAD}` +
  '[env.staging]\nname = "top-staging"\n' +
  '[env.production]\nname = "top"\n';
const THREE_TARGETS = {
  topLevel: 'top',
  env: { staging: 'top-staging', production: 'top' },
};

let reader: WorkerNameReader;
let root: string;

// Importing wrangler takes 1–2 s alone and passed vitest's 10 s hook default
// under a loaded parallel run; the budget is for the import, not the reads.
beforeAll(async () => {
  reader = await loadWorkerNameReader(WEBSITE_ROOT);
}, 60_000);

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'wrangler-worker-names-'));
});

afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(root, { recursive: true, force: true });
});

async function write(text: string, dir = 'case'): Promise<string> {
  const file = path.join(root, dir, 'wrangler.toml');
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, text, 'utf8');
  return file;
}

/** The website's wrangler, imported directly: an oracle independent of the reader. */
async function wranglerItself(): Promise<{
  unstable_readConfig: (args: { config: string }) => unknown;
}> {
  return (await import(
    pathToFileURL(createRequire(path.join(WEBSITE_ROOT, 'package.json')).resolve('wrangler')).href
  )) as { unstable_readConfig: (args: { config: string }) => unknown };
}

/** A website root whose `node_modules/wrangler` is `index.mjs` with this source. */
async function fakeWrangler(dir: string, source: string): Promise<void> {
  const pkg = path.join(root, dir, 'node_modules', 'wrangler');
  await fs.mkdir(pkg, { recursive: true });
  await fs.writeFile(path.join(root, dir, 'package.json'), '{"name":"x"}\n', 'utf8');
  await fs.writeFile(
    path.join(pkg, 'package.json'),
    '{"name":"wrangler","version":"0.0.0-fake","exports":"./index.mjs"}\n',
    'utf8',
  );
  await fs.writeFile(path.join(pkg, 'index.mjs'), source, 'utf8');
}

/** The first `node_modules/.pnpm/node_modules` walking up that holds a wrangler. */
function hoistedModulesWithWrangler(from: string): string | undefined {
  for (let dir = from; ; dir = path.dirname(dir)) {
    const hoisted = path.join(dir, 'node_modules', '.pnpm', 'node_modules');
    if (existsSync(path.join(hoisted, 'wrangler', 'package.json'))) return hoisted;
    if (dir === path.dirname(dir)) return undefined;
  }
}

const MODULE_URL = pathToFileURL(path.join(import.meta.dirname, 'wrangler-worker-names.ts')).href;

/** Run by (l) in a child: resolve wrangler from an empty root both ways. */
const L_CHILD = `
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const root = process.env.L_ROOT;
fs.mkdirSync(root, { recursive: true });
fs.writeFileSync(path.join(root, 'package.json'), '{"name":"x"}');
let nodeResolves = false;
try {
  createRequire(path.join(root, 'package.json')).resolve('wrangler');
  nodeResolves = true;
} catch {}
const { loadWorkerNameReader } = await import(process.env.L_MODULE);
let rejection = null;
try {
  await loadWorkerNameReader(root);
} catch (error) {
  rejection = { name: error.name, message: error.message };
}
process.stdout.write(JSON.stringify({ nodeResolves, rejection }));
`;

function rejection(run: () => unknown): ConfigRejectedError {
  try {
    run();
  } catch (error) {
    if (error instanceof ConfigRejectedError) return error;
    throw error;
  }
  throw new Error('expected a ConfigRejectedError, got none');
}

describe('readWorkerNames against the installed wrangler', () => {
  it('(a) reads the template shape', async () => {
    expect(readWorkerNames(reader, await write(TEMPLATE_SHAPE), 'wrangler.toml')).toEqual(
      THREE_TARGETS,
    );
  });

  it('(b) never grades [[…]] array tables as Worker names', async () => {
    const text =
      TEMPLATE_SHAPE +
      '[[durable_objects.bindings]]\nname = "A"\nclass_name = "A"\n' +
      '[[durable_objects.bindings]]\nname = "B"\nclass_name = "B"\n' +
      '[[workflows]]\nname = "wf"\nbinding = "WF"\nclass_name = "WF"\n';
    expect(readWorkerNames(reader, await write(text), 'wrangler.toml')).toEqual(THREE_TARGETS);
  });

  it('(c) reads an env name written as a dotted key at the top level', async () => {
    const text = `name = "top"\nenv.staging.name = "dotted"\n${HEAD}`;
    expect(readWorkerNames(reader, await write(text), 'wrangler.toml')).toEqual({
      topLevel: 'top',
      env: { staging: 'dotted' },
    });
  });

  it('(d) reads quoted table and key names', async () => {
    const text = `name = "top"\n${HEAD}["env"."staging"]\n"name" = "q"\n`;
    expect(readWorkerNames(reader, await write(text), 'wrangler.toml')).toEqual({
      topLevel: 'top',
      env: { staging: 'q' },
    });
  });

  it('(e) ignores a decoy [env.*] block inside a multi-line string', async () => {
    const text =
      `name = "top"\n${HEAD}` +
      '[vars]\nNOTE = """\n[env.decoy]\nname = "decoy"\n"""\n' +
      '[env.staging]\nname = "real"\n';
    expect(readWorkerNames(reader, await write(text), 'wrangler.toml')).toEqual({
      topLevel: 'top',
      env: { staging: 'real' },
    });
  });

  it("(f) gives an env without a name wrangler's own <top>-<env> default", async () => {
    const text = `name = "top"\n${HEAD}[env.staging]\n`;
    expect(readWorkerNames(reader, await write(text), 'wrangler.toml')).toEqual({
      topLevel: 'top',
      env: { staging: 'top-staging' },
    });
  });

  it("(g) rejects invalid TOML with wrangler's whole message", async () => {
    const file = await write('name = "a\n');
    // wrangler's TOML wording differs between releases (4.132 and 4.137 word
    // this one differently), so the expected text is wrangler's own for the
    // same file. It carries no path, so no masking applies.
    let wranglerMessage: unknown;
    try {
      (await wranglerItself()).unstable_readConfig({ config: file });
    } catch (error) {
      wranglerMessage = (error as Error).message;
    }
    expect(typeof wranglerMessage, 'wrangler itself rejects the file').toBe('string');
    expect(rejection(() => readWorkerNames(reader, file, 'wrangler.toml')).message).toBe(
      wranglerMessage,
    );
  });

  it('(h) reads an env only from a file that declares it', async () => {
    const withPreview = await write(
      `${TEMPLATE_SHAPE}[env.preview]\nname = "acme-preview"\n`,
      'with',
    );
    const without = await write(TEMPLATE_SHAPE, 'without');
    expect(readWorkerNames(reader, withPreview, 'wrangler.toml')).toEqual({
      topLevel: 'top',
      env: { staging: 'top-staging', production: 'top', preview: 'acme-preview' },
    });
    expect(readWorkerNames(reader, without, 'wrangler.toml')).toEqual(THREE_TARGETS);
  });

  it('(i) rejects a validation failure with both lines, the path masked by the label', async () => {
    const file = await write(`name = 5\n${HEAD}`);
    expect(
      rejection(() => readWorkerNames(reader, file, 'src/config/templates/x.toml (rendered)'))
        .message,
    ).toBe(
      'Processing src/config/templates/x.toml (rendered) configuration:\n' +
        '  - Expected "name" to be of type string, alphanumeric and lowercase with dashes only but got 5.',
    );
  });

  it('(j) reads a file carrying an unexpected field without writing to stderr', async () => {
    const file = await write(
      TEMPLATE_SHAPE.replace('[env.staging]', 'bogus_field = 1\n[env.staging]'),
    );
    const written: string[] = [];
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array) => {
      written.push(String(chunk));
      return true;
    });
    vi.spyOn(console, 'warn').mockImplementation((...args: unknown[]) => {
      written.push(args.join(' '));
    });
    vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      written.push(args.join(' '));
    });

    // Positive control: without hideWarnings wrangler does warn on this file,
    // so an empty capture below is the reader suppressing it, not a deaf spy.
    (await wranglerItself()).unstable_readConfig({ config: file });
    expect(written.join('')).toContain('Unexpected fields found in top-level field: "bogus_field"');
    written.length = 0;

    expect(readWorkerNames(reader, file, 'wrangler.toml')).toEqual(THREE_TARGETS);
    expect(written).toEqual([]);
  });
});

describe('the canary and compareWorkerNames', () => {
  it('(k) the installed wrangler answers the canary', async () => {
    expect(await checkReaderCanary(reader, path.join(root, 'canary'))).toBeUndefined();
    expect(CANARY_NAMES).toEqual({
      topLevel: 'gco-canary',
      env: { staging: 'gco-canary-staging', production: 'gco-canary-production' },
    });
  });

  const fake = (
    name: WorkerNameReader['name'],
    envKeys: WorkerNameReader['envKeys'] = reader.envKeys,
  ): WorkerNameReader => ({ version: '9.9.9', envKeys, name });

  async function compare(r: WorkerNameReader, current = TEMPLATE_SHAPE) {
    return compareWorkerNames({
      reader: r,
      nextText: TEMPLATE_SHAPE,
      nextLabel: 'src/config/templates/wrangler.template.toml (rendered)',
      currentPath: await write(current, 'current'),
      tmpDir: path.join(root, 'scratch'),
    });
  }

  it('(k) a reader answering undefined names is a reader fault, not "unchanged"', async () => {
    expect(await compare(fake(() => undefined))).toEqual({
      kind: 'reader-fault',
      expected: CANARY_NAMES,
      actual: {
        topLevel: undefined,
        env: { staging: undefined, production: undefined },
      },
      version: '9.9.9',
    });
  });

  it('(k) a reader that throws on the canary is a reader fault', async () => {
    const result = await compare(
      fake(() => {
        throw new Error('boom');
      }),
    );
    expect(result).toEqual({
      kind: 'reader-fault',
      expected: CANARY_NAMES,
      error: 'boom',
      version: '9.9.9',
    });
  });

  it('(k) a throw only for the next file is next-rejected, with its label', async () => {
    const result = await compare(
      fake((configPath, env) => {
        if (configPath.includes(`${path.sep}next${path.sep}`)) {
          throw new Error(`Processing ${configPath} configuration:\n  - bad`);
        }
        return reader.name(configPath, env);
      }),
    );
    expect(result).toEqual({
      kind: 'next-rejected',
      message:
        'Processing src/config/templates/wrangler.template.toml (rendered) configuration:\n  - bad',
    });
  });

  it('(k) a throw only for the current file is current-rejected', async () => {
    const result = await compare(
      fake((configPath, env) => {
        if (configPath.includes(`${path.sep}current${path.sep}`)) {
          throw new Error('bad current');
        }
        return reader.name(configPath, env);
      }),
    );
    expect(result).toEqual({ kind: 'current-rejected', message: 'bad current' });
  });

  it('(k) when both files are rejected, the template fault wins: next-rejected', async () => {
    // Read the other way round, a rejected current file would be reported
    // first, and --retarget-workers (E9) would write a template wrangler rejects.
    const result = await compare(
      fake((configPath, env) => {
        if (configPath.includes(`${path.sep}next${path.sep}`)) {
          throw new Error(`Processing ${configPath} configuration:\n  - bad next`);
        }
        if (configPath.includes(`${path.sep}current${path.sep}`)) {
          throw new Error('bad current');
        }
        return reader.name(configPath, env);
      }),
    );
    expect(result).toEqual({
      kind: 'next-rejected',
      message:
        'Processing src/config/templates/wrangler.template.toml (rendered) configuration:\n  - bad next',
    });
  });

  it('compares both files through the real reader, names and vars keys', async () => {
    const current =
      `name = "acme-web"\n${HEAD}[vars]\nCLIENT_ID = "c"\n` +
      '[env.preview]\nname = "acme-preview"\n[env.preview.vars]\nPREVIEW_ID = "p"\n';
    expect(await compare(reader, current)).toEqual({
      kind: 'compared',
      current: { topLevel: 'acme-web', env: { preview: 'acme-preview' } },
      next: THREE_TARGETS,
      currentVars: { 'top-level': ['CLIENT_ID'], '[env.preview]': ['PREVIEW_ID'] },
      nextVars: { 'top-level': [], '[env.staging]': [], '[env.production]': [] },
    });
  });

  it('removes nothing it did not write: the current file is left as it was', async () => {
    const result = await compare(reader);
    expect(result.kind).toBe('compared');
    expect(await fs.readFile(path.join(root, 'current', 'wrangler.toml'), 'utf8')).toBe(
      TEMPLATE_SHAPE,
    );
  });
});

describe('loadWorkerNameReader', () => {
  it('(l) refuses a root with no wrangler of its own, despite a NODE_PATH that resolves one', () => {
    // pnpm's bin shims export NODE_PATH with the store's hoisted modules, and
    // Node falls back to it. The child is given that NODE_PATH explicitly, so
    // the case does not depend on how this runner was started.
    const hoisted = hoistedModulesWithWrangler(WEBSITE_ROOT);
    expect(hoisted, 'a hoisted node_modules/.pnpm/node_modules holding wrangler').toBeDefined();
    const empty = path.join(root, 'empty');
    const child = spawnSync(
      process.execPath,
      ['--import', 'tsx', '--input-type=module', '-e', L_CHILD],
      {
        cwd: WEBSITE_ROOT,
        encoding: 'utf8',
        env: { ...process.env, NODE_PATH: hoisted, L_ROOT: empty, L_MODULE: MODULE_URL },
      },
    );
    expect(child.status, child.stderr).toBe(0);
    expect(JSON.parse(child.stdout)).toEqual({
      // Positive control: Node's own resolution does find a wrangler from the empty root.
      nodeResolves: true,
      rejection: { name: 'ReaderUnavailableError', message: '"wrangler" does not resolve' },
    });
  });

  it('(l) E6: a wrangler without one of the two exports', async () => {
    await fakeWrangler('exports-one', 'export function experimental_readRawConfig() {}\n');
    await expect(loadWorkerNameReader(path.join(root, 'exports-one'))).rejects.toEqual(
      new ReaderUnavailableError('wrangler has no function export "unstable_readConfig"'),
    );
  });

  it('(l) E6: a wrangler whose import throws, first line only', async () => {
    await fakeWrangler('throws', 'throw new Error("broken build\\nsecond line");\n');
    await expect(loadWorkerNameReader(path.join(root, 'throws'))).rejects.toEqual(
      new ReaderUnavailableError('importing wrangler threw: broken build'),
    );
  });

  it('reports the installed version', () => {
    const pkg = createRequire(path.join(WEBSITE_ROOT, 'package.json'))('wrangler/package.json') as {
      version: string;
    };
    expect(reader.version).toBe(pkg.version);
  });
});

describe('installedRuntimeCompatibilityDate', () => {
  async function install(files: Record<string, string>): Promise<string> {
    for (const [file, text] of Object.entries(files)) {
      await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true });
      await fs.writeFile(path.join(root, file), text, 'utf8');
    }
    const website = path.join(root, 'website', 'web');
    await fs.mkdir(website, { recursive: true });
    return website;
  }

  const WRANGLER = { 'node_modules/wrangler/package.json': '{"name":"wrangler"}' };
  const workerd = (date: string): Record<string, string> => ({
    'node_modules/workerd/package.json': '{"name":"workerd","main":"main.js"}',
    'node_modules/workerd/main.js': `module.exports = { compatibilityDate: ${JSON.stringify(date)} };`,
  });

  it("reads the date this website's own wrangler install supports", () => {
    expect(installedRuntimeCompatibilityDate(WEBSITE_ROOT)).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it("returns the date wrangler's workerd exports", async () => {
    const website = await install({ ...WRANGLER, ...workerd('2026-09-23') });
    expect(installedRuntimeCompatibilityDate(website)).toBe('2026-09-23');
  });

  it('returns undefined when workerd does not resolve or exports no date', async () => {
    expect(installedRuntimeCompatibilityDate(await install(WRANGLER))).toBeUndefined();
    const website = await install({ ...WRANGLER, ...workerd('soon') });
    expect(installedRuntimeCompatibilityDate(website)).toBeUndefined();
  });
});
