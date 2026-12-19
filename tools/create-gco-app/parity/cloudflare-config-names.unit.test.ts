/**
 * The SSR mode template, rendered as the scaffolder renders it and filled in as `pnpm mode:ssr` fills it in, read
 * through the mode switch's stand-in for `cf/config` (`scripts/cloudflare-config-names.ts`). The switch uses the
 * stand-in when a static website has no `cf` installed yet, so it must read the template's names and plain-value
 * bindings for each mode as `@cloudflare/config` does. It runs here, where a test can import a template module and the
 * scaffolder's renderer at once.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as prettier from 'prettier';
import { afterAll, describe, expect, it } from 'vitest';

import { renderTemplate, type TemplateContext } from '../src/engine/template.js';
import {
  readCloudflareConfigNames,
  readCloudflareConfigVarKeys,
  standInLoader,
} from '../templates/components/website/scripts/cloudflare-config-names.js';

const TEMPLATE = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '../templates/components/website/src/config/templates/cloudflare.config.ts.eta',
);

const work = mkdtempSync(path.join(os.tmpdir(), 'cloudflare-config-names-'));
afterAll(() => rmSync(work, { recursive: true, force: true }));

const MAIN = { type: 'website', name: 'main', path: 'website/main' } as const;
const DOCS = { type: 'website', name: 'docs', path: 'website/docs' } as const;

function context(
  options: { domain?: string; components?: TemplateContext['components'] } = {},
): TemplateContext {
  return {
    projectName: 'acme',
    org: 'galanov-and-co',
    orgRepo: 'galanov-and-co/acme',
    domain: options.domain ?? 'example.com',
    componentName: MAIN.name,
    componentPath: MAIN.path,
    components: options.components ?? [MAIN],
    databases: [],
    componentDatabases: [],
    hasComponentType: { website: true, worker: false, go: false },
  };
}

/** The template as `pnpm mode:ssr` fills it in. */
async function filled(ctx: TemplateContext = context()): Promise<string> {
  return (await renderTemplate(TEMPLATE, ctx))
    .replaceAll('{{WORKER_NAME}}', 'main')
    .replaceAll('{{COMPATIBILITY_DATE}}', '2026-12-01');
}

/** The template as `pnpm mode:ssr` writes it, with `edit` applied, at a fresh path. */
async function written(
  edit: (text: string) => string = (text) => text,
  ctx: TemplateContext = context(),
): Promise<string> {
  const rendered = await filled(ctx);
  const file = path.join(mkdtempSync(path.join(work, 'site-')), 'cloudflare.config.ts');
  writeFileSync(file, edit(rendered));
  return file;
}

describe('the stand-in cf/config reader', () => {
  it("reads each mode's Worker name from the rendered template", async () => {
    const names = await readCloudflareConfigNames(standInLoader(), await written(), 'next');
    expect(names.topLevel).toMatch(/-main$/);
    expect(names.env).toEqual({
      staging: `${names.topLevel}-staging`,
      production: `${names.topLevel}-production`,
    });
  });

  it('reads the plain-value bindings as vars, and the assets binding as none', async () => {
    const file = await written((text) =>
      text.replace(
        'ASSETS: bindings.assets()',
        "ASSETS: bindings.assets(), GITHUB_ORG_APP_CLIENT_ID: bindings.text('id')",
      ),
    );
    expect(await readCloudflareConfigVarKeys(standInLoader(), file, 'next')).toEqual({
      'top-level': ['GITHUB_ORG_APP_CLIENT_ID'],
      '[env.staging]': ['GITHUB_ORG_APP_CLIENT_ID'],
      '[env.production]': ['GITHUB_ORG_APP_CLIENT_ID'],
    });
  });

  it('reports a config that throws under the label, not the temporary path', async () => {
    const file = await written((text) =>
      text.replace('switch (mode)', "throw new Error('broken'); switch (mode)"),
    );
    const error = await readCloudflareConfigNames(
      standInLoader(),
      file,
      'cloudflare.config.ts',
    ).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain('broken');
    expect((error as Error).message).not.toContain(work);
  });
});

describe('cloudflare.config.ts as the scaffold formats it', () => {
  // The scaffold's own `format:check` reads `src/config/templates/cloudflare.config.ts` and the file the switch writes
  // at the website root, and devkit's format gate cannot see an `.eta`. Its layout must not depend on what is filled in.
  const cases = [
    ['one website', context()],
    ['two websites', context({ components: [MAIN, DOCS] })],
    [
      'a long domain',
      context({ domain: 'a-rather-long-product-domain-name-for-a-website.example-registry.dev' }),
    ],
  ] as const;

  it.each(cases)('is prettier-clean for %s', async (_, ctx) => {
    const filepath = path.join(path.dirname(TEMPLATE), 'cloudflare.config.ts');
    const options = await prettier.resolveConfig(filepath, { editorconfig: true });
    const text = await filled(ctx);
    expect(await prettier.format(text, { ...options, filepath })).toBe(text);
  });

  it('declares one route per website path on each deploy host', async () => {
    const file = await written(undefined, context({ components: [MAIN, DOCS] }));
    const routes = async (mode: string) =>
      ((await standInLoader().worker(file, mode))['triggers'] as unknown[] | undefined) ?? [];
    expect(await routes('development')).toEqual([]);
    expect(await routes('staging')).toEqual([
      { type: 'fetch', pattern: 'staging.example.com/main', zone: 'example.com' },
      { type: 'fetch', pattern: 'staging.example.com/main/*', zone: 'example.com' },
    ]);
    expect(await routes('production')).toEqual([
      { type: 'fetch', pattern: 'example.com/main', zone: 'example.com' },
      { type: 'fetch', pattern: 'example.com/main/*', zone: 'example.com' },
    ]);
  });
});
