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

function context(): TemplateContext {
  return {
    projectName: 'acme',
    org: 'galanov-and-co',
    orgRepo: 'galanov-and-co/acme',
    domain: 'example.com',
    componentName: MAIN.name,
    componentPath: MAIN.path,
    components: [MAIN],
    databases: [],
    componentDatabases: [],
    hasComponentType: { website: true, worker: false, go: false },
  };
}

/** The template as `pnpm mode:ssr` writes it, with `edit` applied, at a fresh path. */
async function written(edit: (text: string) => string = (text) => text): Promise<string> {
  const rendered = (await renderTemplate(TEMPLATE, context()))
    .replaceAll('{{WORKER_NAME}}', 'main')
    .replaceAll('{{COMPATIBILITY_DATE}}', '2026-12-01');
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
    const file = await written((text) => text.replace('switch (mode)', "throw new Error('broken'); switch (mode)"));
    const error = await readCloudflareConfigNames(standInLoader(), file, 'cloudflare.config.ts').catch(
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain('broken');
    expect((error as Error).message).not.toContain(work);
  });
});
