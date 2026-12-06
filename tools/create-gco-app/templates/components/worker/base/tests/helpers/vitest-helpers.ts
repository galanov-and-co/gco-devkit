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
      onUnhandledError: isRemoteError,
    },
  };
}

/**
 * Keeps an error a Durable Object threw to its caller out of vitest's unhandled errors: the vitest pool reports each
 * such error (`remote: true`, or `durableObjectReset: true` from a failed start) beside the rejection the caller
 * awaits, and a caller that does not await it leaves an unhandled rejection of its own, which vitest still counts.
 */
export function isRemoteError(error: unknown): boolean | void {
  if (typeof error !== 'object' || error === null) return;
  const flags = error as { remote?: unknown; durableObjectReset?: unknown };
  if (flags.remote === true || flags.durableObjectReset === true) return false;
}
