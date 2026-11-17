/**
 * The bundle-input gate check of the `i18n` rule: a maxTier-shape product whose Worker build does not run
 * `gco-i18n bundle-inputs` is reported; a block without maxTier is refused alone, with no gate check.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { readManifest } from '../src/manifest.js';
import { buildRunsGate, bundleInputGate } from '../src/rules/i18n-bundle-inputs.js';
import { i18nRule } from '../src/rules/i18n.js';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

const WORKER_GATED = {
  build: 'wrangler deploy --dry-run --outdir dist --metafile=dist/meta.json && pnpm build:gate',
  'build:gate': 'gco-i18n bundle-inputs --metafile dist/meta.json --outdir dist',
};
const SSR_GATED = { build: 'astro build && gco-i18n bundle-inputs --record .astro/gco-i18n-ssr-inputs.json --root ../..' };

function product(i18n: unknown, components: Record<string, { type: string; pkg: object }>): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gco-doctor-bundle-inputs-'));
  roots.push(root);
  const spec = {
    name: 'demo',
    org: 'galanov-and-co',
    domain: 'demo.dev',
    i18n,
    components: Object.entries(components).map(([p, c]) => ({ name: path.basename(p), type: c.type, path: p })),
  };
  fs.writeFileSync(path.join(root, '.gco.spec.json'), JSON.stringify(spec));
  for (const [p, c] of Object.entries(components)) {
    fs.mkdirSync(path.join(root, p), { recursive: true });
    fs.writeFileSync(path.join(root, p, 'package.json'), JSON.stringify(c.pkg));
  }
  return root;
}

const NEW_SHAPE = { defaultLocale: 'en', maxTier: 1 };
const gate = async (root: string) => bundleInputGate(root, (await readManifest(root)).spec.components);

describe('buildRunsGate', () => {
  it('finds the gate in build, or in a script build runs by name', () => {
    expect(buildRunsGate(SSR_GATED)).toBe(true);
    expect(buildRunsGate(WORKER_GATED)).toBe(true);
    expect(buildRunsGate({ build: 'npm run a', a: 'pnpm run b', b: 'pnpm exec gco-i18n bundle-inputs --record r' })).toBe(true);
  });

  it('follows script calls with flags before and after run', () => {
    const b = { b: 'gco-i18n bundle-inputs --record r' };
    expect(buildRunsGate({ build: 'pnpm --silent b', ...b })).toBe(true);
    expect(buildRunsGate({ build: 'pnpm run --if-present b', ...b })).toBe(true);
    expect(buildRunsGate({ build: 'pnpm --silent run --reporter=silent b', ...b })).toBe(true);
    expect(buildRunsGate({ build: 'npm --silent run --if-present b', ...b })).toBe(true);
  });

  it('matches the command only as a whole word', () => {
    expect(buildRunsGate({ build: 'xgco-i18n bundle-inputs --record r' })).toBe(false);
    expect(buildRunsGate({ build: 'gco-i18n bundle-inputsx --record r' })).toBe(false);
    expect(buildRunsGate({ build: 'astro build;gco-i18n bundle-inputs' })).toBe(true);
  });

  it('follows no package manager but pnpm and npm', () => {
    expect(buildRunsGate({ build: 'yarn b', b: 'gco-i18n bundle-inputs --record r' })).toBe(false);
    expect(buildRunsGate({ build: 'xpnpm b', b: 'gco-i18n bundle-inputs --record r' })).toBe(false);
    expect(buildRunsGate({ build: 'astro build&&pnpm b', b: 'gco-i18n bundle-inputs --record r' })).toBe(true);
  });

  it('reads a script name that is an Object.prototype key as absent', () => {
    expect(buildRunsGate({ build: 'pnpm constructor && pnpm toString' })).toBe(false);
  });

  it('does not count a gate no build path reaches, a different command, or a cycle', () => {
    expect(buildRunsGate({ build: 'wrangler deploy --dry-run', gate: 'gco-i18n bundle-inputs --metafile m' })).toBe(false);
    expect(buildRunsGate({ build: 'gco-i18n pseudo-scan --dir dist' })).toBe(false);
    expect(buildRunsGate({ build: 'echo gco-i18n-bundle-inputs' })).toBe(false);
    expect(buildRunsGate({ build: 'pnpm a', a: 'pnpm build' })).toBe(false);
    expect(buildRunsGate({})).toBe(false);
  });
});

describe('bundleInputGate', () => {
  it('reports a Worker and an SSR frontend whose build does not run the gate, with the fix for each', async () => {
    const root = product(NEW_SHAPE, {
      'edge/workers/api': { type: 'worker', pkg: { scripts: { build: 'wrangler deploy --dry-run --outdir dist' } } },
      'frontend/web': {
        type: 'frontend',
        pkg: { scripts: { build: 'astro build' }, dependencies: { '@astrojs/cloudflare': 'catalog:' } },
      },
      // Where `pnpm mode:ssr` puts the adapter in a scaffold.
      'frontend/dev': {
        type: 'frontend',
        pkg: { scripts: { build: 'astro build' }, devDependencies: { '@astrojs/cloudflare': 'catalog:' } },
      },
    });
    const results = await gate(root);
    expect(results.map((r) => [r.resource, r.file])).toEqual([
      ['edge/workers/api', 'package.json'],
      ['frontend/web', 'package.json'],
      ['frontend/dev', 'package.json'],
    ]);
    expect(results[0]?.message).toContain('does not run the bundle-input gate (gco-i18n bundle-inputs)');
    expect(results[0]?.action).toContain('--metafile');
    expect(results[1]?.action).toContain('--record');
  });

  it('passes gated builds, and does not ask a static frontend, a mobile app or a Go service for one', async () => {
    const root = product(NEW_SHAPE, {
      'edge/workers/api': { type: 'worker', pkg: { scripts: WORKER_GATED } },
      'frontend/ssr': { type: 'frontend', pkg: { scripts: SSR_GATED, devDependencies: { '@astrojs/cloudflare': '1' } } },
      'frontend/static': { type: 'frontend', pkg: { scripts: { build: 'astro build' } } },
      'mobile/app': { type: 'mobile', pkg: { scripts: { build: 'expo export' } } },
      'services/go': { type: 'go', pkg: {} },
    });
    expect(await gate(root)).toEqual([]);
  });
});

describe('i18n rule and the gate', () => {
  it('checks the gate on the maxTier shape', async () => {
    const root = product(NEW_SHAPE, {
      'edge/workers/api': { type: 'worker', pkg: { scripts: { build: 'wrangler deploy --dry-run' } } },
    });
    const results = await i18nRule.run(root, await readManifest(root));
    // By file as well: the pseudo-wiring check reports this Worker too, against its workflows.
    expect(results.map((r) => `${r.resource} ${r.file}`)).toContain('edge/workers/api package.json');
  });

  it('does not check it on a block without maxTier, which the rule refuses alone', async () => {
    const root = product({ defaultLocale: 'en', locales: ['en'] }, {
      'edge/workers/api': { type: 'worker', pkg: { scripts: { build: 'wrangler deploy --dry-run' } } },
    });
    const results = await i18nRule.run(root, await readManifest(root));
    expect(results.map((r) => `${r.resource} ${r.file}`)).toEqual(['project .gco.spec.json']);
  });
});
