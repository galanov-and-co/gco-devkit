// The edge environment and the one place a path becomes the runtime's (the core's src/runtime-fs.ts): src/env-edge.ts
// loads no `node:` module of its own, so every file call it makes goes through the core's mapping, and it is not
// made on a runtime whose reading of a path cannot be told. The core's tests/unit/runtime-fs.unit.test.ts holds the
// mapping itself.
import { readFileSync, type lstatSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { afterEach, describe, expect, it, vi } from 'vitest';

const FILE = join(import.meta.dirname, '../../src/env-edge.ts');

describe('src/env-edge.ts', () => {
  afterEach(() => {
    vi.doUnmock('node:fs');
    vi.resetModules();
  });

  it('reaches node:fs through the core’s edge kit alone', () => {
    const imported = ts
      .createSourceFile(FILE, readFileSync(FILE, 'utf8'), ts.ScriptTarget.Latest, true)
      .statements.filter(ts.isImportDeclaration)
      .map((each) => each.moduleSpecifier.getText().slice(1, -1));
    expect(imported.filter((specifier) => specifier.startsWith('node:'))).toEqual([]);
    expect(imported).toContain('@galanov-and-co/agent/harness/edge');
  });

  it('is not made on a runtime that cannot be told', async () => {
    const refusal = (code: string): Error => Object.assign(new Error(code), { code });
    vi.resetModules();
    vi.doMock('node:fs', async () => {
      const actual = await vi.importActual<Record<string, unknown>>('node:fs');
      return {
        ...actual,
        // The look at the escaped dot is refused, so the runtime's reading of a path is not known.
        lstatSync: (path: string): ReturnType<typeof lstatSync> => {
          throw refusal(path === '/%2e' ? 'EACCES' : 'ENOENT');
        },
      };
    });
    const { RuntimeUnknownError } = await import('@galanov-and-co/agent/harness/edge');
    const { EdgeExecutionEnv } = await import('../../src/env-edge.js');
    expect(() => new EdgeExecutionEnv({ cwd: '/tmp', tmp: '/tmp' })).toThrow(RuntimeUnknownError);
  });
});
