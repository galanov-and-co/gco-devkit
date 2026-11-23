import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createProject } from './create.js';
import { refuseUnexpectedProject } from './manifest/check.js';

vi.mock('./manifest/check.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./manifest/check.js')>()),
  refuseUnexpectedProject: vi.fn(() => Promise.reject(new Error('the project check refused this output'))),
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
    const targetDir = path.join(tmpDir, 'app');

    await expect(
      createProject({
        projectName: 'app',
        org: 'test-org',
        domain: 'app.test',
        targetDir,
        components: {},
        databases: {},
        install: false,
        git: false,
        seedWiki: false,
      }),
    ).rejects.toThrow('the project check refused this output');

    expect(vi.mocked(refuseUnexpectedProject).mock.calls[0]?.[0]).toBe(targetDir);
  });
});
