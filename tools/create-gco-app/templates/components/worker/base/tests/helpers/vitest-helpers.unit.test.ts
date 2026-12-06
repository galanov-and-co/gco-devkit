import { describe, it, expect } from 'vitest';

import { createWorkersTestConfig, isRemoteError } from './vitest-helpers';
import type { WorkersTestConfigOptions } from './vitest-helpers';

describe('createWorkersTestConfig', () => {
  it('should return standard vitest UserConfig without poolOptions', () => {
    const options: WorkersTestConfigOptions = {
      include: ['**/*.unit.test.ts'],
      reportsDirectory: './.unit-tests',
    };

    const config = createWorkersTestConfig(options);

    // no poolOptions — the cloudflareTest() plugin carries the Workers config
    expect(config).not.toHaveProperty('poolOptions');
    expect(config.test).toBeDefined();
  });

  it('should set include pattern from options', () => {
    const options: WorkersTestConfigOptions = {
      include: ['**/*.integration.test.ts'],
      reportsDirectory: './.integration-tests',
    };

    const config = createWorkersTestConfig(options);

    expect(config.test?.include).toEqual(['**/*.integration.test.ts']);
  });

  it('should use default testTimeout of 10000 when not specified', () => {
    const options: WorkersTestConfigOptions = {
      include: ['**/*.unit.test.ts'],
      reportsDirectory: './.unit-tests',
    };

    const config = createWorkersTestConfig(options);

    expect(config.test?.testTimeout).toBe(10000);
  });

  it('should use custom testTimeout when specified', () => {
    const options: WorkersTestConfigOptions = {
      include: ['**/*.integration.test.ts'],
      testTimeout: 15000,
      reportsDirectory: './.integration-tests',
    };

    const config = createWorkersTestConfig(options);

    expect(config.test?.testTimeout).toBe(15000);
  });

  it('should set coverage reportsDirectory from options', () => {
    const options: WorkersTestConfigOptions = {
      include: ['**/*.unit.test.ts'],
      reportsDirectory: './.unit-tests',
    };

    const config = createWorkersTestConfig(options);

    const coverage = config.test?.coverage as Record<string, unknown>;
    expect(coverage?.['reportsDirectory']).toBe('./.unit-tests');
  });

  it('should include coverage thresholds when provided', () => {
    const options: WorkersTestConfigOptions = {
      include: ['**/*.unit.test.ts'],
      reportsDirectory: './.unit-tests',
      coverageThresholds: { branches: 90, functions: 90, lines: 90, statements: 90 },
    };

    const config = createWorkersTestConfig(options);

    const coverage = config.test?.coverage as Record<string, unknown>;
    expect(coverage?.['thresholds']).toEqual({
      branches: 90,
      functions: 90,
      lines: 90,
      statements: 90,
    });
  });

  it('should omit coverage thresholds when not provided', () => {
    const options: WorkersTestConfigOptions = {
      include: ['**/*.unit.test.ts'],
      reportsDirectory: './.unit-tests',
    };

    const config = createWorkersTestConfig(options);

    const coverage = config.test?.coverage as Record<string, unknown>;
    expect(coverage?.['thresholds']).toBeUndefined();
  });

  it('should set globals to true', () => {
    const options: WorkersTestConfigOptions = {
      include: ['**/*.unit.test.ts'],
      reportsDirectory: './.unit-tests',
    };

    const config = createWorkersTestConfig(options);

    expect(config.test?.globals).toBe(true);
  });

  it('should include coverageExclude entries in coverage exclude list', () => {
    const options: WorkersTestConfigOptions = {
      include: ['**/*.unit.test.ts'],
      reportsDirectory: './.unit-tests',
      coverageExclude: ['src/**/repository.ts'],
    };

    const config = createWorkersTestConfig(options);

    const coverage = config.test?.coverage as Record<string, unknown>;
    const exclude = coverage?.['exclude'] as string[];
    expect(exclude).toContain('src/**/repository.ts');
  });

  it('should use empty coverageExclude when not provided', () => {
    const options: WorkersTestConfigOptions = {
      include: ['**/*.unit.test.ts'],
      reportsDirectory: './.unit-tests',
    };

    const config = createWorkersTestConfig(options);

    const coverage = config.test?.coverage as Record<string, unknown>;
    const exclude = coverage?.['exclude'] as string[];
    // Standard excludes should still be present
    expect(exclude).toContain('src/**/*.test.ts');
    expect(exclude).toContain('src/**/types.ts');
  });

  it('should disable passWithNoTests by default', () => {
    const options: WorkersTestConfigOptions = {
      include: ['**/*.unit.test.ts'],
      reportsDirectory: './.unit-tests',
    };

    const config = createWorkersTestConfig(options);

    expect(config.test?.passWithNoTests).toBe(false);
  });

  it('should set passWithNoTests when requested', () => {
    const options: WorkersTestConfigOptions = {
      include: ['**/*.integration.test.ts'],
      reportsDirectory: './.integration-tests',
      passWithNoTests: true,
    };

    const config = createWorkersTestConfig(options);

    expect(config.test?.passWithNoTests).toBe(true);
  });

  it('should keep an error a Durable Object threw to its caller out of the unhandled errors', () => {
    const config = createWorkersTestConfig({ include: ['**/*.test.ts'], reportsDirectory: './r' });
    expect(config.test?.onUnhandledError).toBe(isRemoteError);
    expect(isRemoteError(Object.assign(new Error('thrown'), { remote: true }))).toBe(false);
    expect(isRemoteError(Object.assign(new Error('reset'), { durableObjectReset: true }))).toBe(
      false,
    );
    expect(isRemoteError(new Error('local'))).toBeUndefined();
    expect(isRemoteError('thrown string')).toBeUndefined();
  });
});
