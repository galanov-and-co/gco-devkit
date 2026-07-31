/**
 * Unit tests for readManifest — `name` identity enforcement (Phase 5.3).
 *
 * `.gco.spec.json` is the single source of truth for project identity. A
 * missing/empty `name` is a hard error; a present `name` is returned verbatim.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_I18N, readManifest } from '../src/manifest.js';

let tmpRoot: string;

beforeEach(() => {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gco-doctor-manifest-'));
});

afterEach(() => {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

function writeSpec(spec: unknown): void {
  fs.writeFileSync(path.join(tmpRoot, '.gco.spec.json'), JSON.stringify(spec, null, 2));
}

describe('readManifest — name enforcement', () => {
  it('reads name from .gco.spec.json', async () => {
    writeSpec({
      name: 'my-project',
      org: 'test-org',
      domain: 'test.dev',
      components: [],
      databases: [],
    });

    const manifest = await readManifest(tmpRoot);
    expect(manifest.name).toBe('my-project');
    expect(manifest.spec.org).toBe('test-org');
  });

  it('hard-errors when name is absent', async () => {
    writeSpec({
      org: 'test-org',
      domain: 'test.dev',
      components: [],
      databases: [],
    });

    await expect(readManifest(tmpRoot)).rejects.toThrow(/"name" is required/);
  });

  it('hard-errors when name is an empty string', async () => {
    writeSpec({
      name: '',
      org: 'test-org',
      domain: 'test.dev',
      components: [],
      databases: [],
    });

    await expect(readManifest(tmpRoot)).rejects.toThrow(/"name" is required/);
  });

  it('hard-errors when name is a non-string', async () => {
    writeSpec({
      name: 123,
      org: 'test-org',
      domain: 'test.dev',
      components: [],
      databases: [],
    });

    await expect(readManifest(tmpRoot)).rejects.toThrow(/"name" is required/);
  });

  it('throws a clear error when .gco.spec.json is missing', async () => {
    await expect(readManifest(tmpRoot)).rejects.toThrow(/No .gco.spec.json found/);
  });
});

// The reader tolerates exactly one thing — an ABSENT block — and repairs
// nothing. A repair here is invisible: it makes the `i18n` rule's own branches
// unreachable, so the doctor reports "All checks passed" on a manifest the user
// must fix.
describe('readManifest — the i18n block is read, not repaired', () => {
  function specWith(i18n: unknown): Record<string, unknown> {
    return {
      name: 'demo',
      org: 'test-org',
      domain: 'test.dev',
      i18n,
      components: [],
      databases: [],
    };
  }

  it('reads a well-formed block verbatim', async () => {
    const i18n = { defaultLocale: 'de', locales: ['de', 'en', 'pt-BR'] };
    writeSpec(specWith(i18n));

    expect((await readManifest(tmpRoot)).spec.i18n).toEqual(i18n);
  });

  // The load-bearing tolerance: every project scaffolded before the i18n
  // contract has no `i18n` key, and the doctor must still be able to check it.
  it('reads an absent block as the single-locale default', async () => {
    writeSpec({
      name: 'demo',
      org: 'test-org',
      domain: 'test.dev',
      components: [],
      databases: [],
    });

    expect((await readManifest(tmpRoot)).spec.i18n).toEqual({
      defaultLocale: 'en',
      locales: ['en'],
    });
  });

  it('does not backfill an empty locales array', async () => {
    writeSpec(specWith({ defaultLocale: 'en', locales: [] }));

    expect((await readManifest(tmpRoot)).spec.i18n).toEqual({
      defaultLocale: 'en',
      locales: [],
    });
  });

  it('does not drop a non-string locale entry', async () => {
    writeSpec(specWith({ defaultLocale: 'en', locales: ['en', 42, ''] }));

    expect((await readManifest(tmpRoot)).spec.i18n.locales).toEqual(['en', '42', '']);
  });

  it('does not invent a defaultLocale for a present block that omits one', async () => {
    writeSpec(specWith({ locales: ['de', 'en'] }));

    expect((await readManifest(tmpRoot)).spec.i18n).toEqual({
      defaultLocale: '',
      locales: ['de', 'en'],
    });
  });

  it('does not hand out the DEFAULT_I18N locales array itself', async () => {
    writeSpec({
      name: 'demo',
      org: 'test-org',
      domain: 'test.dev',
      components: [],
      databases: [],
    });

    expect((await readManifest(tmpRoot)).spec.i18n.locales).not.toBe(DEFAULT_I18N.locales);
  });
});
