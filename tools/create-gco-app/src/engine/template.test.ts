import { writeFile, mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { renderTemplate } from './template.js';
import type { TemplateContext } from './template.js';

const baseContext: TemplateContext = {
  projectName: 'my-product',
  org: 'galanov-and-co',
  orgRepo: 'galanov-and-co/my-product',
  domain: 'my-product.example.com',
  i18n: { defaultLocale: 'en', locales: ['en'] },
  components: [],
};

let tmpDir: string;

beforeAll(async () => {
  tmpDir = path.join(tmpdir(), `create-gco-app-test-${Date.now()}`);
  await mkdir(tmpDir, { recursive: true });
});

afterAll(async () => {
  await rm(tmpDir, { recursive: true, force: true });
});

describe('renderTemplate — variable substitution', () => {
  it('interpolates context values in .eta files', async () => {
    const tpl = path.join(tmpDir, 'greeting.eta');
    await writeFile(tpl, 'Project: <%= it.projectName %>, Org: <%= it.org %>');

    const result = await renderTemplate(tpl, baseContext);

    expect(result).toBe('Project: my-product, Org: galanov-and-co');
  });

  it('interpolates nested context values', async () => {
    const tpl = path.join(tmpDir, 'repo.eta');
    await writeFile(tpl, 'Repo: <%= it.orgRepo %>');

    const result = await renderTemplate(tpl, baseContext);

    expect(result).toBe('Repo: galanov-and-co/my-product');
  });
});

describe('renderTemplate — conditionals', () => {
  it('renders worker block when hasComponentType.worker is true', async () => {
    const tpl = path.join(tmpDir, 'conditional.eta');
    await writeFile(
      tpl,
      '<% if (it.hasComponentType && it.hasComponentType.worker) { %>has-worker<% } else { %>no-worker<% } %>',
    );

    const withWorker = await renderTemplate(tpl, {
      ...baseContext,
      hasComponentType: { worker: true },
    });
    expect(withWorker).toBe('has-worker');

    const withoutWorker = await renderTemplate(tpl, {
      ...baseContext,
      hasComponentType: { worker: false },
    });
    expect(withoutWorker).toBe('no-worker');
  });

  it('handles missing hasComponentType gracefully', async () => {
    const tpl = path.join(tmpDir, 'safe-conditional.eta');
    await writeFile(
      tpl,
      '<% if (it.hasComponentType && it.hasComponentType.go) { %>has-go<% } %>done',
    );

    const result = await renderTemplate(tpl, baseContext);
    expect(result).toBe('done');
  });
});

describe('renderTemplate — verbatim (non-.eta files)', () => {
  it('returns file content unchanged for .json files', async () => {
    const raw = '{"name":"<%= not rendered %>"}';
    const tpl = path.join(tmpDir, 'config.json');
    await writeFile(tpl, raw);

    const result = await renderTemplate(tpl, baseContext);

    expect(result).toBe(raw);
  });

  it('returns file content unchanged for files without extension', async () => {
    const raw = 'raw content <%= untouched %>';
    const tpl = path.join(tmpDir, 'Makefile');
    await writeFile(tpl, raw);

    const result = await renderTemplate(tpl, baseContext);

    expect(result).toBe(raw);
  });
});
