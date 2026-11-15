import { afterEach, describe, expect, it, vi } from 'vitest';

const hoisted = vi.hoisted(() => ({
  reserve: vi.fn<(builder: string) => Promise<void>>(),
}));

vi.mock('./build-cache.js', () => ({
  BUILDX_BUILDER_ENV: 'BUILDX_BUILDER',
  reserveDiskForImageFile: hoisted.reserve,
}));
vi.mock('../../../start-stack/src/compose-bake-workaround.js', () => ({
  readComposeShortVersion: () => '5.6.1',
  bakeWorkaroundEnv: () => ({ BUILDX_BAKE_ENTITLEMENTS_FS: '0' }),
}));

const { composeBuildEnv } = await import('./compose-build-env.js');

afterEach(() => {
  vi.unstubAllEnvs();
  hoisted.reserve.mockReset();
});

describe('composeBuildEnv', () => {
  it("checks the Docker disk for the run's builder before every build", async () => {
    vi.stubEnv('BUILDX_BUILDER', 'gco-acceptance-aaaaaa-33-1000');
    hoisted.reserve.mockResolvedValue(undefined);
    expect(await composeBuildEnv()).toEqual({ BUILDX_BAKE_ENTITLEMENTS_FS: '0' });
    expect(hoisted.reserve).toHaveBeenCalledWith('gco-acceptance-aaaaaa-33-1000');
  });

  it('fails the build when the disk check fails', async () => {
    vi.stubEnv('BUILDX_BUILDER', 'gco-acceptance-aaaaaa-33-1000');
    hoisted.reserve.mockRejectedValue(new Error('need 30 GB free on the Docker disk, have 12 GB'));
    await expect(composeBuildEnv()).rejects.toThrow('need 30 GB free');
  });

  it('checks nothing without a builder', async () => {
    vi.stubEnv('BUILDX_BUILDER', undefined);
    await composeBuildEnv();
    expect(hoisted.reserve).not.toHaveBeenCalled();
  });
});
