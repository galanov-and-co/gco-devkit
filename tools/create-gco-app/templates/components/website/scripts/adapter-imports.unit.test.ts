import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  findAdapterImports,
  preflightAdapterImports,
  ssrOnlyImports,
  SWITCH_OWNED_SSR_FILES,
} from './adapter-imports.ts';
import { SwitchRefusedError } from './worker-names.ts';

describe('ssrOnlyImports', () => {
  it('finds static, side-effect, re-exported and dynamic imports of SSR-only modules', () => {
    const source = [
      "import { env } from 'cloudflare:workers';",
      "import 'cloudflare:sockets';",
      'import {',
      '  a,',
      '  b,',
      "} from '@astrojs/cloudflare/entrypoints/server';",
      "export { c } from '@astrojs/cloudflare';",
      "const mod = await import('cloudflare:email');",
      "import other from './other.ts';",
    ].join('\n');
    expect(ssrOnlyImports(source)).toEqual([
      'cloudflare:workers',
      'cloudflare:sockets',
      '@astrojs/cloudflare/entrypoints/server',
      '@astrojs/cloudflare',
      'cloudflare:email',
    ]);
  });

  it('leaves type-only imports, comments and look-alike packages alone', () => {
    const source = [
      "import type { Env } from 'cloudflare:workers';",
      "export type { Opts } from '@astrojs/cloudflare';",
      "// import { env } from 'cloudflare:workers';",
      "/* import { env } from 'cloudflare:workers'; */",
      "import config from '@astrojs/cloudflare-extra';",
      "const label = 'cloudflare:workers';",
    ].join('\n');
    expect(ssrOnlyImports(source)).toEqual([]);
  });
});

describe('findAdapterImports and preflightAdapterImports', () => {
  let root: string;

  async function write(file: string, text: string): Promise<void> {
    await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await fs.writeFile(path.join(root, file), text, 'utf8');
  }

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'adapter-imports-'));
    // The SSR variants the switch steps around import the adapter in every website.
    for (const file of SWITCH_OWNED_SSR_FILES)
      await write(file, "import { env } from 'cloudflare:workers';\n");
    await write('src/env.d.ts', "declare module 'cloudflare:workers' {}\n");
    await write('src/middleware.unit.test.ts', "import { env } from 'cloudflare:workers';\n");
  });

  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  it('passes a website whose only SSR imports are the ones the switch steps around', async () => {
    expect(await findAdapterImports(root)).toEqual([]);
    await expect(preflightAdapterImports(root)).resolves.toBeUndefined();
  });

  it('refuses, naming each file and module, when the website code imports an SSR-only module', async () => {
    await write('src/middleware.ts', "import { env } from 'cloudflare:workers';\n");
    await write(
      'src/pages/index.astro',
      "---\nimport cloudflare from '@astrojs/cloudflare';\n---\n<p>hi</p>\n",
    );
    expect(await findAdapterImports(root)).toEqual([
      { file: 'src/middleware.ts', specifier: 'cloudflare:workers' },
      { file: 'src/pages/index.astro', specifier: '@astrojs/cloudflare' },
    ]);
    const refusal = preflightAdapterImports(root);
    await expect(refusal).rejects.toBeInstanceOf(SwitchRefusedError);
    await expect(refusal).rejects.toThrow(
      /src\/middleware\.ts: cloudflare:workers[\s\S]*Nothing was changed\./,
    );
  });

  it('reads a website with no src/ as importing nothing', async () => {
    await fs.rm(path.join(root, 'src'), { recursive: true });
    expect(await findAdapterImports(root)).toEqual([]);
  });
});
