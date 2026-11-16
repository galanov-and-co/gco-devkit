import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';

const hoisted = vi.hoisted(() => ({
  reserve: vi.fn<(builder: string, opts?: { wait?: boolean }) => Promise<void>>(),
}));

vi.mock('./build-cache.js', () => ({
  BUILDX_BUILDER_ENV: 'BUILDX_BUILDER',
  IMAGE_FILE_HOOK_TIMEOUT_MS: 45.5 * 60_000,
  reserveDiskForImageFile: hoisted.reserve,
}));
vi.mock('../../../start-stack/src/compose-bake-workaround.js', () => ({
  readComposeShortVersion: () => '5.6.1',
  bakeWorkaroundEnv: () => ({ BUILDX_BAKE_ENTITLEMENTS_FS: '0' }),
}));

const { composeBuildEnv, reserveImageFile } = await import('./compose-build-env.js');

afterEach(() => {
  vi.unstubAllEnvs();
  hoisted.reserve.mockReset();
});

const BUILDER = 'gco-acceptance-aaaaaa-33-1000';

describe('composeBuildEnv', () => {
  it("looks once at the run's turn before every build, and never waits", async () => {
    vi.stubEnv('BUILDX_BUILDER', BUILDER);
    hoisted.reserve.mockResolvedValue(undefined);
    expect(await composeBuildEnv()).toEqual({ BUILDX_BAKE_ENTITLEMENTS_FS: '0' });
    expect(hoisted.reserve.mock.calls).toEqual([[BUILDER, { wait: false }]]);
  });

  it('fails the build when the check fails', async () => {
    vi.stubEnv('BUILDX_BUILDER', BUILDER);
    hoisted.reserve.mockRejectedValue(new Error('need 30 GB free on the Docker disk, have 12 GB'));
    await expect(composeBuildEnv()).rejects.toThrow('need 30 GB free');
  });

  it('checks nothing without a builder', async () => {
    vi.stubEnv('BUILDX_BUILDER', undefined);
    await composeBuildEnv();
    await reserveImageFile();
    expect(hoisted.reserve).not.toHaveBeenCalled();
  });
});

describe('reserveImageFile', () => {
  it("waits for the run's turn: the check's default", async () => {
    vi.stubEnv('BUILDX_BUILDER', BUILDER);
    hoisted.reserve.mockResolvedValue(undefined);
    await reserveImageFile();
    expect(hoisted.reserve.mock.calls).toEqual([[BUILDER]]);
  });
});

describe('every image file takes its turn in a hook of its own', () => {
  const testsDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'tests');
  const builds = readdirSync(testsDir)
    .filter((name) => name.endsWith('.acceptance.test.ts'))
    .map((name) => ({ name, text: readFileSync(path.join(testsDir, name), 'utf-8') }))
    .filter(({ text }) => /\b(composeBuildEnv|startLiveStack)\(/.test(text));

  it('finds the image files', () => {
    expect(builds.map(({ name }) => name).sort()).toEqual([
      'run-dev-image-start.acceptance.test.ts',
      'run-e2e-checks.acceptance.test.ts',
      'run-postgres-database.acceptance.test.ts',
    ]);
  });

  it.each(builds.map(({ name, text }) => [name, text]))(
    '%s calls reserveImageFile in a beforeAll with IMAGE_FILE_HOOK_TIMEOUT_MS',
    (_name, text) => {
      expect(text).toMatch(
        /beforeAll\(async \(\) => \{\n\s+if \(!skip\) await reserveImageFile\(\);\n\s+\}, IMAGE_FILE_HOOK_TIMEOUT_MS\);/,
      );
    },
  );
});
