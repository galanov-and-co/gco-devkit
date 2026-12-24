import { defineConfig, devices } from '@playwright/test';

/**
 * The package's visual check: `tests/vrt/page.html`, which renders every class and state, served as static files from
 * the package root. Run only through `pnpm vrt:check` and `pnpm vrt:update`, which run it in the pinned vrt-runner
 * image under linux/amd64, as the caller, so the baselines match one renderer.
 */
const PORT = Number(process.env['PREVIEW_PORT'] || 4410);

export default defineConfig({
  testDir: '.',
  testMatch: '*.vrt.test.mjs',
  forbidOnly: !!process.env['CI'],
  // Never write a baseline on a check: a missing one fails. `vrt:update` passes --update-snapshots.
  updateSnapshots: 'none',
  retries: 0,
  workers: 1,
  reporter: 'list',
  outputDir: '.vrt/test-artifacts',
  use: { baseURL: `http://localhost:${PORT}`, colorScheme: 'light' },
  projects: [
    {
      name: 'desktop',
      use: { ...devices['Desktop Chrome'], viewport: { width: 1280, height: 720 } },
    },
    {
      name: 'mobile',
      use: { ...devices['Desktop Chrome'], viewport: { width: 375, height: 667 } },
    },
  ],
  // The `serve` binary is baked into the vrt-runner image.
  webServer: {
    command: `serve -l ${PORT} --no-clipboard --no-port-switching .`,
    cwd: '../..',
    port: PORT,
    timeout: 60_000,
    reuseExistingServer: !process.env['CI'],
  },
});
