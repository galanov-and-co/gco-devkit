/**
 * `@typescript-eslint/consistent-type-imports` against the mobile template's TSX, read for the automatic JSX runtime
 * that a generated mobile app compiles with (`jsx: react-jsx`, from `expo/tsconfig.base`).
 *
 * From typescript-eslint 8.74.0 the parser takes that runtime from the project and stops counting JSX as a use of a
 * default `React` import, so an import of `React` used only as a type is reported. `lint:templates` and the
 * acceptance suite link `@galanov-and-co/config-eslint` from this checkout, and a linked package resolves its
 * `typescript-eslint` peer from this checkout too, not from the scaffold catalog: when the two versions differ,
 * neither gate parses the template as a generated project does. Setting `jsxPragma: null` here gives every
 * typescript-eslint version the generated project's reading, on this package's own `pnpm test`.
 */

import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';

import { Linter } from 'eslint';
import tseslint from 'typescript-eslint';
import { describe, expect, it } from 'vitest';

const MOBILE = path.resolve(import.meta.dirname, '../templates/components/mobile');

const linter = new Linter({ configType: 'flat' });
const config: Linter.Config[] = [
  {
    files: ['**/*.tsx'],
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: { ecmaFeatures: { jsx: true }, jsxPragma: null, sourceType: 'module' },
    },
    plugins: { '@typescript-eslint': tseslint.plugin },
    linterOptions: { reportUnusedDisableDirectives: 'off' },
    // A React import JSX alone used before is now a type-only import or, used by nothing else, an unused one.
    // config-eslint takes no-unused-vars from `recommendedTypeChecked`, with its default options.
    rules: {
      '@typescript-eslint/consistent-type-imports': 'error',
      '@typescript-eslint/no-unused-vars': 'error',
    },
  },
];

const RULES = new Set([
  '@typescript-eslint/consistent-type-imports',
  '@typescript-eslint/no-unused-vars',
]);

/** The two rules' findings, by line: the template's other directives name rules this config does not load. */
function lint(source: string, filename: string): string[] {
  return linter
    .verify(source, config, { filename })
    .filter((m) => m.ruleId !== null && RULES.has(m.ruleId))
    .map((m) => `${String(m.line)} ${m.message}`);
}

const files = (await readdir(MOBILE, { recursive: true }))
  .filter((file) => file.endsWith('.tsx') && !file.split(path.sep).includes('node_modules'))
  .sort();

describe('the mobile template TSX under the automatic JSX runtime', () => {
  it('reads every TSX file the mobile template ships', () => {
    expect(files.length).toBeGreaterThan(10);
    expect(files).toContain(
      path.join('src', 'components', 'ui', 'gluestack-ui-provider', 'index.tsx'),
    );
  });

  it('reports a React import used only as a type, which JSX alone does not use', () => {
    const source =
      "import React, { useEffect } from 'react';\n\n" +
      'export function A(): React.ReactNode {\n  useEffect(() => undefined, []);\n  return <div />;\n}\n';
    expect(lint(source, path.join(MOBILE, 'fixture.tsx'))).toEqual([
      '1 Imports "React" are only used as type.',
    ]);
  });

  it('reports a React import used only by JSX as unused', () => {
    const source = "import React from 'react';\n\nexport const A = () => <div />;\n";
    expect(lint(source, path.join(MOBILE, 'fixture.tsx'))).toEqual([
      "1 'React' is defined but never used.",
    ]);
  });

  it.each(files)(
    '%s imports a type with `import type` and no React import for JSX',
    async (file) => {
      const target = path.join(MOBILE, file);
      expect(lint(await readFile(target, 'utf8'), target)).toEqual([]);
    },
  );
});
