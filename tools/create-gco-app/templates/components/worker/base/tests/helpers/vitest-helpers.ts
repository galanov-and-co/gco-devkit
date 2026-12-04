import type { ViteUserConfig } from 'vitest/config';

interface CoverageThresholds {
  branches: number;
  functions: number;
  lines: number;
  statements: number;
}

export interface WorkersTestConfigOptions {
  include: string[];
  testTimeout?: number;
  reportsDirectory: string;
  coverageThresholds?: CoverageThresholds;
  coverageExclude?: string[];
  passWithNoTests?: boolean;
}

export function createWorkersTestConfig(options: WorkersTestConfigOptions): ViteUserConfig {
  return {
    test: {
      include: options.include,
      exclude: ['node_modules/**/*'],
      passWithNoTests: options.passWithNoTests ?? false,
      coverage: {
        provider: 'istanbul',
        reporter: ['text', 'json', 'html'],
        reportsDirectory: options.reportsDirectory,
        include: ['src/**/*'],
        exclude: [
          'src/**/*.test.ts',
          'src/**/*.spec.ts',
          'src/**/*.d.ts',
          'src/**/types.ts',
          ...(options.coverageExclude ?? []),
        ],
        ...(options.coverageThresholds && { thresholds: options.coverageThresholds }),
      },
      testTimeout: options.testTimeout ?? 10000,
      globals: true,
    },
  };
}
