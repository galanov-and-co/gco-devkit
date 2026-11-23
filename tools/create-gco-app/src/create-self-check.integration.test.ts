import { rmSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createProject } from './create.js';
import { refuseUnexpectedProject } from './manifest/check.js';

// The last step before the self-check loses a directory the manifest records, so the real check has a real mismatch.
vi.mock('./manifest/check.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./manifest/check.js')>();
  return { ...actual, refuseUnexpectedProject: vi.fn(actual.refuseUnexpectedProject) };
});

vi.mock('./i18n/product.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./i18n/product.js')>()),
  dropUnshippedLanguages: vi.fn((dir: string) => rmSync(path.join(dir, 'edge/workers/api'), { recursive: true })),
  syncProduct: vi.fn(),
}));

describe('create — self-check', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await mkdtemp(path.join(tmpdir(), 'cga-self-check-'));
  });

  afterEach(async () => {
    await rm(tmpDir, { recursive: true, force: true });
  });

  it('runs the project check on its own output, and fails when it refuses', async () => {
    await expect(
      createProject({
        projectName: 'app',
        org: 'test-org',
        domain: 'app.test',
        targetDir: path.join(tmpDir, 'app'),
        components: { worker: ['api', 'second'] },
        databases: { d1: ['main'] },
        install: false,
        git: false,
        seedWiki: false,
      }),
    ).rejects.toThrow('Component "worker/api" records path "edge/workers/api", which is not a directory.');

    // Once, on the finished tree: the components `create` adds on the way there are not checked half-built.
    expect(vi.mocked(refuseUnexpectedProject)).toHaveBeenCalledTimes(1);
  });
});
