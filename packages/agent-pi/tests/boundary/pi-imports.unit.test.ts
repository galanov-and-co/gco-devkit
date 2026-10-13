// The W5 scan (D22): the bundle of this package's server entry holds Pi's adapter and none of Pi's OAuth code. Pi's OAuth flows
// are reached only through `pi-ai/dist/auth/oauth/load.js` or the `bun-oauth.js` entry, so a bundler's input list
// shows whether the adapter pulls them in. The guard beside it: the adapter imports no `pi-ai/providers/*` factory,
// each of which imports the OAuth loader statically.
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';

import { importsOf } from '../../../agent/tests/boundary/scan.js';

const ROOT = path.join(import.meta.dirname, '../..');
const PI_FOLDER = path.join(ROOT, 'src');

/** An input under Pi's OAuth code. */
const OAUTH = /pi-ai\/dist\/(?:oauth\.js$|bun-oauth\.js$|auth\/oauth\/)/;
/** A `pi-ai/providers/*` module that is a factory: anything but a `.models` data module. */
const isFactory = (specifier: string): boolean =>
  specifier.startsWith('@earendil-works/pi-ai/providers/') && !/\.models(?:\.js)?$/.test(specifier);

async function inputsOf(entry: string): Promise<string[]> {
  const result = await build({
    absWorkingDir: ROOT,
    entryPoints: [entry],
    bundle: true,
    write: false,
    metafile: true,
    platform: 'node',
    format: 'esm',
    logLevel: 'silent',
    // The other vendors' packages are not this scan's subject.
    external: ['@anthropic-ai/*', '@openai/*', '@modelcontextprotocol/*'],
  });
  return Object.keys(result.metafile.inputs);
}

describe('the W5 scan on the server entry’s bundle (D22)', () => {
  let inputs: string[] = [];
  beforeAll(async () => {
    inputs = await inputsOf('src/index.ts');
  }, 60_000);

  it('holds Pi’s adapter and pi-ai itself: a non-empty input set', () => {
    expect(inputs).toContain('src/adapter.ts');
    expect(inputs).toContain('src/adapter.server.ts');
    expect(inputs.some((input) => input.endsWith('pi-ai/dist/models.js'))).toBe(true);
    expect(inputs.some((input) => input.includes('pi-durable/dist/'))).toBe(true);
  });

  it('holds no input under pi-ai’s OAuth code', () => {
    expect(inputs.filter((input) => OAUTH.test(input))).toEqual([]);
  });

  it('the scan is live: a bundle importing a provider factory does hold the OAuth loader', async () => {
    const dir = fs.mkdtempSync(path.join(ROOT, 'tests/boundary/.w5-'));
    try {
      fs.writeFileSync(
        path.join(dir, 'entry.ts'),
        "export { openrouter } from '@earendil-works/pi-ai/providers/openrouter';\n",
      );
      const withFactory = await inputsOf(path.relative(ROOT, path.join(dir, 'entry.ts')));
      expect(withFactory.filter((input) => OAUTH.test(input))).not.toEqual([]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);
});

describe('the guard on this package’s sources (D22)', () => {
  const files = fs
    .readdirSync(PI_FOLDER)
    .filter((name) => name.endsWith('.ts'))
    .map((name) => path.join(PI_FOLDER, name));

  it('imports no pi-ai/providers/* factory', () => {
    expect(files.length).toBeGreaterThan(0);
    const factories = files.flatMap((file) =>
      importsOf(file)
        .filter(isFactory)
        .map((specifier) => `${path.basename(file)}: ${specifier}`),
    );
    expect(factories).toEqual([]);
  });

  it('tells a factory from a model data module', () => {
    expect(isFactory('@earendil-works/pi-ai/providers/openrouter')).toBe(true);
    expect(isFactory('@earendil-works/pi-ai/providers/openrouter.js')).toBe(true);
    expect(isFactory('@earendil-works/pi-ai/providers/openrouter.models')).toBe(false);
    expect(isFactory('@earendil-works/pi-ai/models')).toBe(false);
  });

  it('imports nothing from providers/fal: the endpoint and the key come in the spec (D15)', () => {
    const fromFal = files.flatMap((file) =>
      importsOf(file).filter((specifier) => specifier.includes('providers/fal')),
    );
    expect(fromFal).toEqual([]);
  });
});
