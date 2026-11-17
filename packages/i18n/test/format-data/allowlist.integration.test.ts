/**
 * The browser allowlist decides a page's format data (decisions.md PD-44; phase-7-cldr-data.md Q2, Q3): with a
 * fixture `capabilities` row marking one browser engine as lacking `de`'s number set, the generated allowlist drops
 * it, and `de`'s page module then bundles and registers the number set. On the committed rows `de`'s module is
 * empty (`write.integration.test.ts`).
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';

import { browserFormatDataSets, writeFormatData } from '../../src/build/format-data.js';
import { BROWSER_ALLOWLIST } from '../../src/registry/languages.js';
import type * as LanguagesModule from '../../src/registry/languages.js';

vi.mock('../../src/registry/languages.js', async (importOriginal) => {
  const actual = await importOriginal<typeof LanguagesModule>();
  const { readRegistrySource } = await import('../../scripts/registry/source.ts');
  const { REGISTRY_YAML, browserAllowlist } = await import('../../scripts/registry-build.ts');
  const source = readRegistrySource(readFileSync(REGISTRY_YAML, 'utf8'));
  const fixture = {
    ...source,
    languages: source.languages.map((language) =>
      language.code === 'de'
        ? { ...language, capabilities: { ...language.capabilities, webkit: { ...language.capabilities.webkit, number: false } } }
        : language,
    ),
  };
  return { ...actual, BROWSER_ALLOWLIST: browserAllowlist(fixture) };
});

const out = mkdtempSync(path.join(tmpdir(), 'i18n-allowlist-'));
afterAll(() => rmSync(out, { recursive: true, force: true }));

describe('a fixture row where WebKit lacks de’s number set', () => {
  it('drops number from de’s allowlist, so de’s page module bundles and registers it', () => {
    expect(BROWSER_ALLOWLIST['de']).toEqual(['plural', 'date', 'relativeTime', 'list']);
    expect(browserFormatDataSets('de')).toEqual(['number']);
    const [file] = writeFormatData(['de'], 'browser', out);
    const module = readFileSync(file ?? '', 'utf8');
    expect(module).toContain(`import { NumberFormat } from '@formatjs/intl-numberformat';`);
    expect(module).toMatch(/^registerFormatData\("de", \{"number":\[\{"data":/m);
  });
});
