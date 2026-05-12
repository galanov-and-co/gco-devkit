import type { ViteUserConfig } from 'vitest/config';

interface CoverageThresholds {
  branches: number;
  functions: number;
  lines: number;
  statements: number;
}

export interface FrontendTestConfigOptions {
  include: string[];
  setupFiles?: string[];
  testTimeout?: number;
  reportsDirectory: string;
  coverageThresholds?: CoverageThresholds;
  coverageExclude?: string[];
}

export function createFrontendTestConfig(options: FrontendTestConfigOptions): ViteUserConfig {
  return {
    test: {
      environment: 'jsdom',
      include: options.include,
      setupFiles: options.setupFiles,
      coverage: {
        provider: 'istanbul',
        reporter: ['text', 'json', 'html'],
        reportsDirectory: options.reportsDirectory,
        include: ['src/**/*'],
        exclude: [
          'src/**/*.test.ts',
          'src/**/*.test.tsx',
          'src/**/*.spec.ts',
          'src/**/*.spec.tsx',
          'src/**/*.d.ts',
          ...(options.coverageExclude ?? []),
        ],
        ...(options.coverageThresholds && { thresholds: options.coverageThresholds }),
      },
      testTimeout: options.testTimeout ?? 10000,
      globals: true,
    },
  };
}
