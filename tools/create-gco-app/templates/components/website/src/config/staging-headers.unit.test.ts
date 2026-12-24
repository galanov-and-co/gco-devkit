import { mkdtemp, readFile, rm, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';

import {
  assetsRoot,
  stagingNoindexHeaders,
  stagingNoindexRule,
  withRule,
} from './staging-headers.ts';

describe('stagingNoindexRule', () => {
  it('scopes the rule to the staging host under the base', () => {
    expect(stagingNoindexRule('https://staging.example.com', '/admin')).toBe(
      'https://staging.example.com/admin/*\n  X-Robots-Tag: noindex\n',
    );
    expect(stagingNoindexRule('https://staging.example.com/', '/admin/')).toBe(
      'https://staging.example.com/admin/*\n  X-Robots-Tag: noindex\n',
    );
  });

  it('covers the whole host at the root base', () => {
    expect(stagingNoindexRule('https://staging.example.com', '/')).toBe(
      'https://staging.example.com/*\n  X-Robots-Tag: noindex\n',
    );
  });

  it('writes nothing without a valid staging URL', () => {
    expect(stagingNoindexRule(undefined, '/admin')).toBeUndefined();
    expect(stagingNoindexRule('', '/admin')).toBeUndefined();
    expect(stagingNoindexRule('staging.example.com', '/admin')).toBeUndefined();
  });
});

describe('withRule', () => {
  const rule = 'https://staging.example.com/admin/*\n  X-Robots-Tag: noindex\n';

  it("adds the rule after the adapter's own rules, once", () => {
    const adapter = '/admin/_astro/*\n  Cache-Control: public, max-age=31536000, immutable\n';
    const merged = withRule(adapter, rule);
    expect(merged).toBe(`${adapter}\n${rule}`);
    expect(withRule(merged, rule)).toBe(merged);
  });

  it('is the rule alone when there is no file yet', () => {
    expect(withRule('', rule)).toBe(rule);
  });
});

describe('assetsRoot', () => {
  it("strips the base from the adapter's client directory", () => {
    const client = new URL('file:///app/dist/admin/client/admin/');
    expect(assetsRoot(client, '/admin').href).toBe('file:///app/dist/admin/client/');
  });

  it('keeps a client directory that does not end in the base', () => {
    const client = new URL('file:///app/dist/client/');
    expect(assetsRoot(client, '/').href).toBe('file:///app/dist/client/');
    expect(assetsRoot(client, '/admin').href).toBe('file:///app/dist/client/');
  });
});

describe('stagingNoindexHeaders', () => {
  it("writes the rule to the Vite client environment's output, not Astro's build.client, in SSR mode", async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'staging-headers-'));
    try {
      const assets = path.join(root, '.cloudflare/output/v1/workers/default/assets');
      await mkdir(path.join(assets, 'admin'), { recursive: true });
      const integration = stagingNoindexHeaders('https://staging.example.com');
      const hooks = integration.hooks as Record<string, (options: unknown) => unknown>;
      const plugins: { configResolved?: (config: unknown) => void }[] = [];
      await hooks['astro:config:setup']?.({
        config: { output: 'server' },
        updateConfig: (update: { vite: { plugins: typeof plugins } }) =>
          plugins.push(...update.vite.plugins),
      });
      await hooks['astro:config:done']?.({
        config: {
          base: '/admin',
          output: 'server',
          build: { client: pathToFileURL(`${root}/dist/admin/client/`) },
        },
      });
      // The adapter has moved the client environment's output under the base by now.
      for (const plugin of plugins)
        plugin.configResolved?.({
          root,
          environments: { client: { build: { outDir: path.join(assets, 'admin') } } },
        });
      await hooks['astro:build:done']?.({ dir: pathToFileURL(`${root}/dist/admin/`) });
      expect(await readFile(path.join(assets, '_headers'), 'utf-8')).toBe(
        'https://staging.example.com/admin/*\n  X-Robots-Tag: noindex\n',
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
