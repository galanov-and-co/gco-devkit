import { createTsConfig, createTestConfig, prettierConfig } from '@galanov-and-co/config-eslint';
import local from '@galanov-and-co/eslint-rules';
import { defineConfig } from 'eslint/config';
import globals from 'globals';

/** Override parserOptions to use explicit tsconfig.eslint.json instead of projectService. */
function withEslintTsConfig(base) {
  return {
    ...base,
    languageOptions: {
      ...base.languageOptions,
      parserOptions: {
        projectService: false,
        project: './tsconfig.eslint.json',
        tsconfigRootDir: import.meta.dirname,
      },
    },
  };
}

export default defineConfig([
  {
    ignores: ['node_modules', 'dist'],
  },

  // Source files
  {
    ...withEslintTsConfig(createTsConfig(globals.node, import.meta.dirname)),
    files: ['**/*.ts'],
    ignores: ['tests/**'],
  },

  // Test files
  {
    ...withEslintTsConfig(createTestConfig(local, globals.node, import.meta.dirname)),
    files: ['tests/**/*.ts'],
  },

  // Prettier last to disable conflicting rules
  prettierConfig,
]);
