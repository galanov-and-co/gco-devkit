// noinspection ES6PreferShortImport

import { defineConfig } from 'vitest/config';

import { createWorkersTestConfig } from './tests/helpers/vitest-helpers.ts';
import { createWorkersRuntimeConfig } from './tests/helpers/vitest-runtime-helpers.ts';

const runtimeConfig = await createWorkersRuntimeConfig({
  projectRoot: import.meta.dirname,
  withHosts: true,
});
const workersTestConfig = createWorkersTestConfig({
  include: ['**/*.integration.test.ts'],
  testTimeout: 15000,
  reportsDirectory: './.integration-tests',
  passWithNoTests: true,
});

export default defineConfig({
  ...runtimeConfig,
  ...workersTestConfig,
  test: {
    ...workersTestConfig.test,
    // Builds each bound Durable Object host's script, which the pool runs as an auxiliary worker.
    globalSetup: ['./tests/helpers/host-workers-setup.ts'],
    // Hybrid error model intentionally rethrows unexpected exceptions.
    // Ignore only the dedicated probe error used by integration tests.
    onUnhandledError(error) {
      if (error.name === 'NativeRethrowProbeError' && error.message === 'native-rethrow-probe') {
        return false;
      }
    },
  },
});
