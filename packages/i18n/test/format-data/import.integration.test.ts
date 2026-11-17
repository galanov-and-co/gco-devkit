/**
 * `./build` imports where `import.meta.url` is null, as under the scaffolded mobile app's Jest: `format-data.ts`
 * creates its `require` on first use, so importing the entry point calls no `createRequire`.
 */
import type * as NodeModule from 'node:module';
import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.doUnmock('node:module');
  vi.resetModules();
});

describe('the ./build entry point', () => {
  it('imports without resolving a module, where import.meta.url is null', async () => {
    vi.resetModules();
    vi.doMock('node:module', async (original) => {
      const actual = await original<typeof NodeModule>();
      // What Jest's runtime is handed for `createRequire(import.meta.url)`.
      return { ...actual, createRequire: () => actual.createRequire(null as unknown as string) };
    });
    const build = await import('../../src/build/index.js');
    expect(typeof build.compileSource).toBe('function');
    // Control: the first resolution creates it, and throws on the null, as Jest did at import.
    const { readPayload } = await import('../../src/build/format-data.js');
    expect(() => readPayload('number', 'hy')).toThrow(/Received null/);
  });
});
