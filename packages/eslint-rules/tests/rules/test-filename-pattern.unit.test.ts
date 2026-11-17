/**
 * Tests for test-filename-pattern rule
 */

import { RuleTester } from 'eslint';

import rule from '../../dist/plugin/rules/test-filename-pattern.js';

const ruleTester = new RuleTester({
  languageOptions: {
    ecmaVersion: 2022,
    sourceType: 'module',
  },
});

// Helper to create test cases with filenames
const createTestCase = (filename: string, code = 'const x = 1;') => ({
  code,
  filename,
});

ruleTester.run('test-filename-pattern', rule, {
  valid: [
    // Valid test files - all 4 types
    createTestCase('/project/user-service.unit.test.ts'),
    createTestCase('/project/api-integration.integration.test.js'),
    createTestCase('/project/login-flow.e2e.test.ts'),
    createTestCase('/project/homepage.vrt.test.ts'),

    // Complex valid names
    createTestCase('/project/deeply-nested-component.unit.test.ts'),
    createTestCase('/project/auth-service-with-cache.integration.test.js'),
    createTestCase('/project/multi-step-user-journey.e2e.test.ts'),
    createTestCase('/project/responsive-layout-mobile.vrt.test.ts'),

    // Non-test files (should be ignored)
    createTestCase('/project/src/index.ts'),
    createTestCase('/project/components/Button.tsx'),
    createTestCase('/project/utils/helpers.js'),
    createTestCase('/project/config/database.ts'),

    // Edge case: files with 'test' in the name but not test files
    createTestCase('/project/src/testUtils.ts'),
    createTestCase('/project/components/TestComponent.tsx'),
  ],

  invalid: [
    // Missing test type
    {
      ...createTestCase('/project/user-service.test.ts'),
      errors: [
        {
          messageId: 'badName',
          data: {
            name: 'user-service.test.ts',
            pattern: '^.+\\.(unit|integration|e2e|vrt)\\.test\\.(ts|js)$',
          },
        },
      ],
    },

    // Wrong suffix (.spec instead of .test)
    {
      ...createTestCase('/project/api.spec.ts'),
      errors: [
        {
          messageId: 'specForbidden',
          data: { name: 'api.spec.ts' },
        },
      ],
    },

    // Spec with valid pattern otherwise
    {
      ...createTestCase('/project/user-service.unit.spec.ts'),
      errors: [
        {
          messageId: 'specForbidden',
          data: { name: 'user-service.unit.spec.ts' },
        },
      ],
    },

    // Invalid test type
    {
      ...createTestCase('/project/login.component.test.ts'),
      errors: [
        {
          messageId: 'badName',
          data: {
            name: 'login.component.test.ts',
            pattern: '^.+\\.(unit|integration|e2e|vrt)\\.test\\.(ts|js)$',
          },
        },
      ],
    },

    // Missing file extension in pattern
    {
      ...createTestCase('/project/user-service.unit.test'),
      errors: [
        {
          messageId: 'badName',
          data: {
            name: 'user-service.unit.test',
            pattern: '^.+\\.(unit|integration|e2e|vrt)\\.test\\.(ts|js)$',
          },
        },
      ],
    },

    // Wrong file extension
    {
      ...createTestCase('/project/user-service.unit.test.py'),
      errors: [
        {
          messageId: 'badName',
          data: {
            name: 'user-service.unit.test.py',
            pattern: '^.+\\.(unit|integration|e2e|vrt)\\.test\\.(ts|js)$',
          },
        },
      ],
    },

    // Note: Files like 'mixed.unit.integration.test.ts' are actually valid
    // because they end with a valid pattern (.integration.test.ts)
    // The earlier 'unit' is just part of the descriptive filename
  ],
});

// Test with custom pattern override
const customRuleTester = new RuleTester({
  languageOptions: {
    ecmaVersion: 2022,
    sourceType: 'module',
  },
});

customRuleTester.run('test-filename-pattern with custom pattern', rule, {
  valid: [
    // Custom pattern allows only unit and integration
    {
      ...createTestCase('/project/user-service.unit.test.ts'),
      options: [{ pattern: '^.+\\.(unit|integration)\\.test\\.(ts|js)$' }],
    },
    {
      ...createTestCase('/project/api.integration.test.js'),
      options: [{ pattern: '^.+\\.(unit|integration)\\.test\\.(ts|js)$' }],
    },

    // Non-test files still ignored
    {
      ...createTestCase('/project/src/index.ts'),
      options: [{ pattern: '^.+\\.(unit|integration)\\.test\\.(ts|js)$' }],
    },
  ],

  invalid: [
    // E2E should now be invalid with custom pattern
    {
      ...createTestCase('/project/login-flow.e2e.test.ts'),
      options: [{ pattern: '^.+\\.(unit|integration)\\.test\\.(ts|js)$' }],
      errors: [
        {
          messageId: 'badName',
          data: {
            name: 'login-flow.e2e.test.ts',
            pattern: '^.+\\.(unit|integration)\\.test\\.(ts|js)$',
          },
        },
      ],
    },

    // Spec files still forbidden regardless of custom pattern
    {
      ...createTestCase('/project/user-service.unit.spec.ts'),
      options: [{ pattern: '^.+\\.(unit|integration)\\.test\\.(ts|js)$' }],
      errors: [
        {
          messageId: 'specForbidden',
          data: { name: 'user-service.unit.spec.ts' },
        },
      ],
    },
  ],
});
