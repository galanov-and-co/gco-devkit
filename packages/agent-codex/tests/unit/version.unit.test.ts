import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { VERSION } from '../../src/version.js';
import { flush, HAPPY } from '../fake/codex-server.js';
import { codexSpec, startCodex } from '../fake/codex-session.js';
import { PACKAGE_VERSION } from '../package-version.js';

const PACKAGE = join(import.meta.dirname, '../..');

describe('the package’s version constant', () => {
  it('is the version package.json holds', () => {
    expect(PACKAGE_VERSION).toMatch(/^\d+\.\d+\.\d+/);
    expect(VERSION).toBe(PACKAGE_VERSION);
  });

  it('sits on one line with the marker release-please rewrites it by, in a file its config names', () => {
    const marked = readFileSync(join(PACKAGE, 'src/version.ts'), 'utf8')
      .split('\n')
      .filter((line) => line.includes('x-release-please-version'));
    expect(marked).toEqual([`export const VERSION = '${VERSION}'; // x-release-please-version`]);
    const config = JSON.parse(
      readFileSync(join(PACKAGE, '../../.github/release-please-config.json'), 'utf8'),
    ) as { packages: Record<string, { 'extra-files'?: unknown }> };
    expect(config.packages['packages/agent-codex']?.['extra-files']).toEqual(['src/version.ts']);
  });

  it('is what the Codex adapter tells the app-server at initialize', async () => {
    const started = startCodex(codexSpec(), 'hi', { script: HAPPY });
    await flush(5);
    expect(started.server().paramsOf('initialize')).toEqual([
      {
        clientInfo: { name: '@galanov-and-co/agent', title: null, version: PACKAGE_VERSION },
        capabilities: { experimentalApi: true, requestAttestation: false },
      },
    ]);
  });
});
