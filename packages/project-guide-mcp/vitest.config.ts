import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

// The MCP server tests require a project with a docs/ directory.
// When running tests within gco-devkit itself, look for a sibling project
// that has docs/ (e.g. the consuming template project during local development).
// The VITEST_PROJECT_ROOT env var can override this for CI or other environments.
function findTestProjectRoot(): string {
  if (process.env['VITEST_PROJECT_ROOT']) {
    return process.env['VITEST_PROJECT_ROOT'];
  }
  // Use the config file's own directory to derive the gco-devkit parent
  const configDir = fileURLToPath(new URL('.', import.meta.url));
  // configDir: .../gco-devkit/packages/project-guide-mcp/
  // gco-devkit root: configDir/../..
  // parent of gco-devkit: configDir/../../..
  const parentOfGcoDevkit = resolve(configDir, '..', '..', '..');
  const siblings = ['new-project-template'];
  for (const sibling of siblings) {
    const candidate = join(parentOfGcoDevkit, sibling);
    if (existsSync(join(candidate, 'docs'))) {
      return candidate;
    }
  }
  // Fallback to cwd
  return process.cwd();
}

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    testTimeout: 10000,
    fileParallelism: false,
    env: {
      VITEST_PROJECT_ROOT: findTestProjectRoot(),
    },
    coverage: {
      provider: 'istanbul',
      include: ['lib/**/*.ts', 'tools/**/*.ts'],
      thresholds: {
        lines: 90,
        functions: 90,
        branches: 90,
        statements: 90,
      },
    },
  },
});
