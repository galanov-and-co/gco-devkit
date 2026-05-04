# @galanov-and-co/config-playwright

Shared Playwright configuration for E2E and VRT test suites across the monorepo.

## Exports

| Export | Type | Description |
|--------|------|-------------|
| `VIEWPORT_DESKTOP` | constant | Desktop viewport: 1280x800 |
| `VIEWPORT_MOBILE` | constant | Mobile viewport: 390x844 |
| `TIMEOUTS` | constant | Timeout defaults per suite type (ms) |
| `createReporters(suiteName)` | factory | Standard HTML + list reporter config |
| `createBaseConfig(baseURL)` | factory | Shared `use` config block (locale, timezone, screenshot, video, trace) |
| `desktopChromium(devices, overrides?)` | factory | Desktop Chromium project preset |
| `mobileChromium(devices, overrides?)` | factory | Mobile Chromium (Pixel 7) project preset |

## Usage

**`package.json`** (consuming workspace):

```json
{
  "devDependencies": {
    "@galanov-and-co/config-playwright": "latest",
    "@playwright/test": "^1.0.0"
  }
}
```

**Extending in a Playwright config:**

```ts
import { defineConfig, devices } from '@playwright/test';
import {
  createBaseConfig,
  createReporters,
  desktopChromium,
  mobileChromium,
  TIMEOUTS,
} from '@galanov-and-co/config-playwright';

const BASE_URL = process.env['BASE_URL'] ?? 'http://localhost:3000';

export default defineConfig({
  testMatch: '**/*.e2e.test.{ts,js}',
  timeout: TIMEOUTS.e2eTest,
  expect: { timeout: TIMEOUTS.expect },
  forbidOnly: !!process.env['CI'],
  retries: process.env['CI'] ? 2 : 0,
  workers: process.env['CI'] ? 2 : 1,
  reporter: createReporters('e2e'),
  outputDir: '.e2e/test-artifacts',
  use: {
    ...createBaseConfig(BASE_URL),
    navigationTimeout: TIMEOUTS.navigation,
  },
  projects: [desktopChromium(devices), mobileChromium(devices)],
});
```

## First Publish

To publish the initial version, run from this directory:

```bash
pnpm publish --no-git-checks
```
