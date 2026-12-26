import { defineConfig, devices } from '@playwright/test';

import type { StoryOptions } from './tests/story-test.ts';

const PORT = Number(process.env['PREVIEW_PORT'] || 6117);
const browsers = {
  chromium: 'Desktop Chrome',
  firefox: 'Desktop Firefox',
  webkit: 'Desktop Safari',
} as const;

/** Every test runs in three browsers and both text directions, on the built Storybook. */
export default defineConfig<StoryOptions>({
  testMatch: '**/*.e2e.test.ts',
  fullyParallel: true,
  workers: Number(process.env['PLAYWRIGHT_WORKERS'] || 3),
  forbidOnly: true,
  reporter: 'list',
  use: { baseURL: `http://127.0.0.1:${PORT}` },
  webServer: {
    command: `vite preview --outDir storybook-static --host 127.0.0.1 --port ${PORT} --strictPort`,
    url: `http://127.0.0.1:${PORT}/index.json`,
  },
  projects: Object.entries(browsers).flatMap(([name, device]) =>
    (['ltr', 'rtl'] as const).map((direction) => ({
      name: `${name}-${direction}`,
      use: { ...devices[device], direction },
    })),
  ),
});
