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
  options: {
    projectName?: string;
    domain?: string;
    components?: TemplateContext['components'];
  } = {},
): TemplateContext {
  const projectName = options.projectName ?? 'acme';
  const components = options.components ?? [MAIN];
  const [first] = components;
  return {
    projectName,
    org: 'galanov-and-co',
    orgRepo: `galanov-and-co/${projectName}`,
    domain: options.domain ?? 'example.com',
    componentName: first?.name ?? MAIN.name,
    componentPath: first?.path ?? MAIN.path,
    components,
    databases: [],
    componentDatabases: [],
    hasComponentType: { website: true, worker: false, go: false },
  };
}

/** The template as `pnpm mode:ssr` fills it in. */
async function filled(ctx: TemplateContext = context(), workerName = 'main'): Promise<string> {
  return (await renderTemplate(TEMPLATE, ctx))
    .replaceAll('{{WORKER_NAME}}', workerName)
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
  // Every name below is one a scaffold accepts: the longest Worker name each produces stays within
  // WORKER_NAME_MAX_LENGTH (63).
  const longProject = 'p'.repeat(40);
  const longComponent = { type: 'website', name: 'c'.repeat(32), path: 'website/c' } as const;
  const cases: readonly (readonly [string, TemplateContext, string | undefined])[] = [
    ['one website', context(), 'main'],
    ['two websites', context({ components: [MAIN, DOCS] }), 'main'],
    [
      'a long domain',
      context({ domain: 'a-rather-long-product-domain-name-for-a-website.example-registry.dev' }),
      'main',
    ],
    ['a long project name, unfilled', context({ projectName: longProject }), undefined],
    ['a long project name', context({ projectName: longProject }), 'main'],
    ['a long Worker name', context(), 'w'.repeat(52)],
    ['two websites, unfilled', context({ components: [MAIN, DOCS] }), undefined],
    [
      'two websites with a long component name, unfilled',
      context({ components: [longComponent, DOCS] }),
      undefined,
    ],
    [
      'two websites with a long component name',
      context({ components: [longComponent, DOCS] }),
      longComponent.name,
    ],
  ];

  it.each(cases)('is prettier-clean for %s', async (_, ctx, workerName) => {
    const filepath = path.join(path.dirname(TEMPLATE), 'cloudflare.config.ts');
    const options = await prettier.resolveConfig(filepath, { editorconfig: true });
    // Unfilled is the copy every website scaffold carries at src/config/templates/cloudflare.config.ts.
    const text =
      workerName === undefined ? await renderTemplate(TEMPLATE, ctx) : await filled(ctx, workerName);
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

  it('runs the Worker first on the website root, or on its base path beside other websites', async () => {
    const assets = async (ctx: TemplateContext) =>
      (await standInLoader().worker(await written(undefined, ctx), 'production'))['assets'];
    expect(await assets(context())).toEqual({ runWorkerFirst: ['/'] });
    expect(await assets(context({ components: [MAIN, DOCS] }))).toEqual({
      runWorkerFirst: ['/main', '/main/'],
    });
  });

  it('routes every path of the only website on each deploy host', async () => {
    const file = await written();
    const routes = async (mode: string) =>
      ((await standInLoader().worker(file, mode))['triggers'] as unknown[] | undefined) ?? [];
    expect(await routes('staging')).toEqual([
      { type: 'fetch', pattern: 'staging.example.com/*', zone: 'example.com' },
    ]);
    expect(await routes('production')).toEqual([
      { type: 'fetch', pattern: 'example.com/*', zone: 'example.com' },
    ]);
  });

  it.each([
    ['a subdomain of the project domain, in the project zone', 'app.example.com', 'example.com'],
    ['an apex of its own, in its own zone', 'example.org', 'example.org'],
  ])('routes every path of a website on %s', async (_, domain, zone) => {
    const file = await written(undefined, context({ components: [{ ...MAIN, domain }, DOCS] }));
    for (const [mode, host] of [
      ['staging', `staging.${domain}`],
      ['production', domain],
    ] as const) {
      const worker = await standInLoader().worker(file, mode);
      expect(worker['triggers']).toEqual([{ type: 'fetch', pattern: `${host}/*`, zone }]);
      expect(worker['assets']).toEqual({ runWorkerFirst: ['/'] });
    }
  });
});
