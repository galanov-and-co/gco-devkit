import { createTsConfig, createTestConfig, prettierConfig } from '@galanov-and-co/config-eslint';
import local from '@galanov-and-co/eslint-rules';
import { defineConfig } from 'eslint/config';
import globals from 'globals';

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
    ignores: ['node_modules', 'dist', 'tests/fixtures/**'],
  },

  {
    ...withEslintTsConfig(createTsConfig(globals.node, import.meta.dirname)),
    files: ['**/*.ts'],
    ignores: ['tests/**'],
  },

  {
    ...withEslintTsConfig(createTestConfig(local, globals.node, import.meta.dirname)),
    files: ['tests/**/*.ts'],
  },

  prettierConfig,
]);
