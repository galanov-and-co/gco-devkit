import { defineConfig, devices } from '@playwright/test';

const PORT = 6106;

/** What the components do, tested on the built Storybook (`pnpm visual:build`). */
export default defineConfig({
  testDir: 'src',
  testMatch: '**/*.e2e.test.ts',
  forbidOnly: true,
  reporter: 'list',
  use: { ...devices['Desktop Chrome'], baseURL: `http://127.0.0.1:${PORT}` },
  webServer: {
    command: `vite preview --outDir storybook-static --host 127.0.0.1 --port ${PORT} --strictPort`,
    url: `http://127.0.0.1:${PORT}/index.json`,
  },
});
