/**
 * ESLint rule: test-filename-pattern
 *
 * Enforces strict test filename patterns and forbids .spec files
 * Pattern: ^.+\.(unit|integration|e2e|vrt)\.test\.(ts|js)$
 */

import type { Rule } from 'eslint';

import { basename } from '../../utils/path.js';

const DEFAULT_PATTERN = '^.+\\.(unit|integration|e2e|vrt)\\.test\\.(ts|js)$';

type Options = [{ pattern?: string }] | [];

interface MessageIds {
  badName: string;
  specForbidden: string;
}

const rule: Rule.RuleModule = {
  meta: {
    type: 'problem',
    docs: {
      description: 'Enforce strict test filename patterns',
      recommended: true,
    },
    fixable: undefined,
    schema: [
      {
        type: 'object',
        properties: {
          pattern: {
            type: 'string',
            description: 'Custom regex pattern for test filenames',
          },
        },
        additionalProperties: false,
      },
    ],
    messages: {
      badName: 'Test filename must match {{pattern}}. Received: {{name}}',
      specForbidden: "Use '.test' (not '.spec'). Received: {{name}}",
    } as Record<keyof MessageIds, string>,
  },

  create(context: Rule.RuleContext): Rule.RuleListener {
    const options = context.options as Options;
    const pattern = options[0]?.pattern ?? DEFAULT_PATTERN;

    return {
      'Program:exit'() {
        const physicalFilename = context.physicalFilename;
        if (!physicalFilename) {
          return; // Skip if we can't determine the filename
        }

        const name = basename(physicalFilename);

        // Early exit if this doesn't appear to be a test file
        // Look for common test file patterns: .test., .spec., or ending with .test/.spec
        const hasTestPattern =
          name.includes('.test.') ||
          name.includes('.spec.') ||
          name.endsWith('.test') ||
          name.endsWith('.spec') ||
          name.match(/\.(test|spec)\.[a-zA-Z]+$/);

        if (!hasTestPattern) {
          return;
        }

        // Forbid .spec files explicitly (any .spec pattern)
        if (name.includes('.spec') || name.endsWith('.spec')) {
          context.report({
            loc: { line: 1, column: 0 },
            messageId: 'specForbidden',
            data: { name },
          });
          return;
        }

        // Only validate test files (should already be filtered by hasTestPattern)
        const isTestFile =
          name.includes('.test.') || name.endsWith('.test') || name.match(/\.test\.[a-zA-Z]+$/);

        if (!isTestFile) {
          return;
        }

        // Test against the pattern
        // nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp.detect-non-literal-regexp -- pattern comes from ESLint rule config, not user input
        const regex = new RegExp(pattern);
        if (!regex.test(name)) {
          context.report({
            loc: { line: 1, column: 0 },
            messageId: 'badName',
            data: { name, pattern },
          });
        }
      },
    };
  },
};

export default rule;
