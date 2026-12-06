import { describe, expect, it } from 'vitest';

import { aliasImports, importSpecifiers, moduleImports, type SourceFile } from './import-scan';

const DOMAINS = new Set(['example', 'billing']);

describe('importSpecifiers', () => {
  it('reads an import wrapped over several lines', () => {
    const content = "import {\n  addItem,\n  listItems,\n} from '#/example/index.js';\n";
    expect(importSpecifiers(content)).toEqual(['#/example/index.js']);
  });

  it('reads a side-effect import', () => {
    expect(importSpecifiers("import '#/billing/setup.js';\n")).toEqual(['#/billing/setup.js']);
  });

  it('reads an `export … from` re-export, a type import and a namespace re-export', () => {
    const content =
      "export { addItem } from '#/example/index.js';\nimport type { Env } from '#/env.js';\nexport * from './x.js';\n";
    expect(importSpecifiers(content)).toEqual(['#/example/index.js', '#/env.js', './x.js']);
  });

  it('reads no import inside a comment, and no dynamic import', () => {
    const content =
      "// import { a } from '@/example';\n/* export * from '@/billing'; */\nconst m = import('@/x');\n";
    expect(importSpecifiers(content)).toEqual([]);
  });
});

describe('moduleImports', () => {
  const scan = (...files: SourceFile[]) => moduleImports(files, DOMAINS);

  it('reads a file directly under src/ as no module, and a #/ barrel as no deep import', () => {
    expect(
      scan({ path: 'tenant.ts', content: "import { addItem } from '#/example/index.js';\n" }),
    ).toEqual([
      { sourceModule: '', sourceFile: 'tenant.ts', targetModule: 'example', isDeepImport: false },
    ]);
  });

  it('reads a #/ import past a module barrel as a deep import', () => {
    expect(
      scan({
        path: 'billing/charge.ts',
        content: "import { item } from '#/example/repository.js';\n",
      }),
    ).toEqual([
      {
        sourceModule: 'billing',
        sourceFile: 'billing/charge.ts',
        targetModule: 'example',
        isDeepImport: true,
      },
    ]);
  });

  it('reads @/ the same way: the module is the barrel, a path under it a deep import', () => {
    expect(
      scan({
        path: 'billing/a.ts',
        content: "import { a } from '@/example';\nimport { b } from '@/example/utils';\n",
      }),
    ).toEqual([
      {
        sourceModule: 'billing',
        sourceFile: 'billing/a.ts',
        targetModule: 'example',
        isDeepImport: false,
      },
      {
        sourceModule: 'billing',
        sourceFile: 'billing/a.ts',
        targetModule: 'example',
        isDeepImport: true,
      },
    ]);
  });

  it('records both directions of a cycle, a multi-line import and a re-export included', () => {
    const entries = scan(
      { path: 'example/index.ts', content: "export {\n  charge,\n} from '#/billing/index.js';\n" },
      { path: 'billing/index.ts', content: "import '#/example/index.js';\n" },
    );
    expect(entries.map((e) => `${e.sourceModule}->${e.targetModule}`)).toEqual([
      'example->billing',
      'billing->example',
    ]);
  });

  it('skips a root file and a module the worker does not have', () => {
    expect(
      scan({
        path: 'example/a.ts',
        content: "import { Env } from '#/env.js';\nimport '#/ghost/index.js';\n",
      }),
    ).toEqual([]);
  });
});

describe('aliasImports', () => {
  it('names every @/ import, in a file directly under src/ and in a module', () => {
    expect(
      aliasImports([
        { path: 'object-shell.ts', content: "import type { Env } from '@/env';\n" },
        {
          path: 'example/index.ts',
          content: "export {\n  a,\n} from '@/billing';\nimport '#/env.js';\n",
        },
      ]),
    ).toEqual([
      { file: 'object-shell.ts', specifier: '@/env' },
      { file: 'example/index.ts', specifier: '@/billing' },
    ]);
  });
});
