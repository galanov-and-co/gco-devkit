import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { NoUnexpectedSkips } from '@galanov-and-co/vitest-no-skips';
import { defineConfig } from 'vitest/config';

import { coreAlias, recordingsEnv } from './vitest.core.js';

// The live tier (`pnpm test:live`): the real vendor, never in CI. `pool: 'forks'` because the workspace cases change
// the cwd; one file at a time. No `coverage` block. The reporters live here, so a command never passes one: a CLI
// `--reporter` would replace them and drop `NoUnexpectedSkips`, which has no allowlist, so a skipped live case fails
// the run by name.
const eventLogDir = mkdtempSync(join(tmpdir(), 'agent-live-events-'));
console.log(`live event log dir: ${eventLogDir}`);

export default defineConfig({
  resolve: { alias: coreAlias },
  test: {
    environment: 'node',
    include: ['tests/live/**/*.live.test.ts'],
    passWithNoTests: false,
    pool: 'forks',
    fileParallelism: false,
    testTimeout: 300_000,
    hookTimeout: 300_000,
    setupFiles: ['../agent/tests/live/setup.ts'],
    env: { ...recordingsEnv, AGENT_LIVE_EVENT_LOG_DIR: eventLogDir },
    reporters: [
      'default',
      new NoUnexpectedSkips(),
      ['json', { outputFile: process.env['AGENT_LIVE_REPORT'] }],
    ],
  },
});
