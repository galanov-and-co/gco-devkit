import {
  baseJsConfig,
  createTsConfig,
  createTestConfig,
  prettierConfig,
} from '@galanov-and-co/config-eslint';
import rules from '@galanov-and-co/eslint-rules';
import { defineConfig } from 'eslint/config';
import globals from 'globals';

export default defineConfig([
  {
    ignores: ['dist', 'coverage', 'node_modules', '.wrangler', 'src/generated'],
  },

  // ============================================================================
  // Node.js Scripts (build scripts, config files)
  // ============================================================================
  {
    ...baseJsConfig,
    files: ['scripts/**/*.js', '*.config.ts', '*.config.js'],
  },

  // ============================================================================
  // Worker Source Code (runs in Cloudflare Workers V8 isolate)
  // ============================================================================
  {
    ...createTsConfig(globals.serviceworker, import.meta.dirname),
    files: ['src/**/*.ts'],
  },

  // ============================================================================
  // Architecture enforcement (local plugin rules)
  // ============================================================================
  {
    files: ['src/**/*.ts'],
    plugins: { local: rules },
    rules: {
      'local/schema-ownership': [
        'error',
        {
          schemaPackage: '@d1/main/schema',
          // allowBareImport: ['module-name'] -- add modules here if they need bare schema access
          exemptDirs: ['middleware'],
        },
      ],
      'local/require-d1-session': [
        'error',
        {
          exemptFiles: ['middleware/d1-session', '.test.ts'],
        },
      ],
    },
  },

  // ============================================================================
  // Test Files (run in vitest-pool-workers, simulates Workers environment)
  // ============================================================================
  {
    ...createTestConfig(rules, globals.serviceworker, import.meta.dirname, {
      '@typescript-eslint/no-unsafe-argument': 'off', // cloudflare:test types use `any` in places (e.g. EventContext)
    }),
    files: ['tests/**/*.ts'],
  },

  // Prettier last to disable conflicting rules
  prettierConfig,
]);
