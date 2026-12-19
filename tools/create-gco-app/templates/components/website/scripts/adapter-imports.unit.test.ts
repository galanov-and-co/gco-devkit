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
    expect(ssrOnlyImports('src/a.ts', source)).toEqual([
      'cloudflare:workers',
      'cloudflare:sockets',
      '@astrojs/cloudflare/entrypoints/server',
      '@astrojs/cloudflare',
      'cloudflare:email',
    ]);
  });

  it('leaves type-only imports, comments, strings and look-alike packages alone', () => {
    const source = [
      "import type { Env } from 'cloudflare:workers';",
      "export type { Opts } from '@astrojs/cloudflare';",
      "// import { env } from 'cloudflare:workers';",
      "/* import { env } from 'cloudflare:workers'; */",
      "foo(); // see import('cloudflare:workers')",
      "import config from '@astrojs/cloudflare-extra';",
      "const label = 'cloudflare:workers';",
      "const sample = `import { env } from 'cloudflare:workers'`;",
    ].join('\n');
    expect(ssrOnlyImports('src/a.ts', source)).toEqual([]);
  });

  it('still finds an import after a string that holds a comment opener', () => {
    const source = [
      "const glob = '/api/*';",
      "import { env } from 'cloudflare:workers';",
      '/** doc */',
    ].join('\n');
    expect(ssrOnlyImports('src/a.ts', source)).toEqual(['cloudflare:workers']);
  });

  it('reads the frontmatter and scripts of .astro, the scripts of .svelte and the ESM of .mdx, not their markup', () => {
    const sample = "<pre><code>import { env } from 'cloudflare:workers'</code></pre>";
    const astro = [
      '---',
      "import cloudflare from '@astrojs/cloudflare';",
      '---',
      sample,
      "<script>import 'cloudflare:sockets';</script>",
    ].join('\n');
    expect(ssrOnlyImports('src/pages/a.astro', astro)).toEqual([
      '@astrojs/cloudflare',
      'cloudflare:sockets',
    ]);
    const svelte = `<script lang="ts">import { env } from 'cloudflare:workers';</script>\n${sample}`;
    expect(ssrOnlyImports('src/components/A.svelte', svelte)).toEqual(['cloudflare:workers']);
    // Code samples in fenced blocks, by backticks or tildes, are not imports.
    const fenced = ['```ts', "import { env } from 'cloudflare:workers';", '```'].join('\n');
    const tilde = ['~~~', "import 'cloudflare:sockets';", '~~~'].join('\n');
    const mdx = `import { env } from 'cloudflare:workers';\n\n# Title\n\n${sample}\n\n${fenced}\n\n${tilde}\n`;
    expect(ssrOnlyImports('src/pages/a.mdx', mdx)).toEqual(['cloudflare:workers']);
  });

  it('refuses a direct import of an SSR variant outside its re-export file, by any local specifier', () => {
    const source = [
      "import { serverT } from '@/i18n/server-t/ssr-workers.ts';",
      "import mode from './config/modes/ssr-workers';",
      "import { serverOffer } from './i18n/server-t/ssr-workers.js';",
      "import lookAlike from '@/lib/config/modes/ssr-workers.ts';",
    ].join('\n');
    expect(ssrOnlyImports('src/middleware.ts', source)).toEqual([
      '@/i18n/server-t/ssr-workers.ts',
      './config/modes/ssr-workers',
      './i18n/server-t/ssr-workers.js',
    ]);
    // Sibling-relative: the specifier holds no parent folder.
    const sibling = "export * from './server-t/ssr-workers.ts';";
    expect(ssrOnlyImports('src/i18n/offer-server.ts', sibling)).toEqual([
      './server-t/ssr-workers.ts',
    ]);
    expect(
      ssrOnlyImports('src/config/mode-extra.ts', "export * from './modes/ssr-workers.ts';"),
    ).toEqual(['./modes/ssr-workers.ts']);
    // The same imports pass from the two re-export files step 3 writes.
    expect(ssrOnlyImports('src/i18n/server-t.ts', sibling)).toEqual([]);
    expect(
      ssrOnlyImports('src/config/frontend-mode.ts', "export * from './modes/ssr-workers.ts';"),
    ).toEqual([]);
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
